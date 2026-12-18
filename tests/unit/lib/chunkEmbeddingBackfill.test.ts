import { describe, it, expect, beforeEach, vi } from 'vitest'
import { asc, eq } from 'drizzle-orm'
import { createTestDb, testDb } from '../../helpers/test-db'
import { documentChunks, documents, projects } from '@/db/schema'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

// The backfill embeds through the shared pool (embedContents → generateEmbedding).
// No provider is ever called: this mock stands in for Gemini.
const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/embeddings', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))

import { backfillChunkEmbeddings, countChunksMissingEmbeddings } from '@/lib/chunkEmbeddingBackfill'
import { embeddingStoppedNote } from '@/lib/documents/embeddingNote'

const vec = (v = 0.1) => new Array(768).fill(v)

let projectId: number

async function doc(over: Partial<typeof documents.$inferInsert> = {}) {
  const [d] = await testDb.insert(documents).values({
    projectId, filename: 'f.pdf', mimeType: 'application/pdf', fileSize: 1, charCount: 10, status: 'ready', ...over,
  }).returning()
  return d
}

/** Chunks for a document: `true` = embedded, `false` = keyword-only (NULL embedding). */
async function chunks(documentId: number, embedded: boolean[]) {
  return testDb.insert(documentChunks).values(embedded.map((e, i) => ({
    documentId, projectId, chunkIndex: i, content: `doc ${documentId} chunk ${i}`, embedding: e ? vec() : null,
  }))).returning()
}

const nullChunkIds = async () => (await testDb.select({ id: documentChunks.id, embedding: documentChunks.embedding })
  .from(documentChunks).orderBy(asc(documentChunks.id))).filter(c => c.embedding === null).map(c => c.id)

