import { describe, it, expect, vi, beforeEach } from 'vitest'
import { asc, eq } from 'drizzle-orm'
import { createTestDb, testDb } from '../../helpers/test-db'
import { documents, documentChunks, documentRevisions, projects } from '@/db/schema'

// The replace / ingest commit and its failure paths against the real DB functions on
// PGlite (the C4 review): what status, revision rows and chunks a document is left
// with after a successful replace, a commit that rolls back, a commit that lands
// and then throws, and a process killed mid-way and reaped. Storage, extraction
// and the embedding provider are mocked; the database is not.

vi.mock('@/db', () => ({ get db() { return testDb } }))

const h = vi.hoisted(() => ({
  // Wrap a real commit function: (real, ...args) => result. Unset = the real one.
  replacement: null as null | ((real: (...a: unknown[]) => Promise<unknown>, ...args: unknown[]) => Promise<unknown>),
  ingest: null as null | ((real: (...a: unknown[]) => Promise<unknown>, ...args: unknown[]) => Promise<unknown>),
  dims: 768,
}))

vi.mock('@/lib/documentIngestDb', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/documentIngestDb')>()
  return {
    ...real,
    commitDocumentReplacement: (...args: unknown[]) => h.replacement
      ? h.replacement(real.commitDocumentReplacement as (...a: unknown[]) => Promise<unknown>, ...args)
      : (real.commitDocumentReplacement as (...a: unknown[]) => Promise<unknown>)(...args),
    commitDocumentIngest: (...args: unknown[]) => h.ingest
      ? h.ingest(real.commitDocumentIngest as (...a: unknown[]) => Promise<unknown>, ...args)
      : (real.commitDocumentIngest as (...a: unknown[]) => Promise<unknown>)(...args),
  }
})
vi.mock('@/lib/embeddings', () => ({ ensureEmbeddingModel: async () => ({ available: true }) }))
vi.mock('@/lib/embedChunks', () => ({
  embedContents: async (contents: string[]) => ({
    embeddings: contents.map(() => new Array(h.dims).fill(0.1)), embedded: contents.length, failed: 0, skipped: 0, aborted: false,
  }),
}))
vi.mock('@/lib/storage', () => ({
  downloadToBuffer: async () => Buffer.from('%PDF-1.7\nbytes'),
  uploadBuffer: async () => {},
  removeObjects: async () => {},
  sanitizeStorageName: (s: string) => s,
  isStorageConfigured: () => true,
  createSignedDownloadUrl: async (p: string) => `signed:${p}`,
  DOCUMENT_URL_TTL_SECONDS: 3600,
}))
vi.mock('@/lib/tavily', () => ({
  isTavilyConfigured: async () => true,
  extractUrl: async () => ({ title: 'Spec page', markdown: 'Web page text. '.repeat(20) }),
}))
vi.mock('@/lib/thumbnails', () => ({ generatePdfThumbnail: async () => undefined, generateImageThumbnail: async () => undefined }))
vi.mock('@/lib/visionExtraction', () => ({ extractViaVision: vi.fn(), extractViaVisionImage: vi.fn(), extractPagesViaVision: vi.fn() }))
vi.mock('@/lib/fileExtraction', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/fileExtraction')>()),
  extractTextFromBuffer: async () => ({ text: 'New revision text. '.repeat(20), pageCount: null, pagesExtracted: null, partial: false }),
}))

import { POST } from '@/app/api/documents/process/route'
import { POST as webIngest } from '@/app/api/documents/web-ingest/route'
import { reapStaleProcessing } from '@/lib/documentIngestDb'

const vec = () => new Array(768).fill(0.2)

/** A healthy, ready document at revision 1 with two embedded chunks. */
async function healthyDoc(over: Partial<typeof documents.$inferInsert> = {}) {
  const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
  const [d] = await testDb.insert(documents).values({
    projectId: p.id, filename: 'a.pdf', mimeType: 'application/pdf', fileSize: 10, charCount: 40, chunkCount: 2,
    status: 'ready', storagePath: `documents/${p.id}/1/a.pdf`, extractionMethod: 'text', ...over,
  }).returning()
  await testDb.insert(documentChunks).values([0, 1].map(i => ({ documentId: d.id, projectId: p.id, chunkIndex: i, content: `old ${i}`, embedding: vec() })))
  return d
}

const replace = (documentId: number) => POST(new Request('http://localhost/api/documents/process', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ documentId, filename: 'b.pdf', mimeType: 'application/pdf', fileSize: 20 }),
}) as never)
const process = (documentId: number) => POST(new Request('http://localhost/api/documents/process', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ documentId }),
}) as never)

async function state(documentId: number) {
  const [doc] = await testDb.select().from(documents).where(eq(documents.id, documentId))
  const revisions = await testDb.select().from(documentRevisions).where(eq(documentRevisions.documentId, documentId)).orderBy(asc(documentRevisions.revision))
  const chunks = await testDb.select({ content: documentChunks.content }).from(documentChunks).where(eq(documentChunks.documentId, documentId)).orderBy(asc(documentChunks.chunkIndex))
  return { doc, revisions, chunks: chunks.map(c => c.content) }
}

