// Server-only DB writes for document ingest that must NOT be callable from the
// browser. Deliberately not in the 'use server' actions module (every export
// there is a network endpoint); import it from route handlers and other server
// modules only (the actions module may import it; it must not re-export it).
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '@/db'
import { documents, documentChunks, documentRevisions } from '@/db/schema'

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
