'use server'

import { db } from '@/db'
import { projects, chats, messages, settings, messageEmbeddings, personaUsage, documents, documentChunks, documentRevisions, messageAttachments, artifacts, artifactVersions, memorySuggestions, generatedImages, usageEvents } from '@/db/schema'
import { eq, desc, isNull, isNotNull, and, or, lte, gt, gte, asc, count, inArray, notInArray, like, sql } from 'drizzle-orm'
import type { AnyColumn } from 'drizzle-orm'
import { isStorageConfigured, uploadBuffer, createSignedDownloadUrls, removeObjects, signedArtifactUrl, signedArtifactUrls, DOCUMENT_URL_TTL_SECONDS } from '@/lib/storage'
import { blankArtifactTemplate } from '@/lib/artifacts/templates'
import { artifactLanguage } from '@/lib/artifacts/code'
import { renderArtifact } from '@/lib/artifacts/render'
import { artifactStoragePath } from '@/lib/artifacts/path'
import type { ArtifactType, SheetSpec } from '@/lib/artifacts/types'
import type { MonthlyUsageRow } from '@/types'
import { pathsSafeToRemove } from '@/lib/chatTurnDb'
import { sweepPrefix, sweepTree } from '@/lib/attachmentSweep'
import { mapWithConcurrency } from '@/lib/concurrency'
import { pendingAttachmentPrefix } from '@/lib/attachmentPaths'
import { chatProjectIdAtWrite } from '@/lib/chatProject'
import { ATTACHMENT_URL_TTL_SECONDS, SIGNED_URL_REFRESH_MAX_IDS, type RefreshedSignedUrl, type SignedUrlRefreshRequest } from '@/lib/signedUrls'

function sanitizeAttachmentName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+$/, '_')
}

// Cap decoded attachment size. User uploads are bounded by the server-action body
// limit, but AI-generated images (saved in onFinish) are not — guard the decode so
// an oversized data URL can't balloon server memory.
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024 // 20MB
// Signed URLs for chat images live in the open page for a session; a short TTL would
// break already-rendered <img> tags, so they are signed for ATTACHMENT_URL_TTL_SECONDS
// (24 h, src/lib/signedUrls.ts) and a tab open longer re-signs them (refreshSignedUrls).

function dataUrlToBuffer(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(',')
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  if (b64.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3)) {
    throw new Error('Attachment too large')
  }
  return Buffer.from(b64, 'base64')
}

async function removeAttachmentObjects(where: ReturnType<typeof eq>) {
  if (!isStorageConfigured()) return
  const rows = await db.select({ storagePath: messageAttachments.storagePath }).from(messageAttachments).where(where)
  const paths = rows.map(r => r.storagePath).filter((p): p is string => Boolean(p))
  // Best-effort: the DB row (the recovery anchor) is about to be deleted, so log the
  // exact paths if cleanup fails — they'd otherwise be untraceable orphans.
  if (paths.length) await removeObjects(paths).catch(e => console.warn('[attachments] storage cleanup failed for paths:', paths, e instanceof Error ? e.message : e))
}

const SENSITIVE_KEYS = new Set(['gemini-api-key', 'anthropic-api-key', 'tavily-api-key'])
// Every settings key the app writes (prior audit S6): the display name, the model
// defaults, the API keys and the pricing overrides. setSetting/setSettings refuse
// anything else, so a caller cannot create or overwrite an arbitrary row.
const WRITABLE_SETTING_KEYS = new Set([
  'display-name', 'default-model', 'default-system-prompt',
  ...SENSITIVE_KEYS, 'model-pricing-overrides',
])

function assertWritableSetting(key: string) {
  if (!WRITABLE_SETTING_KEYS.has(key)) throw new Error('Unknown setting')
}

export async function getProjects() {
  return await db.select().from(projects)
}

// Document count per project (for the Projects view cards). Returns a map keyed by
// projectId; projects with no documents are simply absent (callers default to 0).
export async function getProjectFileCounts(): Promise<Record<number, number>> {
  const rows = await db
    .select({ projectId: documents.projectId, n: count() })
    .from(documents)
    .groupBy(documents.projectId)
  const map: Record<number, number> = {}
  for (const r of rows) map[r.projectId] = Number(r.n)
  return map
}

// Defensive bounds for free-text persisted to NOT NULL columns. Single-user app, but
// keep oversized/garbage values out of the DB regardless of the caller (the UI also
// validates upstream).
const MAX_NAME_LEN = 200
const MAX_MESSAGE_LEN = 200_000
// Keep in sync with the messages_role_chk CHECK in src/db/schema.ts (migration 0025).
const VALID_MESSAGE_ROLES = new Set(['user', 'assistant', 'system'])

export async function createProject(name: string) {
  return await db.insert(projects).values({ name: name.slice(0, MAX_NAME_LEN) }).returning()
}

export async function deleteProject(id: number) {
  const sweep = await planProjectStorageSweep(id)
  await db.delete(projects).where(eq(projects.id, id))
  if (sweep) await runProjectStorageSweep(sweep)
}

type ProjectStorageSweep = {
  projectId: number
  chatIds: number[]
  // Files of an artifact the cascade does not remove (another project's, or a
  // standalone one): never removed, even under this project's prefix.
  keep: Set<string>
  // This project's artifact files that live under another prefix.
  elsewhere: string[]
  attachmentPaths: string[]
}

// The Storage objects a project delete would otherwise orphan (audit X4). The rows
// are what tie artifact files and chat attachments to the project, so everything
// the sweep needs is read BEFORE the cascade; the Storage calls run only AFTER it
// (runProjectStorageSweep), so a slow or failing Storage can never hold back or
// fail the delete. A lookup failure is logged and the delete goes ahead unswept.
//   - documents/<id>/ and images/<id>/: whole trees. Documents and generated
//     images never change project, so everything under them is this project's.
//   - artifacts/<id>/: the tree, minus files of artifacts that are no longer this
//     project's. A moved chat takes its artifacts along, but their files keep the
//     path they were created under. Plus the files of this project's artifacts
//     that live under another prefix (created before their chat moved in).
//   - each chat's attachments, exactly as deleteChat removes them.
async function planProjectStorageSweep(projectId: number): Promise<ProjectStorageSweep | null> {
  if (!isStorageConfigured()) return null
  try {
    const chatIds = (await db.select({ id: chats.id }).from(chats).where(eq(chats.projectId, projectId))).map(c => c.id)
    // The artifacts the cascade removes: the project's, and any in its chats.
    const owned = await db.select({ id: artifacts.id, storagePath: artifacts.storagePath }).from(artifacts)
      .where(chatIds.length ? or(eq(artifacts.projectId, projectId), inArray(artifacts.chatId, chatIds)) : eq(artifacts.projectId, projectId))
    const ownedIds = owned.map(a => a.id)
    const ownedVersionPaths = ownedIds.length
      ? (await db.select({ storagePath: artifactVersions.storagePath }).from(artifactVersions)
        .where(inArray(artifactVersions.artifactId, ownedIds))).map(v => v.storagePath)
      : []
    const ownedPaths = [...new Set([...owned.map(a => a.storagePath), ...ownedVersionPaths])]
    const artifactPrefix = `artifacts/${projectId}/`
    const inUse = (path: AnyColumn) => or(like(path, `${artifactPrefix}%`), ownedPaths.length ? inArray(path, ownedPaths) : undefined)
    const notOwned = (idColumn: AnyColumn) => ownedIds.length ? notInArray(idColumn, ownedIds) : undefined
    const keptArtifacts = await db.select({ storagePath: artifacts.storagePath }).from(artifacts)
      .where(and(notOwned(artifacts.id), inUse(artifacts.storagePath)))
    const keptVersions = await db.select({ storagePath: artifactVersions.storagePath }).from(artifactVersions)
      .where(and(notOwned(artifactVersions.artifactId), inUse(artifactVersions.storagePath)))
    const keep = new Set([...keptArtifacts, ...keptVersions].map(r => r.storagePath))
    const attachmentPaths = chatIds.length
      ? (await db.select({ storagePath: messageAttachments.storagePath }).from(messageAttachments)
        .where(inArray(messageAttachments.chatId, chatIds))).map(r => r.storagePath).filter((p): p is string => Boolean(p))
      : []
    return {
      projectId, chatIds, keep, attachmentPaths,
      elsewhere: ownedPaths.filter(p => !p.startsWith(artifactPrefix) && !keep.has(p)),
    }
  } catch (e) {
    console.warn('[projects] storage cleanup lookup failed for project:', projectId, e instanceof Error ? e.message : e)
    return null
  }
}

