// Server-only DB writes for chat turns that must NOT be callable from the
// browser. Deliberately not in the 'use server' actions module (every export
// there is a network endpoint); import it from route handlers and other server
// modules only (the actions module may import it; it must not re-export it).
import { and, asc, desc, eq, gt, inArray, lte, sql } from 'drizzle-orm'
import { db } from '@/db'
import { projects, chats, messages, messageAttachments, messageEmbeddings, artifacts, artifactVersions } from '@/db/schema'
import { isStorageConfigured, removeObjects } from '@/lib/storage'

// The cap every write of a message's text applies (saveMessage and the reply
// writes below).
const MAX_MESSAGE_LEN = 200_000
// Keep in sync with the messages_role_chk CHECK in src/db/schema.ts (migration 0025).
const VALID_MESSAGE_ROLES = new Set(['user', 'assistant', 'system'])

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

export async function updateChatSummary(chatId: number, summary: string, summaryUpToMessageId: number) {
  return await db.update(chats)
    .set({ summary, summaryUpToMessageId })
    .where(eq(chats.id, chatId))
    .returning()
}

/**
 * The subset of a reply's attachment `paths` whose Storage objects may be removed
 * when the reply is regenerated or deleted (audit R4). A generated image
 * (`attachments/<chatId>/generated/<uuid>.<ext>`) is kept when an artifact of the
 * same chat embeds it — in its current content or in any of its versions (an
 * older one can be restored) — because the artifact outlives the reply. The
 * embedded URL carries the path URL-encoded, so the match is on the file name
 * (the last segment, a UUID), a plain substring of the content. Every other path
 * is returned unchanged. If the lookup fails, every generated path is kept: a
 * kept object is recoverable, a deleted one is not. `deleteChat` sweeps what is
 * kept here.
 */
export async function pathsSafeToRemove(chatId: number, paths: string[]): Promise<string[]> {
  const fileName = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  const isGenerated = (p: string) => p.includes('/generated/')
  const names = [...new Set(paths.filter(isGenerated).map(fileName))]
  if (names.length === 0) return paths
  try {
    const candidates = sql.join(names.map(n => sql`(${n}::text)`), sql`, `)
    const embedded = await db.select({ name: sql<string>`n.name` })
      .from(sql`(VALUES ${candidates}) AS n(name)`)
      .where(sql`EXISTS (SELECT 1 FROM ${artifacts} WHERE ${artifacts.chatId} = ${chatId} AND strpos(${artifacts.content}, n.name) > 0)
        OR EXISTS (SELECT 1 FROM ${artifactVersions} JOIN ${artifacts} ON ${artifacts.id} = ${artifactVersions.artifactId}
          WHERE ${artifacts.chatId} = ${chatId} AND strpos(${artifactVersions.content}, n.name) > 0)`)
    const keep = new Set(embedded.map(r => r.name))
    return paths.filter(p => !(isGenerated(p) && keep.has(fileName(p))))
  } catch (e) {
    console.warn('[attachments] artifact lookup failed; keeping generated images:', e instanceof Error ? e.message : e)
    return paths.filter(p => !isGenerated(p))
  }
}

/**
 * Regenerate (audit D2): save the new reply IN PLACE of the reply it replaces —
 * same row id, same `created_at` (getChatMessages orders by it) — and return the
 * row id. Called by `/api/chat`'s turn recorder at its first write — once the
 * reply has savable content — so a regenerate that fails, or is stopped before
 * its first token, persists nothing and the old reply survives; from then on the
 * row holds the new (partial) text, kept current by `updateAssistantReplyContent`.
 *
 * One transaction: drop the old reply's attachment rows and embedding (they
 * describe the old text), then rewrite its content. The UPDATE is scoped to this
 * chat's assistant row, so it can never touch anything else; if it matches no
 * row (deleted meanwhile, e.g. by message Delete in another tab), a fresh
 * assistant row is inserted instead. The old attachments' Storage objects are
 * removed after the commit, best-effort (the paths are logged on failure) —
 * except generated images an artifact of the chat embeds (`pathsSafeToRemove`).
 */
