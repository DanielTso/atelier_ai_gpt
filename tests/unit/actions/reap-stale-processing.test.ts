import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'
import { projects, documents, documentChunks } from '@/db/schema'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

import { getDocumentById } from '@/lib/documentRows'
import { reapStaleProcessing } from '@/lib/documentIngestDb'

const OLD = new Date(Date.now() - 30 * 60 * 1000)  // 30 min ago (stale)
const FRESH = new Date(Date.now() - 2 * 60 * 1000)  // 2 min ago (still running)

async function insertDoc(projectId: number, over: Partial<typeof documents.$inferInsert>) {
  const [d] = await testDb.insert(documents).values({
    projectId, filename: 'f.pdf', mimeType: 'application/pdf', fileSize: 1, charCount: 0,
    ...over,
  }).returning()
  return d
}

describe('reapStaleProcessing', () => {
  beforeEach(async () => { await createTestDb() })

  it('flips a stale processing row to error and leaves fresh/ready rows untouched', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    const stale = await insertDoc(p.id, { status: 'processing', updatedAt: OLD })
    const fresh = await insertDoc(p.id, { status: 'processing', updatedAt: FRESH })
    const ready = await insertDoc(p.id, { status: 'ready', updatedAt: OLD })

    await reapStaleProcessing()

    const staleAfter = await getDocumentById(stale.id)
    expect(staleAfter?.status).toBe('error')
    expect(staleAfter?.errorMessage).toBe('Processing timed out')
    expect((await getDocumentById(fresh.id))?.status).toBe('processing')
    expect((await getDocumentById(ready.id))?.status).toBe('ready')
  })

  // C4 review: a killed replace of a healthy document goes back to 'ready' (its old
  // revision is intact); only a document with nothing searchable becomes 'error'.
  it('restores ready when the document still has an embedded chunk set, error when its chunks are keyword-only', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    const healthy = await insertDoc(p.id, { status: 'processing', updatedAt: OLD, chunkCount: 1 })
    const keywordOnly = await insertDoc(p.id, { status: 'processing', updatedAt: OLD, chunkCount: 1 })
    await testDb.insert(documentChunks).values([
      { documentId: healthy.id, projectId: p.id, chunkIndex: 0, content: 'a', embedding: new Array(768).fill(0.1) },
      { documentId: keywordOnly.id, projectId: p.id, chunkIndex: 0, content: 'b', embedding: null },
    ])

    await reapStaleProcessing()

    expect(await getDocumentById(healthy.id)).toMatchObject({ status: 'ready', errorMessage: null })
    expect(await getDocumentById(keywordOnly.id)).toMatchObject({ status: 'error', errorMessage: 'Processing timed out' })
  })

  it('reaps a legacy row with null updated_at via the created_at fallback', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    const legacy = await insertDoc(p.id, { status: 'processing', updatedAt: null, createdAt: OLD })

    await reapStaleProcessing()

    expect((await getDocumentById(legacy.id))?.status).toBe('error')
  })

  it('flips a stale uploading row (dead browser PUT) to error with its own message', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    const dead = await insertDoc(p.id, { status: 'uploading', updatedAt: new Date(Date.now() - 90 * 60 * 1000) })

    await reapStaleProcessing()

    const after = await getDocumentById(dead.id)
    expect(after?.status).toBe('error')
    expect(after?.errorMessage).toBe('Upload never completed')
  })

  it('leaves a still-plausible uploading row alone (uploading threshold is longer than processing)', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    // 30 min: already stale for 'processing', but a 184MB file on a slow uplink can
    // legitimately still be PUTting — must NOT be reaped.
    const slow = await insertDoc(p.id, { status: 'uploading', updatedAt: OLD })

    await reapStaleProcessing()

    expect((await getDocumentById(slow.id))?.status).toBe('uploading')
  })

  it('respects the projectId filter', async () => {
    const [a] = await testDb.insert(projects).values({ name: 'A' }).returning()
    const [b] = await testDb.insert(projects).values({ name: 'B' }).returning()
    const inA = await insertDoc(a.id, { status: 'processing', updatedAt: OLD })
    const inB = await insertDoc(b.id, { status: 'processing', updatedAt: OLD })

    await reapStaleProcessing(a.id)

    expect((await getDocumentById(inA.id))?.status).toBe('error')
    expect((await getDocumentById(inB.id))?.status).toBe('processing')
  })
})