// Best-effort: every failure is logged, nothing is thrown.
async function runProjectStorageSweep({ projectId, chatIds, keep, elsewhere, attachmentPaths }: ProjectStorageSweep) {
  const removeLogged = async (paths: string[]) => {
    if (paths.length) await removeObjects(paths).catch(e => console.warn('[projects] storage cleanup failed for paths:', paths, e instanceof Error ? e.message : e))
  }
  try {
    await removeLogged(elsewhere)
    await sweepTree(`documents/${projectId}/`)
    await sweepTree(`images/${projectId}/`)
    await sweepTree(`artifacts/${projectId}/`, keep)
    await removeLogged(attachmentPaths)
    await mapWithConcurrency(chatIds, 5, chatId => sweepChatPrefixes(chatId))
  } catch (e) {
    console.warn('[projects] storage cleanup failed for project:', projectId, e instanceof Error ? e.message : e)
  }
}

// Objects no row anchors (audit R4): abandoned extraction uploads, and generated
// images kept because an artifact embedded them. Best-effort; never throws.
async function sweepChatPrefixes(chatId: number) {
  await Promise.all([
    sweepPrefix(pendingAttachmentPrefix(chatId), 0),
    sweepPrefix(`attachments/${chatId}/generated/`, 0),
  ])
}

// Bump a project's updated_at to "now". Best-effort: a touch failure must never
// break the mutation that triggered it.
async function touchProject(projectId: number) {
  try {
    await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId))
  } catch (e) {
    console.error('[touchProject] failed:', e)
  }
}

// Bump the project that owns a chat (no-op for standalone chats — project_id is null).
async function touchProjectForChat(chatId: number) {
  try {
    await db.execute(
      sql`UPDATE projects SET updated_at = now() WHERE id = (SELECT project_id FROM chats WHERE id = ${chatId})`,
    )
  } catch (e) {
    console.error('[touchProjectForChat] failed:', e)
  }
}

export async function updateProjectName(id: number, name: string) {
  return await db.update(projects).set({ name, updatedAt: new Date() }).where(eq(projects.id, id)).returning()
}

export async function updateProjectContext(
  id: number,
  fields: { memory?: string | null; instructions?: string | null },
) {
  const set: { memory?: string | null; instructions?: string | null; updatedAt: Date } = {
    updatedAt: new Date(),
  }
  if ('memory' in fields) set.memory = fields.memory ?? null
  if ('instructions' in fields) set.instructions = fields.instructions ?? null
  return await db.update(projects).set(set).where(eq(projects.id, id)).returning()
}

export async function getProjectContext(id: number) {
  const [row] = await db
    .select({ memory: projects.memory, instructions: projects.instructions })
    .from(projects)
    .where(eq(projects.id, id))
  return row ?? null
}

// Chat LIST payloads deliberately exclude the heavy columns (summary, systemPrompt):
// the client Chat type reads only id/projectId/title/archived, and the system prompt
// is loaded per-chat via getChatWithContext when a chat opens.
const chatListColumns = {
  id: chats.id,
  projectId: chats.projectId,
  title: chats.title,
  archived: chats.archived,
  createdAt: chats.createdAt,
}

// Kept (no src caller): a project-scoped chat list exercised by the chat/project action tests.
export async function getChats(projectId: number) {
  return await db.select(chatListColumns).from(chats).where(
    and(eq(chats.projectId, projectId), eq(chats.archived, false))
  ).orderBy(desc(chats.createdAt))
}

export async function getProjectChatPreviews(projectId: number) {
  const projectChats = await db.select({ id: chats.id, title: chats.title, createdAt: chats.createdAt }).from(chats).where(
    and(eq(chats.projectId, projectId), eq(chats.archived, false))
  ).orderBy(desc(chats.createdAt))

  if (projectChats.length === 0) return []

  const chatIds = projectChats.map(c => c.id)
  // Pick the first user message per chat and truncate to 120 chars in SQL, so we transfer
  // ~120 bytes/chat instead of every full message body. DISTINCT ON (chat_id) with the
  // ORDER BY leading on chat_id then created_at keeps the earliest row per chat.
  const previews = await db.selectDistinctOn([messages.chatId], {
    chatId: messages.chatId,
    preview: sql<string>`left(${messages.content}, 120)`,
  }).from(messages)
    .where(and(
      inArray(messages.chatId, chatIds),
      eq(messages.role, 'user')
    ))
    .orderBy(messages.chatId, asc(messages.createdAt))

  const firstMsgMap = new Map<number, string>()
  for (const row of previews) {
    firstMsgMap.set(row.chatId, row.preview)
  }

  return projectChats.map(chat => ({
    id: chat.id,
    title: chat.title,
    preview: firstMsgMap.get(chat.id) ?? null,
    createdAt: chat.createdAt,
  }))
}

export async function getAllProjectChats() {
  // Get all non-archived chats that belong to a project
  return await db.select(chatListColumns).from(chats).where(
    and(isNotNull(chats.projectId), eq(chats.archived, false))
  ).orderBy(desc(chats.createdAt))
}

export async function getStandaloneChats() {
  return await db.select(chatListColumns).from(chats).where(
    and(isNull(chats.projectId), eq(chats.archived, false))
  ).orderBy(desc(chats.createdAt))
}

export async function createChat(projectId: number, title: string) {
  const rows = await db.insert(chats).values({ projectId, title: title.slice(0, MAX_NAME_LEN) }).returning()
  await touchProject(projectId)
  return rows
}

export async function createStandaloneChat(title: string) {
  return await db.insert(chats).values({ projectId: null, title: title.slice(0, MAX_NAME_LEN) }).returning()
}

export async function deleteChat(id: number) {
  await removeAttachmentObjects(eq(messageAttachments.chatId, id))
  await db.delete(chats).where(eq(chats.id, id))
  await sweepChatPrefixes(id)
}

export async function updateChatTitle(id: number, title: string) {
  return await db.update(chats).set({ title }).where(eq(chats.id, id)).returning()
}

export async function saveMessage(chatId: number, role: string, content: string) {
  const safeRole = VALID_MESSAGE_ROLES.has(role) ? role : 'user'
  const rows = await db.insert(messages)
    .values({ chatId, role: safeRole, content: content.slice(0, MAX_MESSAGE_LEN) })
    .returning()
  // Not awaited (prior audit D6): the touch is best-effort recency on one hot
  // projects row, and touchProjectForChat never throws, so the save need not wait.
  void touchProjectForChat(chatId)
  return rows
}

// Removes one message (the message menu's Delete): its attachments' Storage
// objects first — except generated images an artifact of the chat embeds, which
// outlive the message (pathsSafeToRemove) — then the row (its attachment rows
// and embedding cascade). Resolves true when a row was deleted and false when it
// was already gone.
export async function deleteMessage(id: number): Promise<boolean> {
  if (isStorageConfigured()) {
    const [message] = await db.select({ chatId: messages.chatId }).from(messages).where(eq(messages.id, id))
    if (message) {
      const rows = await db.select({ storagePath: messageAttachments.storagePath }).from(messageAttachments).where(eq(messageAttachments.messageId, id))
      const paths = await pathsSafeToRemove(message.chatId, rows.map(r => r.storagePath).filter((p): p is string => Boolean(p)))
      // Best-effort, like removeAttachmentObjects: log the exact paths on failure.
      if (paths.length) await removeObjects(paths).catch(e => console.warn('[attachments] storage cleanup failed for paths:', paths, e instanceof Error ? e.message : e))
    }
  }
  const deleted = await db.delete(messages).where(eq(messages.id, id)).returning({ id: messages.id })
  return deleted.length > 0
}

export async function getChatMessages(chatId: number, limit: number = 100) {
  // Limit messages to improve performance on large chats
  // Load most recent messages by ordering by createdAt DESC and limiting, then reverse
  const recentMessages = await db.select()
    .from(messages)
    .where(eq(messages.chatId, chatId))
    .orderBy(desc(messages.createdAt))
    .limit(limit)

  // Reverse to get chronological order (oldest first)
  return recentMessages.reverse()
}

/**
 * The assistant row `/api/chat` saved in reply to a given user message, or null if
 * there is none (yet). Used by the client after a STOPPED or failed turn: the
 * stream's finish chunk — which carries the reply's id — never arrives, but the
 * server still saves the partial reply on its abort/error path.
 *
 * Only the row immediately after the user message counts: if that row is another
 * user message, this turn saved no reply, and a later turn's reply must not be
 * mistaken for it.
 */
