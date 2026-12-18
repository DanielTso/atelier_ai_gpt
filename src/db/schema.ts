import { pgTable, text, integer, boolean, timestamp, vector, index, uniqueIndex, jsonb, numeric, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const idPk = () => integer('id').primaryKey().generatedAlwaysAsIdentity();
const createdAt = (name = 'created_at') => timestamp(name, { withTimezone: true }).defaultNow();

export const projects = pgTable('projects', {
  id: idPk(),
  name: text('name').notNull(),
  icon: text('icon'),
  defaultPersonaId: text('default_persona_id'),
  defaultModel: text('default_model'),
  memory: text('memory'),
  instructions: text('instructions'),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
}).enableRLS();

export const chats = pgTable('chats', {
  id: idPk(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  archived: boolean('archived').notNull().default(false),
  systemPrompt: text('system_prompt'),
  summary: text('summary'),
  summaryUpToMessageId: integer('summary_up_to_message_id'),
  createdAt: createdAt(),
}, (table) => [
  index('idx_chats_project_id').on(table.projectId),
  index('idx_chats_created_at').on(table.createdAt),
  index('idx_chats_archived_project').on(table.projectId, table.archived, table.createdAt),
]).enableRLS();

export const messages = pgTable('messages', {
  id: idPk(),
  chatId: integer('chat_id').references(() => chats.id, { onDelete: 'cascade' }).notNull(),
  role: text('role').notNull(),
  content: text('content').notNull(),
  createdAt: createdAt(),
}, (table) => [
  index('idx_messages_chat_id').on(table.chatId),
  index('idx_messages_created_at').on(table.createdAt),
  // Prior audit D4 (migration 0025): the roles saveMessage allows. Keep in sync
  // with VALID_MESSAGE_ROLES in src/lib/chatTurnDb.ts.
  check('messages_role_chk', sql`${table.role} in ('user', 'assistant', 'system')`),
]).enableRLS();

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
}).enableRLS();

export const messageEmbeddings = pgTable('message_embeddings', {
  id: idPk(),
  messageId: integer('message_id').references(() => messages.id, { onDelete: 'cascade' }).notNull(),
  chatId: integer('chat_id').references(() => chats.id, { onDelete: 'cascade' }).notNull(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  embedding: vector('embedding', { dimensions: 768 }).notNull(),
  createdAt: createdAt(),
}, (table) => [
  index('idx_embeddings_chat_id').on(table.chatId),
  index('idx_embeddings_project_id').on(table.projectId),
  uniqueIndex('idx_embeddings_message_id').on(table.messageId),
  index('idx_embeddings_vector').using('hnsw', table.embedding.op('vector_cosine_ops')),
]).enableRLS();

export const documents = pgTable('documents', {
  id: idPk(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }).notNull(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  charCount: integer('char_count').notNull(),
  chunkCount: integer('chunk_count').default(0),
  status: text('status').notNull().default('processing'),
  errorMessage: text('error_message'),
  storagePath: text('storage_path'),
  thumbnailPath: text('thumbnail_path'),
  extractionMethod: text('extraction_method'),
  pageCount: integer('page_count'),
  pagesExtracted: integer('pages_extracted'),
  extractionPartial: boolean('extraction_partial').notNull().default(false),
  failedPages: jsonb('failed_pages').$type<number[] | null>(),
  revision: integer('revision').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (table) => [
  index('idx_documents_project_id').on(table.projectId),
  // Prior audit D4 (migration 0025): the document lifecycle's four states. A
  // stray value (e.g. 'Ready') would drop the row from the chat route's
  // ready-document filter and from the stale-processing reaper.
  check('documents_status_chk', sql`${table.status} in ('uploading', 'processing', 'ready', 'error')`),
]).enableRLS();

// Superseded document revisions — files retained for an audit trail; no chunks
// (RAG only searches the current revision, which lives on the `documents` row).
export const documentRevisions = pgTable('document_revisions', {
  id: idPk(),
  documentId: integer('document_id').references(() => documents.id, { onDelete: 'cascade' }).notNull(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }).notNull(),
  revision: integer('revision').notNull(),
  filename: text('filename').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  storagePath: text('storage_path'),
  thumbnailPath: text('thumbnail_path'),
  charCount: integer('char_count'),
  chunkCount: integer('chunk_count'),
  extractionMethod: text('extraction_method'),
  createdAt: createdAt(),
}, (table) => [
  index('idx_doc_revisions_document_id').on(table.documentId),
  index('idx_document_revisions_project_id').on(table.projectId),
]).enableRLS();

export const documentChunks = pgTable('document_chunks', {
  id: idPk(),
  documentId: integer('document_id').references(() => documents.id, { onDelete: 'cascade' }).notNull(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }).notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  content: text('content').notNull(),
  embedding: vector('embedding', { dimensions: 768 }),
  pageStart: integer('page_start'),
  pageEnd: integer('page_end'),
  createdAt: createdAt(),
}, (table) => [
  // One row per chunk position (audit D2): a second ingest of the same document
  // can no longer add a duplicate chunk set. Migration 0022 de-duplicates first.
  // Its leading column serves every document_id lookup, so the old single-column
  // idx_chunks_document_id was dropped (migration 0025).
  uniqueIndex('uq_chunks_document_chunk').on(table.documentId, table.chunkIndex),
  index('idx_chunks_project_id').on(table.projectId),
  index('idx_chunks_vector').using('hnsw', table.embedding.op('vector_cosine_ops')),
]).enableRLS();