describe('document replace and ingest commits', () => {
  beforeEach(async () => {
    await createTestDb()
    h.replacement = null
    h.ingest = null
    h.dims = 768
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('(a) a successful replace: ready at revision 2, one revision row for revision 1, the new chunks', async () => {
    const d = await healthyDoc()
    expect((await replace(d.id)).status).toBe(200)

    const s = await state(d.id)
    expect(s.doc).toMatchObject({ status: 'ready', revision: 2, filename: 'b.pdf' })
    expect(s.revisions.map(r => [r.revision, r.filename, r.storagePath])).toEqual([[1, 'a.pdf', `documents/${d.projectId}/1/a.pdf`]])
    expect(s.chunks.every(c => c.startsWith('New revision text.'))).toBe(true)
  })

  // C4 review: the revision snapshot was written before, and outside, the commit
  // transaction, so a retry after a rolled-back commit wrote revision 1 twice.
  it('(b) a commit that rolls back writes no revision row, and its retry writes exactly one', async () => {
    const d = await healthyDoc()
    h.dims = 767 // the chunk insert fails inside the transaction: the commit rolls back
    expect((await replace(d.id)).status).toBe(500)

    let s = await state(d.id)
    expect(s.doc).toMatchObject({ status: 'ready', revision: 1, filename: 'a.pdf' })
    expect(s.revisions).toEqual([])
    expect(s.chunks).toEqual(['old 0', 'old 1'])

    h.dims = 768
    expect((await replace(d.id)).status).toBe(200)
    s = await state(d.id)
    expect(s.doc).toMatchObject({ status: 'ready', revision: 2 })
    expect(s.revisions.map(r => r.revision)).toEqual([1])
  })

  // C4 review: an uncertain commit outcome must not overwrite a landed 'ready'.
  it('(c) a replace commit that lands and then throws keeps the landed revision', async () => {
    const d = await healthyDoc()
    h.replacement = async (real, ...args) => { await real(...args); throw new Error('connection reset after COMMIT') }
    expect((await replace(d.id)).status).toBe(500)

    const s = await state(d.id)
    expect(s.doc).toMatchObject({ status: 'ready', revision: 2, filename: 'b.pdf', errorMessage: null })
    expect(s.revisions.map(r => r.revision)).toEqual([1])
    expect(s.chunks.every(c => c.startsWith('New revision text.'))).toBe(true)
  })

  it('(c) a replace of an error document whose commit lands and then throws is not downgraded to error', async () => {
    const d = await healthyDoc({ status: 'error', errorMessage: 'Failed to download uploaded file.' })
    h.replacement = async (real, ...args) => { await real(...args); throw new Error('connection reset after COMMIT') }
    expect((await replace(d.id)).status).toBe(500)

    expect((await state(d.id)).doc).toMatchObject({ status: 'ready', revision: 2, errorMessage: null })
  })

  it('(c) a first upload whose ingest commit lands and then throws stays ready', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    const [d] = await testDb.insert(documents).values({
      projectId: p.id, filename: 'new.pdf', mimeType: 'application/pdf', fileSize: 10, charCount: 0,
      status: 'uploading', storagePath: `documents/${p.id}/9/new.pdf`,
    }).returning()
    h.ingest = async (real, ...args) => { await real(...args); throw new Error('connection reset after COMMIT') }
    expect((await process(d.id)).status).toBe(500)

    const s = await state(d.id)
    expect(s.doc).toMatchObject({ status: 'ready', errorMessage: null })
    expect(s.chunks.length).toBeGreaterThan(0)
  })

  it('(c) a web page whose ingest commit lands and then throws stays ready', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    h.ingest = async (real, ...args) => { await real(...args); throw new Error('connection reset after COMMIT') }
    const res = await webIngest(new Request('http://localhost/api/documents/web-ingest', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.test/spec', projectId: p.id }),
    }) as never)
    expect(res.status).toBe(500)

    const [doc] = await testDb.select().from(documents).where(eq(documents.projectId, p.id))
    expect(doc).toMatchObject({ status: 'ready', errorMessage: null })
  })

  it('a web page whose ingest fails before its commit is error', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    h.ingest = async () => { throw new Error('db down') }
    await webIngest(new Request('http://localhost/api/documents/web-ingest', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.test/spec', projectId: p.id }),
    }) as never)

    const [doc] = await testDb.select().from(documents).where(eq(documents.projectId, p.id))
    expect(doc).toMatchObject({ status: 'error', errorMessage: 'Failed to ingest URL.' })
  })

  it('a failure before the commit still settles the document (first upload: error)', async () => {
    const [p] = await testDb.insert(projects).values({ name: 'P' }).returning()
    const [d] = await testDb.insert(documents).values({
      projectId: p.id, filename: 'new.pdf', mimeType: 'application/pdf', fileSize: 10, charCount: 0,
      status: 'uploading', storagePath: `documents/${p.id}/9/new.pdf`,
    }).returning()
    h.ingest = async () => { throw new Error('db down') }
    expect((await process(d.id)).status).toBe(500)
    expect((await state(d.id)).doc).toMatchObject({ status: 'error', errorMessage: 'Failed to process document.' })
  })

  // C4 review: the stale-processing reaper restores the prior status instead of
  // flipping a healthy document whose replace was killed to 'error'.
  it('(d) a replace killed mid-way and later reaped is ready again, at revision 1, with its old chunks', async () => {
    const d = await healthyDoc()
    // The function claimed the document and was killed before its commit.
    await testDb.update(documents).set({ status: 'processing', updatedAt: new Date(Date.now() - 30 * 60 * 1000) }).where(eq(documents.id, d.id))

    await reapStaleProcessing()

    const s = await state(d.id)
    expect(s.doc).toMatchObject({ status: 'ready', revision: 1, filename: 'a.pdf', errorMessage: null })
    expect(s.revisions).toEqual([])
    expect(s.chunks).toEqual(['old 0', 'old 1'])
  })
})