export async function getAssistantReplyId(chatId: number, userMessageId: number): Promise<number | null> {
  const [next] = await db.select({ id: messages.id, role: messages.role })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), gt(messages.id, userMessageId)))
    .orderBy(asc(messages.id))
    .limit(1)
  return next?.role === 'assistant' ? next.id : null
}

/**
 * Regenerate guard for `/api/chat`: the user row that `assistantMessageId` answers,
 * or null when that reply may not be replaced. Only the chat's NEWEST message can
 * be regenerated; it must be an assistant reply in this chat, and the row right
 * before it must be the user message it answers. A stale client (another tab added
 * a turn, or the reply was already replaced) gets null instead of deleting the
 * wrong row.
 */
export async function getRegenerateTarget(chatId: number, assistantMessageId: number): Promise<number | null> {
  const [newest, previous] = await db.select({ id: messages.id, role: messages.role })
    .from(messages)
    .where(eq(messages.chatId, chatId))
    .orderBy(desc(messages.id))
    .limit(2)
  if (!newest || newest.id !== assistantMessageId || newest.role !== 'assistant') return null
  return previous?.role === 'user' ? previous.id : null
}

// A chat's children carry their own project_id (for project-scoped retrieval,
// listings and spend). Re-tag them with the chat in one transaction: left on the
// old project they are invisible from the new one, and deleting the old project
// would cascade the artifacts, embeddings and persona usage away (audit B2).
export async function moveChatToProject(chatId: number, projectId: number | null) {
  return await db.transaction(async (tx) => {
    const moved = await tx.update(chats).set({ projectId }).where(eq(chats.id, chatId)).returning()
    if (moved.length === 0) return moved
    await tx.update(artifacts).set({ projectId }).where(eq(artifacts.chatId, chatId))
    await tx.update(messageEmbeddings).set({ projectId }).where(eq(messageEmbeddings.chatId, chatId))
    await tx.update(personaUsage).set({ projectId }).where(eq(personaUsage.chatId, chatId))
    await tx.update(usageEvents).set({ projectId }).where(eq(usageEvents.chatId, chatId))
    return moved
  })
}

export async function archiveChat(id: number) {
  return await db.update(chats).set({ archived: true }).where(eq(chats.id, id)).returning()
}

export async function restoreChat(id: number) {
  return await db.update(chats).set({ archived: false }).where(eq(chats.id, id)).returning()
}

export async function getArchivedChats() {
  return await db.select(chatListColumns).from(chats).where(eq(chats.archived, true)).orderBy(desc(chats.createdAt))
}

// Context Management Actions

export async function getChatWithContext(chatId: number) {
  // Get chat with summary and system prompt for context building
  const [result] = await db.select().from(chats).where(eq(chats.id, chatId))
  return result
}

export async function updateChatSystemPrompt(chatId: number, systemPrompt: string | null) {
  return await db.update(chats)
    .set({ systemPrompt })
    .where(eq(chats.id, chatId))
    .returning()
}

export async function updateChatSummary(chatId: number, summary: string, summaryUpToMessageId: number) {
  return await db.update(chats)
    .set({ summary, summaryUpToMessageId })
    .where(eq(chats.id, chatId))
    .returning()
}

export async function getMessageCount(chatId: number) {
  const [result] = await db.select({ count: count() })
    .from(messages)
    .where(eq(messages.chatId, chatId))
  return result?.count ?? 0
}

export async function getMessagesForSummarization(chatId: number, upToMessageId: number, fromMessageId = 0) {
  // Fold only messages in (fromMessageId, upToMessageId]. `fromMessageId` defaults to
  // 0 (backwards-compatible: 0 < every identity PK) so existing callers are unchanged;
  // the summarize route passes chat.summaryUpToMessageId so each fold is incremental.
  return await db.select()
    .from(messages)
    .where(and(
      eq(messages.chatId, chatId),
      gt(messages.id, fromMessageId),
      lte(messages.id, upToMessageId),
    ))
    .orderBy(asc(messages.createdAt))
}

// Settings Actions

export async function getSetting(key: string) {
  if (SENSITIVE_KEYS.has(key)) {
    throw new Error('Access denied: this setting cannot be read from the client')
  }
  const [result] = await db.select().from(settings).where(eq(settings.key, key))
  return result?.value ?? null
}

// Kept (no src caller): the bulk sensitive-key filter is covered by the settings-security tests.
export async function getSettings(keys: string[]) {
  const safeKeys = keys.filter(k => !SENSITIVE_KEYS.has(k))
  if (safeKeys.length === 0) return {}
  const results = await db.select().from(settings).where(inArray(settings.key, safeKeys))
  const map: Record<string, string> = {}
  for (const row of results) {
    map[row.key] = row.value
  }
  return map
}

// The registry's last good live catalog was fetched under the current
// Anthropic key; after a key change it belongs to the old key and must not be
// served as `stale`, so saving the key drops it too.
const ANTHROPIC_KEY_SETTING = 'anthropic-api-key'

export async function setSetting(key: string, value: string) {
  assertWritableSetting(key)
  const result = await db.insert(settings)
    .values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } })
    .returning()
  // Both caches are cleared AFTER the write commits (audit B23): clearing first
  // leaves a window where a read landing between the clear and the commit
  // re-populates the cache with pre-write state, which then stands for the full
  // TTL (5 minutes). An API-key (or pricing-override) change also alters what the
  // model registry can see, so it is invalidated too and re-fetches/re-prices.
  const { clearSettingsCache } = await import('@/lib/settings')
  clearSettingsCache()
  const { clearModelRegistryCache } = await import('@/lib/models/registry')
  clearModelRegistryCache({ includeLastGood: key === ANTHROPIC_KEY_SETTING })
  return result
}

export async function setSettings(entries: { key: string; value: string }[]) {
  entries.forEach(entry => assertWritableSetting(entry.key))
  const results = await db.transaction(async (tx) => {
    const rows = []
    for (const entry of entries) {
      const result = await tx.insert(settings)
        .values({ key: entry.key, value: entry.value, updatedAt: new Date() })
        .onConflictDoUpdate({ target: settings.key, set: { value: entry.value, updatedAt: new Date() } })
        .returning()
      rows.push(result)
    }
    return rows
  })
  // See setSetting() above — clear both caches AFTER the write commits so a
  // read racing the clear can't re-cache pre-write state.
  const { clearSettingsCache } = await import('@/lib/settings')
  clearSettingsCache()
  const { clearModelRegistryCache } = await import('@/lib/models/registry')
  clearModelRegistryCache({ includeLastGood: entries.some(e => e.key === ANTHROPIC_KEY_SETTING) })
  return results
}

// ── Embedding Actions ──

// The embedding's project is the chat's at the moment the row is written (the
// chat can move while the text is being embedded), never a caller's value.
export async function saveMessageEmbedding(
  messageId: number,
  chatId: number,
  content: string,
  embedding: number[]
) {
  return await db.insert(messageEmbeddings).values({
    messageId,
    chatId,
    projectId: chatProjectIdAtWrite(chatId),
    content,
    embedding,
  }).onConflictDoUpdate({
    target: messageEmbeddings.messageId,
    set: { content, embedding, createdAt: new Date() },
  }).returning()
}


export async function getEmbeddingCount(scope?: { chatId?: number; projectId?: number }) {
  if (scope?.projectId) {
    const result = await db.select({ value: count() }).from(messageEmbeddings)
      .where(eq(messageEmbeddings.projectId, scope.projectId))
    return result[0]?.value ?? 0
  }
  if (scope?.chatId) {
    const result = await db.select({ value: count() }).from(messageEmbeddings)
      .where(eq(messageEmbeddings.chatId, scope.chatId))
    return result[0]?.value ?? 0
  }
  const result = await db.select({ value: count() }).from(messageEmbeddings)
  return result[0]?.value ?? 0
}

// ── Project Defaults Actions ──

export async function updateProjectDefaults(
  projectId: number,
  defaults: { defaultPersonaId?: string | null; defaultModel?: string | null }
) {
  let defaultModel = defaults.defaultModel
  if (defaultModel) {
    // Resolve against the registry before writing — a stale/unrecognized id
    // must never land in the row (that's the root cause of the live bug: an
    // unvalidated default reaching /api/chat). null ("no project default")
    // is the correct semantic here, not a silent substitution of whatever
    // resolveRequestedModel falls back to. Only a LIVE catalog proves the id
    // is gone (audit B12): under a stale or seed registry the id may simply
    // be newer than the fallback list, so it is kept as given.
    // One registry snapshot answers both questions.
    const { getModelRegistry, resolveRequestedModel } = await import('@/lib/models/registry')
    const registry = await getModelRegistry()
    const { usedFallback } = await resolveRequestedModel(defaultModel, registry)
    if (usedFallback && registry.source === 'live') defaultModel = null
  }
  return await db.update(projects)
    .set({ ...defaults, defaultModel, updatedAt: new Date() })
    .where(eq(projects.id, projectId))
    .returning()
}