// C2 review: a new upload whose embed pool tripped the breaker stays 'ready' with
// most chunks keyword-only, and nothing re-embedded them.
describe('backfillChunkEmbeddings', () => {
  beforeEach(async () => {
    await createTestDb()
    mockGenerateEmbedding.mockReset()
    mockGenerateEmbedding.mockResolvedValue(vec(0.3))
    ;[{ id: projectId }] = await testDb.insert(projects).values({ name: 'P' }).returning()
  })

  it('embeds only the NULL chunks of ready documents, and a second run embeds nothing', async () => {
    const d = await doc()
    const rows = await chunks(d.id, [true, false, false])

    expect(await backfillChunkEmbeddings({})).toEqual({ embedded: 2, failed: 0, skipped: 0, superseded: 0, remaining: 0, notesCleared: 0 })
    expect(mockGenerateEmbedding.mock.calls.map(c => c[0])).toEqual([rows[1].content, rows[2].content])
    // As a document chunk, like the ingest.
    expect(mockGenerateEmbedding.mock.calls.every(c => c[1] === 'document')).toBe(true)
    expect(await nullChunkIds()).toEqual([])
    // The chunk that was already embedded keeps its vector.
    const [first] = await testDb.select({ embedding: documentChunks.embedding }).from(documentChunks).where(eq(documentChunks.id, rows[0].id))
    expect(first.embedding?.[0]).toBeCloseTo(0.1)

    mockGenerateEmbedding.mockClear()
    expect(await backfillChunkEmbeddings({})).toEqual({ embedded: 0, failed: 0, skipped: 0, superseded: 0, remaining: 0, notesCleared: 0 })
    expect(mockGenerateEmbedding).not.toHaveBeenCalled()
  })

  it('leaves the chunks of a document that is not ready alone', async () => {
    const processing = await doc({ status: 'processing' })
    const failed = await doc({ status: 'error', errorMessage: 'Embedding failed for every chunk.' })
    await chunks(processing.id, [false])
    await chunks(failed.id, [false])

    expect(await backfillChunkEmbeddings({})).toMatchObject({ embedded: 0, remaining: 0 })
    expect(mockGenerateEmbedding).not.toHaveBeenCalled()
  })

  it('works oldest first within the limit and reports what remains', async () => {
    const d = await doc()
    const rows = await chunks(d.id, [false, false, false, false, false])

    expect(await backfillChunkEmbeddings({ limit: 2 })).toMatchObject({ embedded: 2, remaining: 3 })
    expect(mockGenerateEmbedding.mock.calls.map(c => c[0])).toEqual([rows[0].content, rows[1].content])
  })

  it('never overwrites a chunk that was replaced or embedded while the run was embedding', async () => {
    const d = await doc()
    const [a, b] = await chunks(d.id, [false, false])
    mockGenerateEmbedding.mockImplementation(async (text: string) => {
      // Meanwhile: a re-ingest replaced chunk a, and another run embedded chunk b.
      if (text === a.content) await testDb.delete(documentChunks).where(eq(documentChunks.id, a.id))
      if (text === b.content) await testDb.update(documentChunks).set({ embedding: vec(0.9) }).where(eq(documentChunks.id, b.id))
      return vec(0.3)
    })

    expect(await backfillChunkEmbeddings({})).toMatchObject({ embedded: 0, superseded: 2, remaining: 0 })
    const [kept] = await testDb.select({ embedding: documentChunks.embedding }).from(documentChunks).where(eq(documentChunks.id, b.id))
    expect(kept.embedding?.[0]).toBeCloseTo(0.9)
  })

  it('stops once the breaker trips, writes nothing, and reports the untried chunks as skipped', async () => {
    const d = await doc()
    await chunks(d.id, Array.from({ length: 10 }, () => false))
    mockGenerateEmbedding.mockRejectedValue(new Error('503 unavailable'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const res = await backfillChunkEmbeddings({})
      expect(res.embedded).toBe(0)
      expect(res.remaining).toBe(10)
      expect(res.failed + res.skipped).toBe(10)
      expect(res.skipped).toBeGreaterThanOrEqual(1)
    } finally {
      warn.mockRestore()
    }
    expect(await nullChunkIds()).toHaveLength(10)
  })

  it('clears the "embedding stopped early" note once a document has no keyword-only chunk left', async () => {
    const done = await doc({ errorMessage: embeddingStoppedNote(2, 3), extractionPartial: true })
    const half = await doc({ errorMessage: embeddingStoppedNote(2, 3), extractionPartial: true })
    const other = await doc({ errorMessage: 'Some other note' })
    await chunks(done.id, [true, false, false])
    await chunks(half.id, [true, false, false])
    await chunks(other.id, [false])
    // The limit stops after done's two chunks and the first of half's.

    const res = await backfillChunkEmbeddings({ limit: 3 })

    expect(res).toMatchObject({ embedded: 3, notesCleared: 1, remaining: 2 })
    const byId = new Map((await testDb.select().from(documents)).map(r => [r.id, r]))
    expect(byId.get(done.id)).toMatchObject({ status: 'ready', errorMessage: null })
    expect(byId.get(half.id)?.errorMessage).toBe(embeddingStoppedNote(2, 3))
    expect(byId.get(other.id)?.errorMessage).toBe('Some other note')
  })

  // Review fix round 1: a run interrupted between its chunk writes and the clear,
  // or chunks embedded some other way, left the note with nothing left to select.
  it('clears the note of a document it did not touch this run once none of its chunks is keyword-only', async () => {
    const d = await doc({ errorMessage: embeddingStoppedNote(2, 3), extractionPartial: true })
    await chunks(d.id, [true, true, true])

    expect(await backfillChunkEmbeddings({})).toEqual({ embedded: 0, failed: 0, skipped: 0, superseded: 0, remaining: 0, notesCleared: 1 })
    const [after] = await testDb.select().from(documents).where(eq(documents.id, d.id))
    expect(after.errorMessage).toBeNull()
    expect(mockGenerateEmbedding).not.toHaveBeenCalled()
  })

  it('only considers chunks created at or after `since`', async () => {
    const d = await doc()
    const [old, recent] = await chunks(d.id, [false, false])
    await testDb.update(documentChunks).set({ createdAt: new Date('2026-10-01T00:00:00Z') }).where(eq(documentChunks.id, old.id))

    expect(await backfillChunkEmbeddings({ since: new Date('2026-10-16T00:00:00Z') })).toMatchObject({ embedded: 1, remaining: 0 })
    expect(mockGenerateEmbedding.mock.calls.map(c => c[0])).toEqual([recent.content])
  })

  it('rejects out-of-range options before touching anything', async () => {
    await expect(backfillChunkEmbeddings({ limit: 0 })).rejects.toThrow('Invalid backfill options')
    await expect(backfillChunkEmbeddings({ limit: 1001 })).rejects.toThrow('Invalid backfill options')
    await expect(backfillChunkEmbeddings({ since: new Date('nope') })).rejects.toThrow('Invalid backfill options')
  })
})

describe('countChunksMissingEmbeddings', () => {
  beforeEach(async () => {
    await createTestDb()
    mockGenerateEmbedding.mockReset()
    ;[{ id: projectId }] = await testDb.insert(projects).values({ name: 'P' }).returning()
  })

  it('counts keyword-only chunks of ready documents, and their documents, without calling the provider (the --dry-run path)', async () => {
    const a = await doc()
    const b = await doc()
    const c = await doc({ status: 'processing' })
    await chunks(a.id, [true, false, false])
    await chunks(b.id, [false])
    await chunks(c.id, [false])

    expect(await countChunksMissingEmbeddings()).toEqual({ chunks: 3, documents: 2 })
    expect(await countChunksMissingEmbeddings(new Date(Date.now() + 60_000))).toEqual({ chunks: 0, documents: 0 })
    expect(mockGenerateEmbedding).not.toHaveBeenCalled()
  })

  it('writes nothing, not even a note clear (the --dry-run path)', async () => {
    const d = await doc({ errorMessage: embeddingStoppedNote(1, 1) })
    await chunks(d.id, [true])

    await countChunksMissingEmbeddings()

    const [after] = await testDb.select().from(documents).where(eq(documents.id, d.id))
    expect(after.errorMessage).toBe(embeddingStoppedNote(1, 1))
  })
})