export const artifacts = pgTable('artifacts', {
  id: idPk(),
  chatId: integer('chat_id').references(() => chats.id, { onDelete: 'cascade' }).notNull(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  title: text('title').notNull(),
  storagePath: text('storage_path').notNull(),
  status: text('status').notNull().default('ready'),
  errorMessage: text('error_message'),
  // D2: source that produced the binary, so it can be previewed/edited/regenerated.
  // `format` is 'markdown' | 'sheets' | 'html' — EXCEPT for type='code' rows, where
  // it stores the code LANGUAGE id ('python' | 'bash' | ... — see CODE_LANGUAGES in
  // src/lib/artifacts/code.ts, and artifactLanguage() for the read-side helper).
  // `content` is the markdown/html/source string or JSON sheets.
  format: text('format'),
  content: text('content'),
  currentVersion: integer('current_version').notNull().default(1),
  createdAt: createdAt(),
}, (table) => [
  index('idx_artifacts_chat_id').on(table.chatId),
  index('idx_artifacts_project_id').on(table.projectId),
]).enableRLS();

// D2: one row per artifact version (create / edit / regenerate). The active one is
// `artifacts.current_version`. Prior versions retained (files kept in Storage),
// mirroring document revisions.
export const artifactVersions = pgTable('artifact_versions', {
  id: idPk(),
  artifactId: integer('artifact_id').references(() => artifacts.id, { onDelete: 'cascade' }).notNull(),
  version: integer('version').notNull(),
  type: text('type').notNull(),
  title: text('title').notNull(),
  format: text('format'),
  content: text('content'),
  storagePath: text('storage_path').notNull(),
  createdAt: createdAt(),
}, (table) => [
  index('idx_artifact_versions_artifact_id').on(table.artifactId),
  // One row per version number (audit X10): two saves racing can no longer both
  // write version N+1; addArtifactVersion retries the one that loses. Migration
  // 0025 renumbers existing duplicates first.
  uniqueIndex('uq_artifact_versions_artifact_version').on(table.artifactId, table.version),
]).enableRLS();

export const personaUsage = pgTable('persona_usage', {
  id: idPk(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  chatId: integer('chat_id').references(() => chats.id, { onDelete: 'cascade' }),
  personaId: text('persona_id').notNull(),
  modelUsed: text('model_used'),
  messageCount: integer('message_count').default(0),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).defaultNow(),
}, (table) => [
  index('idx_persona_usage_project_id').on(table.projectId),
  index('idx_persona_usage_chat_id').on(table.chatId),
]).enableRLS();

export const messageAttachments = pgTable('message_attachments', {
  id: idPk(),
  messageId: integer('message_id').references(() => messages.id, { onDelete: 'cascade' }).notNull(),
  chatId: integer('chat_id').references(() => chats.id, { onDelete: 'cascade' }).notNull(),
  filename: text('filename').notNull(),
  mediaType: text('media_type').notNull(),
  dataUrl: text('data_url'),
  storagePath: text('storage_path'),
  fileSize: integer('file_size').notNull(),
  createdAt: createdAt(),
}, (table) => [
  index('idx_attachments_message_id').on(table.messageId),
  index('idx_attachments_chat_id').on(table.chatId),
]).enableRLS();

// Gallery of images generated by Nano Banana 2 — both from the standalone
// /api/images/generate route and (phase 3) from the chat generate_image tool.
// projectId is nullable: null means "standalone" (not associated with a project).
export const generatedImages = pgTable('generated_images', {
  id: idPk(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  prompt: text('prompt').notNull(),
  aspectRatio: text('aspect_ratio'),
  mediaType: text('media_type').notNull(),
  storagePath: text('storage_path').notNull(),
  fileSize: integer('file_size').notNull().default(0),
  createdAt: createdAt(),
}, (table) => [
  index('idx_generated_images_project_created').on(table.projectId, table.createdAt.desc()),
]).enableRLS();

// Cost visibility (spec C6): one row per LLM generation, written best-effort by
// recordUsage() (src/lib/usage.ts) from every LLM call site — chat,
// artifact-regenerate, summarize, generate-title, memory-suggest (historical: classify),
// and (audit C5, migration 0023) suggest-followups, query-rewrite, rerank,
// image-generate, vision-extract.
// costUsd is computed and FROZEN at write time: a later price change must never
// silently reprice history. chatId/projectId are SET NULL (not cascade) so
// spend history survives chat/project deletion — a usage row is a billing
// record, not chat content (same rationale as memorySuggestions.chatId).
export const usageEvents = pgTable('usage_events', {
  id: idPk(),
  chatId: integer('chat_id').references(() => chats.id, { onDelete: 'set null' }),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
  purpose: text('purpose').notNull(),
  model: text('model').notNull(),
  // FRESH (non-cached) input tokens ONLY — NOT the AI SDK's `usage.inputTokens`,
  // which on Anthropic is the INCLUSIVE sum fresh + cacheRead + cacheWrite
  // (verified against @ai-sdk/anthropic@3.0.98 dist/index.mjs:1869-1875). The
  // three input columns here are mutually exclusive, so rollups can SUM them
  // without double-counting: inputTokens + cacheReadTokens +
  // cacheCreationTokens = the SDK's inclusive `usage.inputTokens`.
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  // Anthropic's `cache_creation_input_tokens` (spec C6 column name). The AI SDK
  // surfaces the same quantity as `inputTokenDetails.cacheWriteTokens`.
  cacheCreationTokens: integer('cache_creation_tokens').notNull().default(0),
  // numeric, not float: exact decimal storage for money (scale 8 = hundredths
  // of a microdollar; one token at the cheapest current rate is 1e-6 USD).
  costUsd: numeric('cost_usd', { precision: 12, scale: 8, mode: 'number' }).notNull(),
  costEstimated: boolean('cost_estimated').notNull().default(false),
  createdAt: createdAt(),
}, (table) => [
  index('idx_usage_events_chat_id').on(table.chatId),
  index('idx_usage_events_model_created').on(table.model, table.createdAt),
  // Audit D3: the monthly rollup filters created_at alone (unservable by the
  // composite above), and project_id is SET NULL on project delete — without
  // this index every project delete seq-scans the fastest-growing table.
  index('idx_usage_events_created_at').on(table.createdAt),
  index('idx_usage_events_project_id').on(table.projectId),
  // Audit D4: purpose is the only free-text enum a rollup groups on. Keep in
  // sync with the UsagePurpose union in src/lib/usage.ts. Never drop a value
  // stored rows already hold ('classify' outlives /api/classify): the CHECK is
  // re-validated against every existing row when it is replaced.
  check('usage_events_purpose_chk', sql`${table.purpose} in ('chat', 'artifact-regenerate', 'summarize', 'generate-title', 'classify', 'memory-suggest', 'suggest-followups', 'query-rewrite', 'rerank', 'image-generate', 'vision-extract')`),
  check('usage_events_tokens_nonneg_chk', sql`${table.inputTokens} >= 0 and ${table.outputTokens} >= 0 and ${table.cacheReadTokens} >= 0 and ${table.cacheCreationTokens} >= 0 and ${table.costUsd} >= 0`),
]).enableRLS();

// Auto-memory: throttled Gemini pass proposes durable project facts as pending
// suggestions; accepting one appends to projects.memory. chatId is SET NULL on
// chat delete so project-level suggestions survive when their chat is removed.
export const memorySuggestions = pgTable('memory_suggestions', {
  id: idPk(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }).notNull(),
  chatId: integer('chat_id').references(() => chats.id, { onDelete: 'set null' }),
  text: text('text').notNull(),
  status: text('status').notNull().default('pending'),
  createdAt: createdAt(),
}, (table) => [
  // Covers the hot query: filter (project_id, status) + ORDER BY created_at DESC.
  index('idx_memory_suggestions_project_status').on(table.projectId, table.status, table.createdAt.desc()),
  index('idx_memory_suggestions_chat_id').on(table.chatId),
]).enableRLS();