export async function getProjectDefaults(projectId: number) {
  const [result] = await db.select({
    defaultPersonaId: projects.defaultPersonaId,
    defaultModel: projects.defaultModel,
  }).from(projects).where(eq(projects.id, projectId))
  return result ?? { defaultPersonaId: null, defaultModel: null }
}

// ── Persona Usage Tracking Actions ──

// The usage row's project is the chat's DB project, never a client-supplied one —
// the client's nav project can be stale (audit U3).
export async function recordPersonaUsage(data: {
  chatId: number
  personaId: string
  modelUsed: string | null
}) {
  const [chat] = await db.select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, data.chatId))
  return await db.insert(personaUsage).values({
    projectId: chat?.projectId ?? null,
    chatId: data.chatId,
    personaId: data.personaId,
    modelUsed: data.modelUsed,
    messageCount: 1,
    lastUsedAt: new Date(),
  }).returning()
}

export async function incrementUsageMessageCount(chatId: number) {
  // Best-effort analytics. The increment itself is atomic SQL (`messageCount + 1`), but
  // the select-then-update is not transactional, so a row inserted between the two could
  // be missed under concurrent same-chat writes — acceptable here (single-user app; a
  // slightly under-counted usage stat is non-critical). Wrap in a transaction only if it drifts.
  const [existing] = await db.select().from(personaUsage)
    .where(eq(personaUsage.chatId, chatId))
    .orderBy(desc(personaUsage.lastUsedAt))
    .limit(1)

  if (existing) {
    return await db.update(personaUsage)
      .set({
        messageCount: sql`${personaUsage.messageCount} + 1`,
        lastUsedAt: new Date(),
      })
      .where(eq(personaUsage.id, existing.id))
      .returning()
  }
  return null
}

export async function getProjectPersonaStats(projectId: number) {
  return await db.select().from(personaUsage)
    .where(eq(personaUsage.projectId, projectId))
    .orderBy(desc(personaUsage.messageCount))
}

// ── Usage / Spend Actions (Task 11) ──
// Read-only rollups over usage_events (Task 10). costUsd is read verbatim from
// the FROZEN cost_usd column — never recomputed from current prices.
// MonthlyUsageRow lives in @/types (shared with the consuming tab component).

/**
 * Monthly spend grouped by model, most recent month first, for the trailing
 * `monthsBack` months (including the current one). No project_id filter —
 * generate-title/classify rows carry a null project_id (those routes never
 * load the chat), so a project-scoped filter would silently drop them; this
 * rollup is global and doesn't have that problem.
 *
 * `estimated` is a plain bool_or across the (month, model) group — safe here
 * because the group is already scoped to one model, so it can't be polluted
 * by an unrelated model's rows the way a cross-model total could (see
 * getChatCost below). For the always-unpriced gemini-3.5-flash, every row in
 * its group is cost 0 / estimated true, so the group correctly reports that
 * tuple — callers render it as "unpriced" (see isUnpricedUsage in @/lib/utils),
 * not "$0.00".
 */
export async function getMonthlyUsageByModel(monthsBack = 3): Promise<MonthlyUsageRow[]> {
  // Defensive clamp: this is a server action, directly callable with any
  // number. An absurd or non-finite value (Infinity, NaN, a huge integer)
  // would push `since` to an invalid Date and throw; 1..24 comfortably
  // covers the UI's real use (3 months today) with headroom for a future
  // range picker. NaN/non-finite falls back to the 3-month default rather
  // than clamping (Math.max/min propagate NaN, not clamp it).
  const clampedMonthsBack = Number.isFinite(monthsBack) ? Math.min(24, Math.max(1, Math.trunc(monthsBack))) : 3
  const since = new Date()
  since.setUTCDate(1)
  since.setUTCHours(0, 0, 0, 0)
  since.setUTCMonth(since.getUTCMonth() - (clampedMonthsBack - 1))

  // AT TIME ZONE 'UTC' before to_char: to_char(timestamptz, ...) otherwise
  // converts through the POSTGRES SESSION's TimeZone setting first, while
  // `since` above is computed in UTC — under a non-UTC session those two
  // would disagree and a several-hour sliver could render as a whole extra
  // month row. Supabase's default session timezone is UTC (so this is inert
  // in production today), but the query shouldn't depend on that holding.
  const monthExpr = sql<string>`to_char(${usageEvents.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM')`
  return await db
    .select({
      month: monthExpr,
      model: usageEvents.model,
      // ::float8, not ::int — sum() over an integer column returns bigint,
      // and a bigint past 2^31-1 tokens in one (month, model) group would
      // raise "integer out of range" under an ::int cast (improbable but
      // reachable with heavy cache-read volume). float8 has no such ceiling
      // at realistic token magnitudes (well under 2^53, so no precision loss
      // either) — matches costUsd's own cast just below.
      costUsd: sql<number>`sum(${usageEvents.costUsd})::float8`,
      inputTokens: sql<number>`sum(${usageEvents.inputTokens} + ${usageEvents.cacheReadTokens} + ${usageEvents.cacheCreationTokens})::float8`,
      outputTokens: sql<number>`sum(${usageEvents.outputTokens})::float8`,
      estimated: sql<boolean>`bool_or(${usageEvents.costEstimated})`,
    })
    .from(usageEvents)
    .where(gte(usageEvents.createdAt, since))
    .groupBy(monthExpr, usageEvents.model)
    .orderBy(desc(monthExpr), usageEvents.model)
}

/**
 * Total spend for one chat, summed across every purpose tied to it (the chat
 * turns themselves, plus summarize/generate-title/classify/memory-suggest rows
 * that carry the same chat_id — all real activity this chat caused).
 *
 * `estimated` deliberately excludes cost_usd=0 rows from the bool_or: without
 * that filter, a chat that ever triggered generate-title or classify (nearly
 * every chat) would always report estimated=true, because those housekeeping
 * rows are the always-unpriced gemini-3.5-flash sentinel (cost 0, estimated
 * true) — noise that has nothing to do with whether the chat's actual PRICED
 * spend is exact. Filtering to cost-contributing rows keeps the flag meaning
 * "the dollar figure you're looking at is an estimate", not "some unrelated
 * free housekeeping call happened in this chat".
 */
export async function getChatCost(chatId: number): Promise<{ costUsd: number; estimated: boolean }> {
  const rows = await db
    .select({
      costUsd: sql<number>`coalesce(sum(${usageEvents.costUsd}), 0)::float8`,
      estimated: sql<boolean>`coalesce(bool_or(${usageEvents.costEstimated}) filter (where ${usageEvents.costUsd} > 0), false)`,
    })
    .from(usageEvents)
    .where(eq(usageEvents.chatId, chatId))
  return rows[0] ?? { costUsd: 0, estimated: false }
}

// ── Document RAG Actions ──

export async function createUploadingDocument(data: {
  projectId: number
  filename: string
  mimeType: string
  fileSize: number
}) {
  const rows = await db.insert(documents).values({
    projectId: data.projectId,
    filename: data.filename,
    mimeType: data.mimeType,
    fileSize: data.fileSize,
    charCount: 0,
    status: 'uploading',
  }).returning()
  await touchProject(data.projectId)
  return rows
}

export async function updateDocumentStoragePath(id: number, storagePath: string) {
  return await db.update(documents).set({ storagePath }).where(eq(documents.id, id)).returning()
}

export async function getDocumentById(id: number) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id))
  return doc ?? null
}

type DocumentStatusUpdates = { chunkCount?: number; errorMessage?: string | null; charCount?: number; thumbnailPath?: string; extractionMethod?: 'text' | 'vision' | 'hybrid'; pageCount?: number | null; pagesExtracted?: number | null; extractionPartial?: boolean; failedPages?: number[] | null }

// The column set for a status write. A document that reaches 'ready' drops any
// error_message left by an earlier failure ("Processing timed out", "Upload never
// completed"), unless the caller sets one explicitly (audit B21). Pass
// `errorMessage: null` to clear it on any status. Undefined keys are dropped
// first, so an explicit `errorMessage: undefined` still counts as "not set" and
// cannot cancel the clear.
function documentStatusSet(status: 'uploading' | 'processing' | 'ready' | 'error', updates?: DocumentStatusUpdates) {
  const defined = Object.fromEntries(
    Object.entries(updates ?? {}).filter(([, value]) => value !== undefined)
  ) as DocumentStatusUpdates
  const clearStaleError = status === 'ready' && !('errorMessage' in defined) ? { errorMessage: null } : {}
  return { status, ...clearStaleError, ...defined, updatedAt: new Date() }
}