export async function replaceAssistantReply(chatId: number, replaceMessageDbId: number, text: string): Promise<number> {
  const content = text.slice(0, MAX_MESSAGE_LEN)
  const { id, storagePaths } = await db.transaction(async (tx) => {
    // Scope the child deletes to a row that really is this chat's reply. Locked
    // FIRST, before its attachments are read: a superseded turn linking its
    // generated images (`linkGeneratedImages`, which locks the row FOR SHARE)
    // either commits before this — and its rows are read and dropped below — or
    // waits and then finds the row no longer holds its text.
    const [target] = await tx.select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, replaceMessageDbId), eq(messages.chatId, chatId), eq(messages.role, 'assistant')))
      .for('update')
    const attachmentRows = await tx.select({ storagePath: messageAttachments.storagePath })
      .from(messageAttachments)
      .where(eq(messageAttachments.messageId, replaceMessageDbId))
    if (target) {
      await tx.delete(messageAttachments).where(eq(messageAttachments.messageId, target.id))
      await tx.delete(messageEmbeddings).where(eq(messageEmbeddings.messageId, target.id))
    }
    const [updated] = await tx.update(messages)
      .set({ content })
      .where(and(eq(messages.id, replaceMessageDbId), eq(messages.chatId, chatId), eq(messages.role, 'assistant')))
      .returning({ id: messages.id })
    if (updated) {
      const paths = attachmentRows.map(r => r.storagePath).filter((p): p is string => Boolean(p))
      return { id: updated.id, storagePaths: paths }
    }
    const [inserted] = await tx.insert(messages)
      .values({ chatId, role: 'assistant', content })
      .returning({ id: messages.id })
    return { id: inserted.id, storagePaths: [] as string[] }
  })

  // Same "recently active" bump an ordinary saveMessage gives the chat's project.
  await db.execute(sql`UPDATE projects SET updated_at = now() WHERE id = (SELECT project_id FROM chats WHERE id = ${chatId})`)
    .catch(e => console.error('[replaceAssistantReply] project touch failed:', e))

  if (storagePaths.length > 0 && isStorageConfigured()) {
    // A generated image an artifact of this chat embeds stays (pathsSafeToRemove).
    const removable = await pathsSafeToRemove(chatId, storagePaths)
    if (removable.length > 0) {
      await removeObjects(removable).catch(e =>
        console.warn('[attachments] storage cleanup failed for paths:', removable, e instanceof Error ? e.message : e))
    }
  }
  return id
}

/**
 * Streaming checkpoint (audit R2): rewrite the content of the assistant row the
 * turn recorder already wrote — nothing else (no attachment, embedding or
 * project changes). Scoped to this chat's assistant row, like
 * `replaceAssistantReply`.
 *
 * Compare-and-set: the row is rewritten only while it holds one of `previous`,
 * the texts this turn may have left there (capped the way they were stored): the
 * last write it saw acknowledged, plus any write that threw and so may or may not
 * have committed. One statement, whatever the list holds. Resolves true when it
 * was rewritten and false when no row matched — deleted meanwhile (e.g. by
 * message Delete in another tab), or taken over by another turn (a regenerate's
 * `replaceAssistantReply`). That is a logged no-op: a deleted reply is never
 * resurrected, and a taken-over one is never overwritten. An empty `previous`
 * throws before any query: a caller bug must read as a failed write, never as
 * supersession.
 */
export async function updateAssistantReplyContent(chatId: number, id: number, text: string, previous: readonly string[]): Promise<boolean> {
  if (previous.length === 0) throw new Error('updateAssistantReplyContent needs at least one previous text')
  const [updated] = await db.update(messages)
    .set({ content: text.slice(0, MAX_MESSAGE_LEN) })
    .where(and(
      eq(messages.id, id),
      eq(messages.chatId, chatId),
      eq(messages.role, 'assistant'),
      inArray(messages.content, previous.map(p => p.slice(0, MAX_MESSAGE_LEN))),
    ))
    .returning({ id: messages.id })
  if (!updated) console.warn(`[chat] assistant message ${id} of chat ${chatId} was deleted or taken over by another turn; reply text not updated`)
  return Boolean(updated)
}

