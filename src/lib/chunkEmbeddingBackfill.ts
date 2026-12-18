// Document-chunk embedding backfill (C2 review), the sibling of the message one in
// embeddingBackfill.ts. An ingest embeds every chunk before its commit; chunks whose
// embed failed are stored with a NULL embedding and found by keyword search only.
// When the embed pool's breaker trips part-way through a new upload, the document
// is still 'ready' (some chunks embedded) with most of its chunks keyword-only, and
// nothing ever re-embedded them. This does.
//
// Deliberately NOT a server action: it calls the embedding provider for up to 1,000
// chunks per run, so it is an operator step, run with
// scripts/backfill-chunk-embeddings.ts (`--dry-run` first). Running it against
// production is owner-approved.
import { and, asc, count, countDistinct, eq, gte, isNull, like, sql } from 'drizzle-orm'
import { db } from '@/db'
import { documentChunks, documents } from '@/db/schema'
import { embedContents } from '@/lib/embedChunks'
import { EMBEDDING_STOPPED_NOTE_PREFIX } from '@/lib/documents/embeddingNote'

export const CHUNK_BACKFILL_MAX_LIMIT = 1000

export interface ChunkBackfillResult {
  /** Chunks embedded and stored this run. */
  embedded: number
  /** Chunks attempted this run whose embedding could not be made or stored (they stay keyword-only). */
  failed: number
  /** Chunks selected but never attempted: the provider failed several times in a row and the run stopped. */
  skipped: number
  /** Chunks embedded but not written: replaced by a re-ingest, or embedded by someone else, while the run embedded them. */
  superseded: number
  /** Keyword-only chunks of ready documents still left after the run. */
  remaining: number
  /** Documents whose "embedding stopped early" note was cleared because none of their chunks is keyword-only any more. */
  notesCleared: number
}

// A chunk with no embedding, of a document that is 'ready'. A document that is
// 'processing' is about to get a new chunk set, and one that is 'error' is
// retried by the user; their chunks are left alone.
function missingFilter(since?: Date) {
  return and(
    isNull(documentChunks.embedding),
    eq(documents.status, 'ready'),
    since ? gte(documentChunks.createdAt, since) : undefined,
  )
}

/** How many keyword-only chunks of ready documents there are, and in how many documents (read-only; no provider call). */
export async function countChunksMissingEmbeddings(since?: Date): Promise<{ chunks: number; documents: number }> {
  const [row] = await db.select({ chunks: count(), documents: countDistinct(documentChunks.documentId) })
    .from(documentChunks)
    .innerJoin(documents, eq(documents.id, documentChunks.documentId))
    .where(missingFilter(since))
  return { chunks: row?.chunks ?? 0, documents: row?.documents ?? 0 }
}

/**
 * Embeds up to `limit` keyword-only chunks of ready documents, oldest first.
 * Idempotent and safe to interrupt: it only selects chunks whose embedding is
 * NULL, and each chunk is written on its own (`... WHERE id = ? AND embedding IS
 * NULL`), so a chunk a re-ingest replaced or another run embedded meanwhile is
 * never overwritten (`superseded`), and a stopped run keeps what it wrote. A
 * chunk that fails stays keyword-only for the next run. When the provider fails
 * several times in a row the run stops and the untried chunks come back as
 * `skipped`. Then the "embedding stopped early" note is cleared on every ready
 * document none of whose chunks is keyword-only any more — whichever run (or
 * other path) embedded them, so an interrupted run's notes are cleared by the
 * next one. `countChunksMissingEmbeddings` (the --dry-run path) writes nothing.
 */
export async function backfillChunkEmbeddings(
  { since, limit = 200 }: { since?: Date; limit?: number } = {}
): Promise<ChunkBackfillResult> {
  const validSince = since === undefined || (since instanceof Date && !Number.isNaN(since.getTime()))
  if (!Number.isInteger(limit) || limit < 1 || limit > CHUNK_BACKFILL_MAX_LIMIT || !validSince) {
    throw new Error('Invalid backfill options')
  }

  const rows = await db.select({ id: documentChunks.id, documentId: documentChunks.documentId, content: documentChunks.content })
    .from(documentChunks)
    .innerJoin(documents, eq(documents.id, documentChunks.documentId))
    .where(missingFilter(since))
    .orderBy(asc(documentChunks.id))
    .limit(limit)

  let embedded = 0
  let failed = 0
  let skipped = 0
  let superseded = 0
  if (rows.length > 0) {
    const result = await embedContents(rows.map(r => r.content))
    skipped = result.skipped
    failed = result.failed - result.skipped
    for (let i = 0; i < rows.length; i++) {
      const embedding = result.embeddings[i]
      if (!embedding) continue
      const row = rows[i]
      try {
        const written = await db.update(documentChunks)
          .set({ embedding })
          .where(and(eq(documentChunks.id, row.id), isNull(documentChunks.embedding)))
          .returning({ id: documentChunks.id })
        if (written.length > 0) embedded++
        else superseded++
      } catch (err) {
        console.warn(`[chunk-backfill] could not store the embedding for chunk ${row.id}:`, err instanceof Error ? err.message : err)
        failed++
      }
    }
  }

  // Every ready document whose note no longer holds, not only those this run
  // touched: a run killed before this point, or chunks embedded some other way,
  // would otherwise leave a note nothing selects again. Exact without a scope:
  // ready, the note's prefix, and no keyword-only chunk left.
  const cleared = await db.update(documents)
    .set({ errorMessage: null, updatedAt: new Date() })
    .where(and(
      eq(documents.status, 'ready'),
      like(documents.errorMessage, `${EMBEDDING_STOPPED_NOTE_PREFIX}%`),
      sql`not exists (select 1 from ${documentChunks} where ${documentChunks.documentId} = ${documents.id} and ${documentChunks.embedding} is null)`,
    ))
    .returning({ id: documents.id })
  const notesCleared = cleared.length

  return { embedded, failed, skipped, superseded, remaining: (await countChunksMissingEmbeddings(since)).chunks, notesCleared }
}