type DocumentStatus = 'uploading' | 'processing' | 'ready' | 'error'

/**
 * Write a document's status. With `onlyIf`, a compare-and-set: the row is
 * written only while it still has that status (or one of those statuses), and
 * nothing is written (an empty result) otherwise.
 */
export async function updateDocumentStatus(
  id: number,
  status: DocumentStatus,
  updates?: DocumentStatusUpdates,
  onlyIf?: { status: DocumentStatus | DocumentStatus[] },
) {
  const expected = onlyIf
    ? Array.isArray(onlyIf.status) ? inArray(documents.status, onlyIf.status) : eq(documents.status, onlyIf.status)
    : undefined
  return await db.update(documents)
    .set(documentStatusSet(status, updates))
    .where(and(eq(documents.id, id), expected))
    .returning()
}

/**
 * Claim a document for /api/documents/process: flip it to 'processing' only if
 * no other call is processing it (audit D2). Returns false when the document is
 * already 'processing' (or missing), so a re-click or retry is refused instead of
 * extracting and ingesting the same document twice. A row a killed function left
 * 'processing' becomes claimable again once reapStaleProcessing flips it to 'error'.
 *
 * It is a compare-and-set against the row the caller read (`expected`): if the
 * status or revision changed since, e.g. another replace committed revision N+1,
 * the claim is refused, so the caller never derives rev<N+1> paths from a stale
 * snapshot and overwrites (or, on failure, deletes) the live revision's objects.
 */
export async function claimDocumentForProcessing(
  id: number,
  expected: { status: string; revision: number },
): Promise<boolean> {
  const rows = await db.update(documents)
    .set({ status: 'processing', updatedAt: new Date() })
    .where(and(
      eq(documents.id, id),
      eq(documents.status, expected.status),
      eq(documents.revision, expected.revision),
      inArray(documents.status, ['uploading', 'ready', 'error']),
    ))
    .returning({ id: documents.id })
  return rows.length > 0
}

export async function getProjectDocuments(projectId: number) {
  return await db.select().from(documents)
    .where(eq(documents.projectId, projectId))
    .orderBy(desc(documents.createdAt))
}

// A 'processing' row older than this (by its last status write, falling back to
// created_at for legacy rows) is treated as stuck — a platform timeout killed the
// function mid-run, bypassing every catch. 20 min > maxDuration (~13.3 min) so a
// still-running job is never reaped. Not exported: actions.ts is a 'use server'
// module, which may only export async functions (a const export fails the build).
const STALE_PROCESSING_MINUTES = 20

// An 'uploading' row is the browser PUTting straight to Storage — a dead tab or
// dropped connection leaves it stuck with no server-side catch at all. The threshold
// is much longer than processing's: a 184MB plan set on a slow uplink can legitimately
// take tens of minutes. Reaping a still-live upload is harmless anyway — the process
// call that follows a completed PUT rewrites status and the row self-heals.
const STALE_UPLOADING_MINUTES = 60

// Opportunistic lazy sweep (no cron infra): settle genuinely-stuck 'processing' and
// 'uploading' rows so a killed function or abandoned browser upload never leaves a
// row stuck forever. Called from GET /api/documents before listing; two indexed
// UPDATEs, negligible cost.
//
// A killed process never committed (its commit is one transaction), so the row
// still holds the revision it had before the claim. When that revision has a
// searchable chunk set (at least one embedded chunk) the document goes back to
// 'ready' — a replace or re-process of a healthy document that timed out — and
// otherwise to 'error' "Processing timed out" (a first upload, or a document
// that had nothing searchable). C4 review: it used to be 'error' either way.
// There is no column for the status before the claim, so a document that was
// 'error' but still had embedded chunks (a failed re-process of a ready one)
// comes back 'ready', which is what its chunks support.
export async function reapStaleProcessing(projectId?: number) {
  const searchable = sql`exists (select 1 from ${documentChunks} where ${documentChunks.documentId} = ${documents.id} and ${documentChunks.embedding} is not null)`
  const reaped = await db.update(documents)
    .set({
      status: sql`case when ${searchable} then 'ready' else 'error' end`,
      errorMessage: sql`case when ${searchable} then null else 'Processing timed out' end`,
      updatedAt: new Date(),
    })
    .where(and(
      eq(documents.status, 'processing'),
      sql`coalesce(${documents.updatedAt}, ${documents.createdAt}) < now() - make_interval(mins => ${STALE_PROCESSING_MINUTES})`,
      projectId !== undefined ? eq(documents.projectId, projectId) : undefined,
    ))
    .returning()
  const reapedUploads = await db.update(documents)
    .set({ status: 'error', errorMessage: 'Upload never completed', updatedAt: new Date() })
    .where(and(
      eq(documents.status, 'uploading'),
      sql`coalesce(${documents.updatedAt}, ${documents.createdAt}) < now() - make_interval(mins => ${STALE_UPLOADING_MINUTES})`,
      projectId !== undefined ? eq(documents.projectId, projectId) : undefined,
    ))
    .returning()
  return [...reaped, ...reapedUploads]
}

export async function deleteDocument(id: number) {
  return await db.delete(documents).where(eq(documents.id, id)).returning()
}

// --- Re-versioning ---

/**
 * Snapshot a superseded revision (file retained in Storage; no chunks copied).
 * The replace flow no longer calls this: commitDocumentReplacement takes the
 * snapshot inside its own transaction.
 */
export async function createDocumentRevision(data: {
  documentId: number
  projectId: number
  revision: number
  filename: string
  mimeType: string
  fileSize: number
  storagePath: string | null
  thumbnailPath: string | null
  charCount: number | null
  chunkCount: number | null
  extractionMethod: string | null
}) {
  return await db.insert(documentRevisions).values(data).returning()
}

/** Remove all chunks for a document (used before re-chunking a new revision). */
export async function deleteDocumentChunks(documentId: number) {
  return await db.delete(documentChunks).where(eq(documentChunks.documentId, documentId)).returning()
}

/** Superseded revisions for a document, newest first (for a future history UI). */
export async function getDocumentRevisions(documentId: number) {
  return await db.select().from(documentRevisions)
    .where(eq(documentRevisions.documentId, documentId))
    .orderBy(desc(documentRevisions.revision))
}

type ChunkInsert = typeof documentChunks.$inferInsert
// A 2M-character document is ~1,000+ chunks, each carrying a 768-float vector;
// insert in slices so no single statement gets near Postgres' bind-parameter cap.
const CHUNK_INSERT_BATCH = 500

async function insertChunkRows(tx: Pick<typeof db, 'insert'>, rows: ChunkInsert[]) {
  for (let i = 0; i < rows.length; i += CHUNK_INSERT_BATCH) {
    await tx.insert(documentChunks).values(rows.slice(i, i + CHUNK_INSERT_BATCH))
  }
}

/**
 * Commit a new-upload ingest in one transaction (audit D2): lock the document
 * row, replace its chunk set with the already-embedded `chunks`, and write the
 * status. Embeddings are computed BEFORE this call, so no transaction is held
 * open across provider calls. The row lock makes a second concurrent ingest of
 * the same document wait, then replace this one's chunks rather than add to
 * them; the unique (document_id, chunk_index) index backs that up.
 */
export async function commitDocumentIngest(
  documentId: number,
  status: 'ready' | 'error',
  updates: DocumentStatusUpdates,
  chunks: { projectId: number; chunkIndex: number; content: string; embedding: number[] | null; pageStart?: number | null; pageEnd?: number | null }[],
) {
  return await db.transaction(async (tx) => {
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, documentId)).for('update')
    await tx.delete(documentChunks).where(eq(documentChunks.documentId, documentId))
    await insertChunkRows(tx, chunks.map(c => ({ ...c, documentId, pageStart: c.pageStart ?? null, pageEnd: c.pageEnd ?? null })))
    await tx.update(documents).set(documentStatusSet(status, updates)).where(eq(documents.id, documentId))
  })
}