/** A `generate_image` result the tool uploaded to `attachments/<chatId>/generated/`. */
export type GeneratedImage = { storagePath: string; mediaType: string; filename: string; fileSize: number }

/**
 * Link a turn's generated images (`generate_image`, already in Storage) to the
 * reply row the turn wrote: one `message_attachments` row per image, so
 * `getChatAttachments` re-signs them and the reply shows them after a reload.
 * Called by `/api/chat` after each write of the reply that landed and at turn end
 * (src/lib/image/turnImages.ts). Server-only: no client path names a Storage path.
 *
 * Compare-and-set, like `updateAssistantReplyContent`: the images are linked
 * only while the row is still this chat's assistant row holding `expectedText`,
 * the text the turn last wrote there. The row is locked FOR SHARE for the insert,
 * so a regenerate (`replaceAssistantReply`, which locks it FOR UPDATE first) or
 * a checkpoint of another turn either waits for the link to commit or has
 * already changed the text, and then nothing is linked. All or nothing; resolves
 * to the number of images linked (0 when the row is not the turn's). Rejects on
 * a DB error.
 *
 * Idempotent: an image this row already names is counted as linked and not
 * inserted again — a COMMIT whose acknowledgement was lost reads as a failure,
 * and the caller links the same images again.
 */
export async function linkGeneratedImages(chatId: number, messageId: number, expectedText: string, images: GeneratedImage[]): Promise<number> {
  if (images.length === 0) return 0
  return db.transaction(async (tx) => {
    const [owned] = await tx.select({ id: messages.id })
      .from(messages)
      .where(and(
        eq(messages.id, messageId),
        eq(messages.chatId, chatId),
        eq(messages.role, 'assistant'),
        eq(messages.content, expectedText.slice(0, MAX_MESSAGE_LEN)),
      ))
      .for('share')
    if (!owned) return 0
    const present = await tx.select({ storagePath: messageAttachments.storagePath })
      .from(messageAttachments)
      .where(and(eq(messageAttachments.messageId, messageId), inArray(messageAttachments.storagePath, images.map(i => i.storagePath))))
    const already = new Set(present.map(r => r.storagePath))
    const missing = images.filter(i => !already.has(i.storagePath))
    if (missing.length > 0) {
      await tx.insert(messageAttachments)
        .values(missing.map(i => ({
          messageId, chatId, filename: i.filename, mediaType: i.mediaType,
          storagePath: i.storagePath, dataUrl: null, fileSize: i.fileSize,
        })))
    }
    return images.length
  })
}

/**
 * Take back a superseded turn's generated images: delete this chat's attachment
 * rows that name `paths` — whichever reply they landed on. A turn's eager link
 * can pass its compare-and-set while another tab's regenerate holds the same text
 * (two media-first replies both hold ''), and the turn only learns it lost the
 * row later. The paths are this turn's own uploads (`<uuid>` names), so no other
 * reply's image is touched. A no-op when the take-over already dropped them.
 * Resolves to the number of rows deleted.
 */
export async function unlinkGeneratedImages(chatId: number, paths: string[]): Promise<number> {
  if (paths.length === 0) return 0
  const deleted = await db.delete(messageAttachments)
    .where(and(eq(messageAttachments.chatId, chatId), inArray(messageAttachments.storagePath, paths)))
    .returning({ id: messageAttachments.id })
  return deleted.length
}

/** The subset of `paths` that some `message_attachments` row still names: never remove those objects. */
export async function attachmentPathsInUse(paths: string[]): Promise<string[]> {
  if (paths.length === 0) return []
  const rows = await db.selectDistinct({ storagePath: messageAttachments.storagePath })
    .from(messageAttachments)
    .where(inArray(messageAttachments.storagePath, paths))
  return rows.map(r => r.storagePath).filter((p): p is string => Boolean(p))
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

export async function getProjectContext(id: number) {
  const [row] = await db
    .select({ memory: projects.memory, instructions: projects.instructions })
    .from(projects)
    .where(eq(projects.id, id))
  return row ?? null
}
