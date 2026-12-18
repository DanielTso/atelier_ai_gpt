import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'
import { documentChunks } from '@/db/schema'

vi.mock('@/db', () => ({ get db() { return testDb } }))

describe('document re-versioning actions', () => {
  beforeEach(async () => { await createTestDb() })

  it('snapshots the old revision, clears old chunks, and bumps the revision in place', async () => {
    const a = await import('@/app/actions')
    const ingestDb = await import('@/lib/documentIngestDb')
    const { getDocumentById, getDocumentRevisions } = await import('@/lib/documentRows')
    const [p] = await a.createProject('Drover')

    // Rev 1: a "ready" document with chunks.
    const [doc] = await ingestDb.createUploadingDocument({ projectId: p.id, filename: 'grading-revA.pdf', mimeType: 'application/pdf', fileSize: 1000 })
    await ingestDb.updateDocumentStoragePath(doc.id, 'documents/x/1/grading-revA.pdf')
    await testDb.insert(documentChunks).values([
      { documentId: doc.id, projectId: p.id, chunkIndex: 0, content: 'rev A chunk 0' },
      { documentId: doc.id, projectId: p.id, chunkIndex: 1, content: 'rev A chunk 1' },
    ])
    await ingestDb.updateDocumentStatus(doc.id, 'ready', { chunkCount: 2, charCount: 50, extractionMethod: 'text' })

    const before = await getDocumentById(doc.id)
    expect(before!.revision).toBe(1)

    // Replace → Rev 2. Live flow: one transactional commit snapshots the old
    // revision, swaps chunks + metadata + revision in place (C4 review: the
    // snapshot is no longer a separate call before the commit).
    await ingestDb.commitDocumentReplacement(doc.id, p.id,
      [{ chunkIndex: 0, content: 'rev B chunk 0', embedding: null }],
      {
        filename: 'grading-revB.pdf', mimeType: 'application/pdf', fileSize: 1200,
        storagePath: 'documents/x/1/rev2/grading-revB.pdf', thumbnailPath: null,
        charCount: 30, chunkCount: 1, extractionMethod: 'text', revision: 2, status: 'ready',
      })

    const after = await getDocumentById(doc.id)
    expect(after!.id).toBe(doc.id)            // same document identity
    expect(after!.revision).toBe(2)
    expect(after!.filename).toBe('grading-revB.pdf')
    expect(after!.status).toBe('ready')
    expect(after!.updatedAt).not.toBeNull()

    // Old chunks gone, new chunk present.
    const chunks = await a.getDocumentChunks(doc.id)
    expect(chunks).toHaveLength(1)
    expect(chunks[0].content).toBe('rev B chunk 0')

    // The superseded revision is retained as history.
    const revisions = await getDocumentRevisions(doc.id)
    expect(revisions).toHaveLength(1)
    expect(revisions[0].revision).toBe(1)
    expect(revisions[0].filename).toBe('grading-revA.pdf')
    expect(revisions[0].storagePath).toBe('documents/x/1/grading-revA.pdf')
  })
})