/**
 * Atomically commit a document replacement: snapshot the revision being replaced
 * into document_revisions, delete the old chunks, insert the new (already-embedded)
 * chunks, and swap the document's metadata + revision — all in one transaction.
 * Embeddings are computed BEFORE calling this, so a failure can never leave the
 * document with old metadata and zero chunks (the prior revision stays intact
 * until this commit succeeds). The snapshot is taken from the locked row inside
 * the transaction, so a commit that rolls back leaves no revision row behind and
 * its retry writes exactly one (C4 review).
 */
export async function commitDocumentReplacement(
  documentId: number,
  projectId: number,
  chunks: { chunkIndex: number; content: string; embedding: number[] | null; pageStart?: number | null; pageEnd?: number | null }[],
  meta: {
    filename: string
    mimeType: string
    fileSize: number
    storagePath: string
    thumbnailPath?: string | null
    charCount: number
    chunkCount: number
    extractionMethod: 'text' | 'vision' | 'hybrid'
    revision: number
    status: 'ready' | 'error'
    errorMessage?: string | null
    pageCount?: number | null
    pagesExtracted?: number | null
    extractionPartial?: boolean
    failedPages?: number[] | null
  },
) {
  return await db.transaction(async (tx) => {
    // Lock the document row before touching its chunks: the same order as
    // commitDocumentIngest, so the two can never deadlock on one document.
    const [current] = await tx.select().from(documents).where(eq(documents.id, documentId)).for('update')
    if (!current) throw new Error(`document ${documentId} does not exist`)
    await tx.insert(documentRevisions).values({
      documentId, projectId: current.projectId, revision: current.revision,
      filename: current.filename, mimeType: current.mimeType, fileSize: current.fileSize,
      storagePath: current.storagePath, thumbnailPath: current.thumbnailPath,
      charCount: current.charCount, chunkCount: current.chunkCount, extractionMethod: current.extractionMethod,
    })
    await tx.delete(documentChunks).where(eq(documentChunks.documentId, documentId))
    await insertChunkRows(tx, chunks.map(c => ({
      documentId, projectId, chunkIndex: c.chunkIndex, content: c.content, embedding: c.embedding,
      pageStart: c.pageStart ?? null, pageEnd: c.pageEnd ?? null,
    })))
    await tx.update(documents)
      .set({
        filename: meta.filename, mimeType: meta.mimeType, fileSize: meta.fileSize,
        storagePath: meta.storagePath, thumbnailPath: meta.thumbnailPath ?? null,
        charCount: meta.charCount, chunkCount: meta.chunkCount, extractionMethod: meta.extractionMethod,
        revision: meta.revision, status: meta.status, errorMessage: meta.errorMessage ?? null,
        pageCount: meta.pageCount ?? null, pagesExtracted: meta.pagesExtracted ?? null,
        extractionPartial: meta.extractionPartial ?? false,
        failedPages: meta.failedPages ?? null,
        updatedAt: new Date(),
      })
      .where(eq(documents.id, documentId))
  })
}

export async function saveDocumentChunks(chunks: {
  documentId: number
  projectId: number
  chunkIndex: number
  content: string
  pageStart?: number | null
  pageEnd?: number | null
}[]) {
  if (chunks.length === 0) return []
  return await db.insert(documentChunks).values(chunks).returning()
}

export async function updateChunkEmbedding(chunkId: number, embedding: number[]) {
  return await db.update(documentChunks)
    .set({ embedding })
    .where(eq(documentChunks.id, chunkId))
    .returning()
}

export async function getDocumentChunks(documentId: number) {
  return await db.select({
    id: documentChunks.id,
    chunkIndex: documentChunks.chunkIndex,
    content: documentChunks.content,
  }).from(documentChunks)
    .where(eq(documentChunks.documentId, documentId))
    .orderBy(documentChunks.chunkIndex)
}

// ── Message Attachment Actions ──

export async function saveMessageAttachments(
  messageId: number,
  chatId: number,
  attachments: { filename: string; mediaType: string; dataUrl: string; fileSize: number }[]
) {
  if (attachments.length === 0) return []
  if (isStorageConfigured()) {
    // Upload serially and track what landed, so a mid-batch failure cleans up the
    // already-uploaded objects instead of orphaning them (the insert below is
    // all-or-nothing, so a partial upload must not leave stray blobs).
    const rows: typeof messageAttachments.$inferInsert[] = []
    const uploaded: string[] = []
    let inserted: typeof messageAttachments.$inferSelect[]
    try {
      for (const [i, a] of attachments.entries()) {
        const path = `attachments/${chatId}/${messageId}/${i}-${sanitizeAttachmentName(a.filename)}`
        await uploadBuffer(path, dataUrlToBuffer(a.dataUrl), a.mediaType)
        uploaded.push(path)
        rows.push({ messageId, chatId, filename: a.filename, mediaType: a.mediaType, storagePath: path, dataUrl: null, fileSize: a.fileSize })
      }
      inserted = await db.insert(messageAttachments).values(rows).returning()
    } catch (e) {
      if (uploaded.length) await removeObjects(uploaded).catch(() => {})
      throw e
    }
    // Each saved row comes back with a signed URL, in the same order as the input,
    // so the client can drop the inline data URLs from its live transcript — later
    // turns then stop re-sending the image bytes in the /api/chat body (U4).
    // Best-effort: the attachments ARE saved, so a signing failure just leaves
    // `url` null (the client keeps the data URL).
    const urlExpiresAt = attachmentUrlExpiry()
    const urlMap = await createSignedDownloadUrls(uploaded, ATTACHMENT_URL_TTL_SECONDS).catch(() => new Map<string, string>())
    // One output row per input, in input order: the client pairs them by index, so
    // a dropped row would shift every later URL onto the wrong image. The insert
    // has already landed by then, so callers must not word this failure as
    // "the images are gone" (useChatPersistence says they MAY not reappear).
    const byPath = new Map(inserted.map(r => [r.storagePath, r]))
    return rows.map(r => {
      const row = byPath.get(r.storagePath ?? null)
      if (!row) throw new Error(`Saved attachment row missing for ${r.storagePath}`)
      const url = (r.storagePath && urlMap.get(r.storagePath)) || null
      return { ...row, url, urlExpiresAt: url ? urlExpiresAt : null }
    })
  }
  const rows = attachments.map(a => ({ messageId, chatId, filename: a.filename, mediaType: a.mediaType, dataUrl: a.dataUrl, fileSize: a.fileSize }))
  const saved = await db.insert(messageAttachments).values(rows).returning()
  return saved.map(row => ({ ...row, url: null as string | null, urlExpiresAt: null as number | null }))
}

// Images from the generate_image tool are linked to their reply by /api/chat
// itself (linkGeneratedImages in src/lib/chatTurnDb.ts — server-only, not an
// action), so no action here accepts a Storage path from the client.

export async function getChatAttachments(chatId: number) {
  const rows = await db.select().from(messageAttachments).where(eq(messageAttachments.chatId, chatId))
  const storagePaths = rows.map(r => r.storagePath).filter((p): p is string => Boolean(p))
  const expiresAt = attachmentUrlExpiry()
  const urlMap = await createSignedDownloadUrls(storagePaths, ATTACHMENT_URL_TTL_SECONDS)
  return rows.map(r => ({
    id: r.id,
    messageId: r.messageId,
    mediaType: r.mediaType,
    filename: r.filename,
    url: r.storagePath ? (urlMap.get(r.storagePath) ?? '') : (r.dataUrl ?? ''),
    // When a signed URL stops working (null for a data URL, which never does).
    expiresAt: r.storagePath ? expiresAt : null,
  }))
}

// Read before signing, so it is never later than the URL's real expiry.
function attachmentUrlExpiry() {
  return Date.now() + ATTACHMENT_URL_TTL_SECONDS * 1000
}

const isPositiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0

/**
 * Fresh signed URLs for rows a long-open tab already shows (src/lib/signedUrls.ts).
 * Each row is looked up by id AND owner — an attachment must belong to `chatId`,
 * a document to `projectId` — and only that row's own Storage path is signed,
 * with the lifetime it was first signed for. Rows that do not match, have no
 * Storage object (a data-URL attachment) or fail to sign are left out. A
 * malformed request, more than SIGNED_URL_REFRESH_MAX_IDS ids, or no Storage
 * returns [] without a Storage call.
 */
export async function refreshSignedUrls(request: SignedUrlRefreshRequest): Promise<RefreshedSignedUrl[]> {
  const ids = Array.isArray(request?.ids) ? [...new Set(request.ids)] : []
  if (ids.length === 0 || ids.length > SIGNED_URL_REFRESH_MAX_IDS || !ids.every(isPositiveInt)) return []
  if (!isStorageConfigured()) return []

  if (request.kind === 'attachment') {
    if (!isPositiveInt(request.chatId)) return []
    const rows = await db.select({ id: messageAttachments.id, storagePath: messageAttachments.storagePath })
      .from(messageAttachments)
      .where(and(
        eq(messageAttachments.chatId, request.chatId),
        inArray(messageAttachments.id, ids),
        isNotNull(messageAttachments.storagePath),
      ))
    if (rows.length === 0) return []
    const expiresAt = attachmentUrlExpiry()
    const urls = await createSignedDownloadUrls(rows.map(r => r.storagePath!), ATTACHMENT_URL_TTL_SECONDS)
    return rows.flatMap(r => {
      const url = urls.get(r.storagePath!)
      return url ? [{ id: r.id, url, expiresAt }] : []
    })
  }

  if (request.kind === 'document') {
    if (!isPositiveInt(request.projectId)) return []
    const rows = await db.select({ id: documents.id, storagePath: documents.storagePath, thumbnailPath: documents.thumbnailPath })
      .from(documents)
      .where(and(eq(documents.projectId, request.projectId), inArray(documents.id, ids)))
    if (rows.length === 0) return []
    const expiresAt = Date.now() + DOCUMENT_URL_TTL_SECONDS * 1000
    const paths = rows.flatMap(r => [r.storagePath, r.thumbnailPath]).filter((p): p is string => Boolean(p))
    const urls = await createSignedDownloadUrls(paths, DOCUMENT_URL_TTL_SECONDS)
    // A document whose original did not sign (or has no Storage object) is left
    // out, like an attachment, so a caller never replaces a working URL with null.
    // A missing thumbnail alone keeps the row, with thumbnailUrl null.
    return rows.flatMap(r => {
      const url = r.storagePath ? urls.get(r.storagePath) : undefined
      if (!url) return []
      return [{ id: r.id, url, thumbnailUrl: r.thumbnailPath ? (urls.get(r.thumbnailPath) ?? null) : null, expiresAt }]
    })
  }

  return []
}

export async function getApiKeyStatus(): Promise<{ gemini: boolean; anthropic: boolean; tavily: boolean }> {
  const { getGeminiApiKey, getAnthropicApiKey, getTavilyApiKey } = await import('@/lib/settings')
  const [gemini, anthropic, tavily] = await Promise.all([getGeminiApiKey(), getAnthropicApiKey(), getTavilyApiKey()])
  return { gemini: Boolean(gemini), anthropic: Boolean(anthropic), tavily: Boolean(tavily) }
}

// ── Artifact Actions ──

export async function createArtifact(data: {
  chatId: number; type: string; title: string; storagePath: string
  status?: string; errorMessage?: string; format?: string | null; content?: string | null
}) {
  // Insert the artifact + seed version 1 atomically (source content kept for
  // preview/edit/regenerate). Returns [row] so existing `[row] = await …` holds.
  // The project is the chat's when the row is written: the chat can be moved
  // while the turn that builds the artifact is still running.
  return await db.transaction(async (tx) => {
    const [row] = await tx.insert(artifacts).values({
      chatId: data.chatId, projectId: chatProjectIdAtWrite(data.chatId), type: data.type, title: data.title,
      storagePath: data.storagePath, status: data.status ?? 'ready', errorMessage: data.errorMessage ?? null,
      format: data.format ?? null, content: data.content ?? null, currentVersion: 1,
    }).returning()
    if (row) {
      await tx.insert(artifactVersions).values({
        artifactId: row.id, version: 1, type: data.type, title: data.title,
        format: data.format ?? null, content: data.content ?? null, storagePath: data.storagePath,
      })
    }
    return row ? [row] : []
  })
}

export async function getArtifactById(id: number) {
  const [a] = await db.select().from(artifacts).where(eq(artifacts.id, id))
  return a ?? null
}

/**
 * Raw Storage object paths for every version of an artifact (cleanup on delete).
 * Unlike getArtifactVersions (which signs URLs for the UI), this returns the bare
 * paths so the DELETE route can sweep superseded blobs before the version rows
 * cascade away — mirroring the documents revision sweep.
 */
export async function getArtifactVersionPaths(artifactId: number): Promise<string[]> {
  const rows = await db.select({ storagePath: artifactVersions.storagePath }).from(artifactVersions)
    .where(eq(artifactVersions.artifactId, artifactId))
  return rows.map(r => r.storagePath).filter((p): p is string => Boolean(p))
}

/** Versions for an artifact, newest first, each with a signed download URL. */
export async function getArtifactVersions(artifactId: number) {
  const rows = await db.select().from(artifactVersions)
    .where(eq(artifactVersions.artifactId, artifactId))
    .orderBy(desc(artifactVersions.version))
  return await Promise.all(rows.map(async (v) => ({
    id: v.id, version: v.version, type: v.type, title: v.title, format: v.format, content: v.content,
    createdAt: v.createdAt,
    downloadUrl: await signedArtifactUrl(v.storagePath),
  })))
}

// A Postgres unique violation, whether thrown by the driver or wrapped (with
// the driver's error as `cause`) by Drizzle.
function isUniqueViolation(e: unknown): boolean {
  for (let err = e; err && typeof err === 'object'; err = (err as { cause?: unknown }).cause) {
    if ((err as { code?: unknown }).code === '23505') return true
  }
  return false
}

const ARTIFACT_VERSION_ATTEMPTS = 3

/**
 * Append a new artifact version (edit/regenerate) atomically: insert the version
 * row and point the artifact at it (denormalized current fields + bumped version).
 * The new binary is rendered/uploaded by the caller; `storagePath` is its path.
 *
 * Two saves racing can both read version N (audit X10). The unique
 * (artifact_id, version) index (migration 0025) refuses the second N+1, and the
 * losing save is retried as a whole, reading the newest version again, up to
 * three attempts in all; any other error, or a third conflict, is thrown.
 */
export async function addArtifactVersion(artifactId: number, data: {
  type: string; title: string; format: string | null; content: string | null; storagePath: string
}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const [latest] = await tx.select({ v: artifactVersions.version }).from(artifactVersions)
          .where(eq(artifactVersions.artifactId, artifactId))
          .orderBy(desc(artifactVersions.version))
          .limit(1)
        const nextVersion = (latest?.v ?? 0) + 1
        await tx.insert(artifactVersions).values({
          artifactId, version: nextVersion, type: data.type, title: data.title,
          format: data.format, content: data.content, storagePath: data.storagePath,
        })
        await tx.update(artifacts).set({
          type: data.type, title: data.title, format: data.format, content: data.content,
          storagePath: data.storagePath, currentVersion: nextVersion,
        }).where(eq(artifacts.id, artifactId))
        return { version: nextVersion }
      })
    } catch (e) {
      if (attempt >= ARTIFACT_VERSION_ATTEMPTS || !isUniqueViolation(e)) throw e
    }
  }
}

/** Restore an existing version as current (no new row; just re-point the artifact). */
export async function restoreArtifactVersion(artifactId: number, version: number) {
  return await db.transaction(async (tx) => {
    const [v] = await tx.select().from(artifactVersions)
      .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version)))
    if (!v) return null
    await tx.update(artifacts).set({
      type: v.type, title: v.title, format: v.format, content: v.content,
      storagePath: v.storagePath, currentVersion: v.version,
    }).where(eq(artifacts.id, artifactId))
    return { version: v.version }
  })
}

// Row → API shape with a signed download URL (best-effort). Uses the generous
// artifact TTL so the link doesn't expire before the user clicks Download.
// HTML downloads go through the same-origin raw route instead: Supabase's storage
// endpoint refuses to serve text/html as HTML, so its signed URLs arrive named .txt.
async function toArtifactSummary(r: typeof artifacts.$inferSelect) {
  return {
    id: r.id, chatId: r.chatId, type: r.type, title: r.title, status: r.status, createdAt: r.createdAt,
    format: r.format, content: r.content, version: r.currentVersion,
    downloadUrl: r.type === 'html' ? `/api/artifacts/${r.id}/raw?download=1` : await signedArtifactUrl(r.storagePath),
  }
}

export async function getChatArtifacts(chatId: number) {
  const rows = await db.select().from(artifacts).where(eq(artifacts.chatId, chatId)).orderBy(asc(artifacts.createdAt))
  return await Promise.all(rows.map(toArtifactSummary))
}

export async function deleteArtifact(id: number) {
  return await db.delete(artifacts).where(eq(artifacts.id, id)).returning()
}

// Bounded gallery list: recent artifacts + source metadata (chat title, project name)
// and an "edited" timestamp = the latest version's created_at (fallback: the artifact's).
export async function getAllArtifacts(limit = 60) {
  const rows = await db
    .select({
      id: artifacts.id, chatId: artifacts.chatId, type: artifacts.type, title: artifacts.title,
      status: artifacts.status, createdAt: artifacts.createdAt, format: artifacts.format,
      content: artifacts.content, version: artifacts.currentVersion, storagePath: artifacts.storagePath,
      chatTitle: chats.title, projectName: projects.name,
      editedAt: sql<Date>`max(${artifactVersions.createdAt})`,
    })
    .from(artifacts)
    .leftJoin(chats, eq(artifacts.chatId, chats.id))
    .leftJoin(projects, eq(artifacts.projectId, projects.id))
    .leftJoin(artifactVersions, eq(artifactVersions.artifactId, artifacts.id))
    .groupBy(artifacts.id, chats.title, projects.name)
    .orderBy(desc(artifacts.createdAt))
    .limit(limit)

  const urlMap = await signedArtifactUrls(rows.map(r => r.storagePath))
  return rows.map(r => ({
    id: r.id, chatId: r.chatId, type: r.type, title: r.title, status: r.status,
    createdAt: r.createdAt, format: r.format, content: r.content, version: r.version,
    chatTitle: r.chatTitle, projectName: r.projectName,
    editedAt: r.editedAt ?? r.createdAt,
    downloadUrl: r.type === 'html'
      ? `/api/artifacts/${r.id}/raw?download=1`
      : r.storagePath ? (urlMap.get(r.storagePath) ?? null) : null,
  }))
}

// New-artifact authoring: create a standalone host chat (chat_id is NOT NULL) + a blank
// template artifact (v1), opened in the workspace editor by the client.
export async function createBlankArtifact(type: ArtifactType): Promise<{
  artifactId: number
  chatId: number
  /** The host chat, so the client can list it without reloading its chats (U16). */
  chat: { id: number; projectId: number | null; title: string; archived: boolean | null }
}> {
  if (!isStorageConfigured()) throw new Error('File storage is not configured.')
  const tpl = blankArtifactTemplate(type)
  const renderContent: string | SheetSpec[] =
    tpl.format === 'sheets' ? (JSON.parse(tpl.content) as SheetSpec[]) : tpl.content

  const [chat] = await createStandaloneChat(tpl.title)
  if (!chat) throw new Error('Failed to create host chat')

  let path: string | null = null
  try {
    const { buffer, contentType, ext } = await renderArtifact(type, tpl.title, renderContent, artifactLanguage(type, tpl.format))
    path = artifactStoragePath(null, tpl.title, ext)
    await uploadBuffer(path, buffer, contentType)
    const [art] = await createArtifact({
      chatId: chat.id, type, title: tpl.title,
      storagePath: path, status: 'ready', format: tpl.format, content: tpl.content,
    })
    if (!art) throw new Error('Failed to persist artifact')
    return {
      artifactId: art.id,
      chatId: chat.id,
      chat: { id: chat.id, projectId: chat.projectId, title: chat.title, archived: chat.archived },
    }
  } catch (e) {
    // Roll back so a failed create leaves no orphan host chat or storage object.
    if (path) await removeObjects([path]).catch(() => {})
    await deleteChat(chat.id).catch(() => {})
    throw e
  }
}

// ── Memory Suggestion Actions (auto-memory) ──

export async function createMemorySuggestions(projectId: number, chatId: number | null, texts: string[]) {
  if (texts.length === 0) return []
  const rows = texts.map(text => ({ projectId, chatId, text }))
  return await db.insert(memorySuggestions).values(rows).returning()
}

export async function getPendingSuggestions(projectId: number) {
  return await db.select().from(memorySuggestions)
    .where(and(eq(memorySuggestions.projectId, projectId), eq(memorySuggestions.status, 'pending')))
    .orderBy(desc(memorySuggestions.createdAt))
}

export async function countPendingSuggestions(projectId: number) {
  const [row] = await db.select({ value: count() }).from(memorySuggestions)
    .where(and(eq(memorySuggestions.projectId, projectId), eq(memorySuggestions.status, 'pending')))
  return row?.value ?? 0
}

export async function getRecentlyDismissed(projectId: number, limit = 50) {
  const rows = await db.select({ text: memorySuggestions.text }).from(memorySuggestions)
    .where(and(eq(memorySuggestions.projectId, projectId), eq(memorySuggestions.status, 'dismissed')))
    .orderBy(desc(memorySuggestions.createdAt))
    .limit(limit)
  return rows.map(r => r.text)
}

export async function acceptSuggestion(id: number, overrideText?: string) {
  // Transactional + SQL-side append so two concurrent accepts (or an accept racing
  // a memory edit) can't lost-update projects.memory, and the project + suggestion
  // never end up inconsistent on a partial failure. Only a PENDING suggestion is
  // accepted (audit B15): the status flip is the claim, so a second accept of the
  // same row, or an accept of a dismissed one, gets no row back and appends nothing.
  return await db.transaction(async (tx) => {
    const [row] = await tx.update(memorySuggestions)
      .set({ status: 'accepted' })
      .where(and(eq(memorySuggestions.id, id), eq(memorySuggestions.status, 'pending')))
      .returning()
    if (!row) return null
    const text = (overrideText ?? row.text).trim()
    const [updated] = await tx.update(projects)
      .set({
        memory: sql`case when ${projects.memory} is null or ${projects.memory} = '' then ${text} else ${projects.memory} || chr(10) || ${text} end`,
        updatedAt: new Date(),
      })
      .where(eq(projects.id, row.projectId))
      .returning({ memory: projects.memory })
    return { memory: updated?.memory ?? text }
  })
}

export async function dismissSuggestion(id: number) {
  return await db.update(memorySuggestions).set({ status: 'dismissed' }).where(eq(memorySuggestions.id, id))
}

// ── Generated Images Actions (Images gallery) ──

const IMAGE_URL_TTL_SECONDS = 60 * 60 // 1h — generous enough for a browsing session
const IMAGE_LIST_LIMIT = 60

export async function createGeneratedImage(data: {
  projectId: number | null
  prompt: string
  aspectRatio?: string | null
  mediaType: string
  storagePath: string
  fileSize: number
}) {
  const [row] = await db.insert(generatedImages).values({
    projectId: data.projectId ?? null,
    prompt: data.prompt,
    aspectRatio: data.aspectRatio ?? null,
    mediaType: data.mediaType,
    storagePath: data.storagePath,
    fileSize: data.fileSize,
  }).returning()
  return row ?? null
}

/**
 * List generated images, optionally filtered by project, newest-first.
 * - `projectId` = number → filter to that project
 * - `projectId` = null    → standalone images only (projectId IS NULL)
 * - `projectId` = undefined → all images (no filter)
 */
export async function getGeneratedImages(
  projectId?: number | null,
): Promise<import('@/types').GeneratedImageSummary[]> {
  const where =
    projectId === undefined
      ? undefined
      : projectId === null
        ? isNull(generatedImages.projectId)
        : eq(generatedImages.projectId, projectId)

  const rows = await db.select().from(generatedImages)
    .where(where)
    .orderBy(desc(generatedImages.createdAt))
    .limit(IMAGE_LIST_LIMIT)

  if (!isStorageConfigured()) {
    return rows.map(r => ({
      id: r.id, projectId: r.projectId, prompt: r.prompt, aspectRatio: r.aspectRatio,
      mediaType: r.mediaType, fileSize: r.fileSize, createdAt: r.createdAt, url: null,
    }))
  }

  const urlMap = await createSignedDownloadUrls(rows.map(r => r.storagePath), IMAGE_URL_TTL_SECONDS)
  return rows.map(r => ({
    id: r.id, projectId: r.projectId, prompt: r.prompt, aspectRatio: r.aspectRatio,
    mediaType: r.mediaType, fileSize: r.fileSize, createdAt: r.createdAt,
    url: urlMap.get(r.storagePath) ?? null,
  }))
}

export async function deleteGeneratedImage(id: number) {
  const [row] = await db.select({ storagePath: generatedImages.storagePath })
    .from(generatedImages)
    .where(eq(generatedImages.id, id))
  if (!row) return
  // Best-effort storage cleanup before row deletion so Storage and DB stay consistent.
  await removeObjects([row.storagePath]).catch(e =>
    console.warn('[deleteGeneratedImage] storage cleanup failed for:', row.storagePath, e instanceof Error ? e.message : e)
  )
  await db.delete(generatedImages).where(eq(generatedImages.id, id))
}
