import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = {
  getDocumentById: vi.fn(), updateDocumentStatus: vi.fn(), claimDocumentForProcessing: vi.fn(), commitDocumentIngest: vi.fn(),
  commitDocumentReplacement: vi.fn(),
  ensureEmbeddingModel: vi.fn(), generateEmbedding: vi.fn(), chunkText: vi.fn(),
  embedContents: vi.fn(),
  downloadToBuffer: vi.fn(), uploadBuffer: vi.fn(), removeObjects: vi.fn(),
  generatePdfThumbnail: vi.fn(), generateImageThumbnail: vi.fn(),
  extractTextFromBuffer: vi.fn(), extractViaVision: vi.fn(), extractViaVisionImage: vi.fn(),
  extractPagesViaVision: vi.fn(),
}

async function importRoute() {
  vi.resetModules()
  vi.doMock('@/lib/documentRows', () => ({ getDocumentById: m.getDocumentById }))
  vi.doMock('@/lib/documentIngestDb', () => ({
    updateDocumentStatus: m.updateDocumentStatus,
    claimDocumentForProcessing: m.claimDocumentForProcessing, commitDocumentIngest: m.commitDocumentIngest,
    commitDocumentReplacement: m.commitDocumentReplacement,
  }))
  vi.doMock('@/lib/embeddings', () => ({ ensureEmbeddingModel: m.ensureEmbeddingModel, generateEmbedding: m.generateEmbedding }))
  vi.doMock('@/lib/embedChunks', () => ({ embedContents: m.embedContents }))
  vi.doMock('@/lib/chunking', () => ({ chunkText: m.chunkText }))
  vi.doMock('@/lib/storage', () => ({ downloadToBuffer: m.downloadToBuffer, uploadBuffer: m.uploadBuffer, removeObjects: m.removeObjects, sanitizeStorageName: (s: string) => s.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+$/, '_') }))
  vi.doMock('@/lib/thumbnails', () => ({ generatePdfThumbnail: m.generatePdfThumbnail, generateImageThumbnail: m.generateImageThumbnail }))
  vi.doMock('@/lib/visionExtraction', () => ({ extractViaVision: m.extractViaVision, extractViaVisionImage: m.extractViaVisionImage, extractPagesViaVision: m.extractPagesViaVision }))
  vi.doMock('@/lib/fileExtraction', async (orig) => ({ ...(await (orig as () => Promise<Record<string, unknown>>)()), extractTextFromBuffer: m.extractTextFromBuffer }))
  const { POST } = await import('@/app/api/documents/process/route')
  return POST
}

function req(documentId: number) {
  return new Request('http://localhost/api/documents/process', {
    method: 'POST', body: JSON.stringify({ documentId }), headers: { 'content-type': 'application/json' },
  })
}

describe('POST /api/documents/process', () => {
  const extRes = (text: string, extra: Partial<{ pageCount: number | null; pagesExtracted: number | null; partial: boolean; pageTexts: string[]; failedPages: number[] }> = {}) =>
    ({ text, pageCount: null, pagesExtracted: null, partial: false, ...extra })

  beforeEach(() => {
    Object.values(m).forEach(f => f.mockReset())
    m.ensureEmbeddingModel.mockResolvedValue({ available: true })
    // Most documents here are declared application/pdf; /process checks the bytes
    // against the declared type, so the default download is a PDF.
    m.downloadToBuffer.mockResolvedValue(Buffer.from('%PDF-1.7\nbytes'))
    m.chunkText.mockReturnValue([{ index: 0, content: 'chunk' }])
    m.claimDocumentForProcessing.mockResolvedValue(true)
    m.commitDocumentIngest.mockResolvedValue(undefined)
    m.removeObjects.mockResolvedValue(undefined)
    m.embedContents.mockImplementation(async (contents: string[]) => ({ embeddings: contents.map(() => new Array(768).fill(0.1)), embedded: contents.length, failed: 0 }))
    m.generateEmbedding.mockResolvedValue(new Array(768).fill(0.1))
    m.updateDocumentStatus.mockResolvedValue(undefined)
    m.uploadBuffer.mockResolvedValue(undefined)
    m.generatePdfThumbnail.mockResolvedValue(Buffer.from('thumb'))
    m.generateImageThumbnail.mockResolvedValue(Buffer.from('thumb'))
    m.extractViaVision.mockResolvedValue(extRes(''))
    m.extractViaVisionImage.mockResolvedValue(extRes(''))
    m.extractPagesViaVision.mockResolvedValue({ segments: [], failed: 0, failedPages: [], truncated: false, skippedPages: [] })
  })

  it('404 when the document or its storagePath is missing', async () => {
    m.getDocumentById.mockResolvedValue(null)
    const POST = await importRoute()
    expect((await POST(req(1) as never)).status).toBe(404)
  })

  it('text PDF: downloads, extracts text, uploads thumbnail, embeds, status ready', async () => {
    m.getDocumentById.mockResolvedValue({ id: 7, projectId: 1, filename: 'doc.pdf', mimeType: 'application/pdf', storagePath: 'documents/1/7/doc.pdf' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    const POST = await importRoute()
    const res = await POST(req(7) as never)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.status).toBe('ready')
    expect(m.downloadToBuffer).toHaveBeenCalledWith('documents/1/7/doc.pdf')
    expect(m.extractViaVision).not.toHaveBeenCalled()
    expect(m.uploadBuffer).toHaveBeenCalled()
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(7, 'ready', expect.objectContaining({ chunkCount: 1, thumbnailPath: expect.stringContaining('thumb.webp') }), expect.any(Array))
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(7, 'ready', expect.objectContaining({ extractionMethod: 'text' }), expect.any(Array))
  })

  it('thin-text PDF falls back to vision', async () => {
    m.getDocumentById.mockResolvedValue({ id: 8, projectId: 1, filename: 'scan.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes(''))
    m.extractViaVision.mockResolvedValue(extRes('V'.repeat(300)))
    const POST = await importRoute()
    const res = await POST(req(8) as never)
    expect(res.status).toBe(200)
    expect(m.extractViaVision).toHaveBeenCalled()
    expect(m.chunkText).toHaveBeenCalledWith('V'.repeat(300))
  })

  it('sparse-per-page PDF (plan set) falls back to vision via the density gate', async () => {
    // 120 pages, 5000 chars total ≈ 42 chars/page — passes the absolute floor (>=100)
    // but fails the 200 chars/page density gate.
    m.getDocumentById.mockResolvedValue({ id: 9, projectId: 1, filename: 'plans.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('T'.repeat(5000), { pageCount: 120 }))
    m.extractViaVision.mockResolvedValue(extRes('V'.repeat(6000), { pageCount: 120, pagesExtracted: 120 }))
    const POST = await importRoute()
    const res = await POST(req(9) as never)
    expect(res.status).toBe(200)
    expect(m.extractViaVision).toHaveBeenCalled()
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(9, 'ready', expect.objectContaining({ extractionMethod: 'vision' }), expect.any(Array))
  })

  it('vision fallback throwing keeps the usable text extraction (does not error the doc)', async () => {
    // pdf-lib is a stricter parser than pdfjs: a construction PDF pdfjs reads fine can
    // make the segmented vision fallback throw. That must NOT discard the usable text.
    m.getDocumentById.mockResolvedValue({ id: 15, projectId: 1, filename: 'plans.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('T'.repeat(5000), { pageCount: 120 }))
    m.extractViaVision.mockRejectedValue(new Error('pdf-lib choked'))
    const POST = await importRoute()
    const res = await POST(req(15) as never)
    expect(res.status).toBe(200)
    expect(m.extractViaVision).toHaveBeenCalled()
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(15, 'ready', expect.objectContaining({ extractionMethod: 'text' }), expect.any(Array))
  })

  it('dense text PDF (contract) does NOT trigger the vision fallback', async () => {
    // 10 pages, 20000 chars ≈ 2000 chars/page — clears both gates.
    m.getDocumentById.mockResolvedValue({ id: 9, projectId: 1, filename: 'contract.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('T'.repeat(20000), { pageCount: 10 }))
    const POST = await importRoute()
    const res = await POST(req(9) as never)
    expect(res.status).toBe(200)
    expect(m.extractViaVision).not.toHaveBeenCalled()
  })

  it('image upload uses extractViaVisionImage + image thumbnail', async () => {
    m.getDocumentById.mockResolvedValue({ id: 9, projectId: 1, filename: 'p.png', mimeType: 'image/png', storagePath: 'p' })
    m.downloadToBuffer.mockResolvedValue(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))
    m.extractViaVisionImage.mockResolvedValue(extRes('image text here'))
    const POST = await importRoute()
    const res = await POST(req(9) as never)
    expect(res.status).toBe(200)
    expect(m.extractViaVisionImage).toHaveBeenCalled()
    expect(m.generateImageThumbnail).toHaveBeenCalled()
    expect(m.extractTextFromBuffer).not.toHaveBeenCalled()
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(9, 'ready', expect.objectContaining({ extractionMethod: 'vision' }), expect.any(Array))
  })

  it('thumbnail failure is non-fatal (still ready, no thumbnailPath)', async () => {
    m.getDocumentById.mockResolvedValue({ id: 10, projectId: 1, filename: 'doc.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    m.generatePdfThumbnail.mockRejectedValue(new Error('render boom'))
    const POST = await importRoute()
    const res = await POST(req(10) as never)
    expect(res.status).toBe(200)
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(10, 'ready', expect.objectContaining({ thumbnailPath: undefined }), expect.any(Array))
  })

  it('empty extraction → error status + 400', async () => {
    m.getDocumentById.mockResolvedValue({ id: 12, projectId: 1, filename: 'doc.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes(''))
    m.extractViaVision.mockResolvedValue(extRes(''))
    const POST = await importRoute()
    const res = await POST(req(12) as never)
    expect(res.status).toBe(400)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(12, 'error', expect.objectContaining({ errorMessage: expect.any(String) }), { status: 'processing' })
  })

  it('thin-text PDF that falls back to vision records extractionMethod vision', async () => {
    m.getDocumentById.mockResolvedValue({ id: 14, projectId: 1, filename: 'scan.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes(''))
    m.extractViaVision.mockResolvedValue(extRes('V'.repeat(300)))
    const POST = await importRoute()
    await POST(req(14) as never)
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(14, 'ready', expect.objectContaining({ extractionMethod: 'vision' }), expect.any(Array))
  })

  it('replace path: embeds first, then atomically commits (no pre-delete of old chunks)', async () => {
    m.getDocumentById.mockResolvedValue({ id: 20, projectId: 1, revision: 1, filename: 'old.pdf', mimeType: 'application/pdf', fileSize: 5, storagePath: 'documents/1/20/old.pdf', thumbnailPath: null, charCount: 10, chunkCount: 1, extractionMethod: 'text' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    m.commitDocumentReplacement.mockResolvedValue(undefined)
    const POST = await importRoute()
    const res = await POST(new Request('http://localhost/api/documents/process', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId: 20, filename: 'new.pdf', mimeType: 'application/pdf', fileSize: 9 }),
    }) as never)
    const data = await res.json()
    expect(res.status).toBe(200)
    expect(data.status).toBe('ready')
    expect(data.revision).toBe(2)
    // The swap is the transactional commit, which also snapshots the old revision
    // (C4 review): the route writes no snapshot outside it.
    expect(m.commitDocumentReplacement).toHaveBeenCalledWith(20, 1, expect.any(Array), expect.objectContaining({
      revision: 2, status: 'ready', storagePath: 'documents/1/20/rev2/new.pdf',
    }))
    // the new-upload commit is NOT used on the replace path
    expect(m.commitDocumentIngest).not.toHaveBeenCalled()
  })

  it('replace path: all embeddings fail → abort with 502, previous revision stays active', async () => {
    m.getDocumentById.mockResolvedValue({ id: 21, projectId: 1, revision: 3, filename: 'old.pdf', mimeType: 'application/pdf', fileSize: 5, storagePath: 'p', thumbnailPath: null, charCount: 10, chunkCount: 1, extractionMethod: 'text' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    m.embedContents.mockResolvedValue({ embeddings: [null], embedded: 0, failed: 1 })
    const POST = await importRoute()
    const res = await POST(new Request('http://localhost/api/documents/process', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId: 21, filename: 'new.pdf', mimeType: 'application/pdf', fileSize: 9 }),
    }) as never)
    expect(res.status).toBe(502)
    // No destructive write happened: no swap (which is also what snapshots the old
    // revision) — the prior chunk index is untouched (a total embed failure must
    // not replace a good index).
    expect(m.commitDocumentReplacement).not.toHaveBeenCalled()
    // The processing flag is rolled back so the doc doesn't sit stuck until the reaper.
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(21, 'ready', undefined, { status: 'processing' })
  })

  // The embed pool's fail-fast (audit B11) skips the rest of a batch once the provider
  // looks down. A replace must not swap a fully embedded revision for a mostly
  // unembedded one, so a stopped pool aborts like a total failure.
  it('replace path: embed pool stopped early → abort with 502, previous revision stays active', async () => {
    m.getDocumentById.mockResolvedValue({ id: 23, projectId: 1, revision: 3, filename: 'old.pdf', mimeType: 'application/pdf', fileSize: 5, storagePath: 'p', thumbnailPath: null, charCount: 10, chunkCount: 1, extractionMethod: 'text' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    m.embedContents.mockResolvedValue({ embeddings: [new Array(768).fill(0.1)], embedded: 1, failed: 6, aborted: true })
    const POST = await importRoute()
    const res = await POST(new Request('http://localhost/api/documents/process', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId: 23, filename: 'new.pdf', mimeType: 'application/pdf', fileSize: 9 }),
    }) as never)
    expect(res.status).toBe(502)
    expect(m.commitDocumentReplacement).not.toHaveBeenCalled()
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(23, 'ready', undefined, { status: 'processing' })
  })

  it('replace path: rejects an unsupported declared file type before downloading', async () => {
    m.getDocumentById.mockResolvedValue({ id: 22, projectId: 1, revision: 1, filename: 'old.pdf', mimeType: 'application/pdf', fileSize: 5, storagePath: 'documents/1/22/old.pdf', thumbnailPath: null, charCount: 10, chunkCount: 1, extractionMethod: 'text' })
    const POST = await importRoute()
    const res = await POST(new Request('http://localhost/api/documents/process', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId: 22, filename: 'malware.exe', mimeType: 'application/octet-stream', fileSize: 9 }),
    }) as never)
    expect(res.status).toBe(400)
    expect(m.downloadToBuffer).not.toHaveBeenCalled()
  })

  it('replace path: rejects an oversize declared file before downloading', async () => {
    m.getDocumentById.mockResolvedValue({ id: 23, projectId: 1, revision: 1, filename: 'old.pdf', mimeType: 'application/pdf', fileSize: 5, storagePath: 'p', thumbnailPath: null, charCount: 10, chunkCount: 1, extractionMethod: 'text' })
    const POST = await importRoute()
    const res = await POST(new Request('http://localhost/api/documents/process', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId: 23, filename: 'big.pdf', mimeType: 'application/pdf', fileSize: 300 * 1024 * 1024 }),
    }) as never)
    expect(res.status).toBe(400)
    expect(m.downloadToBuffer).not.toHaveBeenCalled()
  })

  it('extractor throwing (corrupt file) → error status + 500, not stuck processing', async () => {
    m.getDocumentById.mockResolvedValue({ id: 13, projectId: 1, filename: 'corrupt.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockRejectedValue(new Error('pdfjs worker crashed'))
    const POST = await importRoute()
    const res = await POST(req(13) as never)
    expect(res.status).toBe(500)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(13, 'error', expect.objectContaining({ errorMessage: expect.any(String) }), { status: 'processing' })
  })

  it('uploads the full extracted text as extracted.txt (best-effort)', async () => {
    m.getDocumentById.mockResolvedValue({ id: 30, projectId: 1, filename: 'doc.pdf', mimeType: 'application/pdf', storagePath: 'documents/1/30/doc.pdf' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    const POST = await importRoute()
    await POST(req(30) as never)
    expect(m.uploadBuffer).toHaveBeenCalledWith(expect.stringContaining('extracted.txt'), expect.any(Buffer), 'text/plain')
  })

  it('threads vision page-cap partial into the status write', async () => {
    m.getDocumentById.mockResolvedValue({ id: 31, projectId: 1, filename: 'scan.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes(''))
    m.extractViaVision.mockResolvedValue(extRes('V'.repeat(300), { pageCount: 80, pagesExtracted: 60, partial: true }))
    const POST = await importRoute()
    await POST(req(31) as never)
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(31, 'ready', expect.objectContaining({
      pageCount: 80, pagesExtracted: 60, extractionPartial: true,
    }), expect.any(Array))
  })

  it('replace path threads fidelity fields into commitDocumentReplacement', async () => {
    m.getDocumentById.mockResolvedValue({ id: 32, projectId: 1, revision: 1, filename: 'old.pdf', mimeType: 'application/pdf', fileSize: 5, storagePath: 'documents/1/32/old.pdf', thumbnailPath: null, charCount: 10, chunkCount: 1, extractionMethod: 'text' })
    // Anchored text: '# Page 12' at offset 0, '# Page 13' at offset 15 — the real
    // buildPageMap runs over this in the route, so the chunk offsets below map to
    // real page ranges (chunk 0 within page 12; chunk 1 crosses into page 13).
    const anchored = `# Page 12\nAAAA\n# Page 13\nBBBB`
    m.extractTextFromBuffer.mockResolvedValue(extRes(anchored, { pageCount: 12, pagesExtracted: null, partial: false }))
    m.chunkText.mockReturnValue([
      { index: 0, content: anchored.slice(0, 14), start: 0, end: 14 },
      { index: 1, content: anchored.slice(10, 29), start: 10, end: 29 },
    ])
    m.commitDocumentReplacement.mockResolvedValue(undefined)
    const POST = await importRoute()
    await POST(new Request('http://localhost/api/documents/process', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId: 32, filename: 'new.pdf', mimeType: 'application/pdf', fileSize: 9 }),
    }) as never)
    expect(m.commitDocumentReplacement).toHaveBeenCalledWith(32, 1, [
      expect.objectContaining({ chunkIndex: 0, pageStart: 12, pageEnd: 12 }),
      expect.objectContaining({ chunkIndex: 1, pageStart: 12, pageEnd: 13 }),
    ], expect.objectContaining({
      pageCount: 12, extractionPartial: false, failedPages: null,
    }))
  })

  it('threads vision failedPages into the status write on new upload', async () => {
    m.getDocumentById.mockResolvedValue({ id: 33, projectId: 1, filename: 'scan.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes(''))
    m.extractViaVision.mockResolvedValue(extRes('V'.repeat(300), { pageCount: 80, pagesExtracted: 60, partial: true, failedPages: [12, 13, 14, 30] }))
    const POST = await importRoute()
    await POST(req(33) as never)
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(33, 'ready', expect.objectContaining({
      failedPages: [12, 13, 14, 30],
    }), expect.any(Array))
  })

  it('replace path threads vision failedPages into commitDocumentReplacement', async () => {
    m.getDocumentById.mockResolvedValue({ id: 34, projectId: 1, revision: 1, filename: 'old.pdf', mimeType: 'application/pdf', fileSize: 5, storagePath: 'documents/1/34/old.pdf', thumbnailPath: null, charCount: 10, chunkCount: 1, extractionMethod: 'text' })
    m.extractTextFromBuffer.mockResolvedValue(extRes(''))
    m.extractViaVision.mockResolvedValue(extRes('V'.repeat(300), { pageCount: 20, pagesExtracted: 18, partial: true, failedPages: [5] }))
    m.commitDocumentReplacement.mockResolvedValue(undefined)
    const POST = await importRoute()
    await POST(new Request('http://localhost/api/documents/process', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId: 34, filename: 'new.pdf', mimeType: 'application/pdf', fileSize: 9 }),
    }) as never)
    expect(m.commitDocumentReplacement).toHaveBeenCalledWith(34, 1, expect.any(Array), expect.objectContaining({
      failedPages: [5],
    }))
  })

  it('hybrid: sparse pages inside a dense doc are vision-spliced, method hybrid', async () => {
    // 3 pages: page 2 is title-block-thin (<500), pages 1/3 dense
    m.getDocumentById.mockResolvedValue({ id: 40, projectId: 1, filename: 'plans.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('D'.repeat(4000), {
      pageCount: 3, pageTexts: ['D'.repeat(2000), 'thin', 'E'.repeat(2000)],
    }))
    m.extractPagesViaVision.mockResolvedValue({ segments: [{ firstPage: 2, lastPage: 2, text: 'VISION NOTES BODY' }], failed: 0, failedPages: [], truncated: false, skippedPages: [] })
    const POST = await importRoute()
    const res = await POST(req(40) as never)
    expect(res.status).toBe(200)
    expect(m.extractPagesViaVision).toHaveBeenCalledWith(expect.anything(), [2])
    const call = m.commitDocumentIngest.mock.calls.find((c: unknown[]) => c[1] === 'ready')
    expect(call?.[2]).toMatchObject({ extractionMethod: 'hybrid' })
    // The spliced text handed downstream (real ingestText → chunkText) must carry the
    // vision body and the dense page text, but NOT the replaced thin page text.
    const spliced = m.chunkText.mock.calls[0][0] as string
    expect(spliced).toContain('[page 2 · vision]')
    expect(spliced).toContain('VISION NOTES BODY')
    expect(spliced).toContain('E'.repeat(2000))
    expect(spliced).not.toContain('thin')
    // Audit X1: text-path pages carry anchors too, so pageMap stamps every chunk.
    expect(spliced).toBe(`# Page 1\n${'D'.repeat(2000)}\n# Page 2\n[page 2 · vision]\nVISION NOTES BODY\n# Page 3\n${'E'.repeat(2000)}`)
  })

  it('hybrid: splice preserves page order (vision body lands between its neighbor pages)', async () => {
    // P2b review follow-up: containment alone can't catch a splice that appends the
    // vision run at the end — lock the page-ordered merge contract.
    m.getDocumentById.mockResolvedValue({ id: 44, projectId: 1, filename: 'plans.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('D'.repeat(4000), {
      pageCount: 3, pageTexts: ['D'.repeat(2000), 'thin', 'E'.repeat(2000)],
    }))
    m.extractPagesViaVision.mockResolvedValue({ segments: [{ firstPage: 2, lastPage: 2, text: 'VISION NOTES BODY' }], failed: 0, failedPages: [], truncated: false, skippedPages: [] })
    const POST = await importRoute()
    const res = await POST(req(44) as never)
    expect(res.status).toBe(200)
    const spliced = m.chunkText.mock.calls[0][0] as string
    const page1At = spliced.indexOf('D'.repeat(2000))
    const visionAt = spliced.indexOf('VISION NOTES BODY')
    const page3At = spliced.indexOf('E'.repeat(2000))
    expect(page1At).toBeGreaterThanOrEqual(0)
    expect(visionAt).toBeGreaterThan(page1At)
    expect(page3At).toBeGreaterThan(visionAt)
  })

  it('hybrid: a failed run keeps the thin text and flags partial', async () => {
    m.getDocumentById.mockResolvedValue({ id: 41, projectId: 1, filename: 'plans.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('D'.repeat(4000), {
      pageCount: 3, pageTexts: ['D'.repeat(2000), 'thin', 'E'.repeat(2000)],
    }))
    m.extractPagesViaVision.mockResolvedValue({ segments: [], failed: 1, failedPages: [2], truncated: false, skippedPages: [] })
    const POST = await importRoute()
    const res = await POST(req(41) as never)
    expect(res.status).toBe(200)
    const call = m.commitDocumentIngest.mock.calls.find((c: unknown[]) => c[1] === 'ready')
    expect(call?.[2]).toMatchObject({ extractionMethod: 'text', extractionPartial: true })
  })

  it('hybrid: an oversize page the splitter skipped flags partial, method stays text', async () => {
    m.getDocumentById.mockResolvedValue({ id: 42, projectId: 1, filename: 'plans.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('D'.repeat(4000), {
      pageCount: 3, pageTexts: ['D'.repeat(2000), 'thin', 'E'.repeat(2000)],
    }))
    m.extractPagesViaVision.mockResolvedValue({ segments: [], failed: 0, failedPages: [2], truncated: false, skippedPages: [2] })
    const POST = await importRoute()
    const res = await POST(req(42) as never)
    expect(res.status).toBe(200)
    const call = m.commitDocumentIngest.mock.calls.find((c: unknown[]) => c[1] === 'ready')
    expect(call?.[2]).toMatchObject({ extractionMethod: 'text', extractionPartial: true, failedPages: [2] })
  })

  it('hybrid: failedPages from the vision splice threads into the status write', async () => {
    m.getDocumentById.mockResolvedValue({ id: 43, projectId: 1, filename: 'plans.pdf', mimeType: 'application/pdf', storagePath: 'p' })
    m.extractTextFromBuffer.mockResolvedValue(extRes('D'.repeat(4000), {
      pageCount: 3, pageTexts: ['D'.repeat(2000), 'thin', 'E'.repeat(2000)],
    }))
    m.extractPagesViaVision.mockResolvedValue({ segments: [], failed: 1, failedPages: [2], truncated: false, skippedPages: [] })
    const POST = await importRoute()
    const res = await POST(req(43) as never)
    expect(res.status).toBe(200)
    const call = m.commitDocumentIngest.mock.calls.find((c: unknown[]) => c[1] === 'ready')
    expect(call?.[2]).toMatchObject({ failedPages: [2] })
  })

  // ── Audit B8 / B25 / X8 / X12 / D2: replace failures, the tail guard, the claim ──

  // A previously ready document with 3 chunks, replaced by rev 3. upload-url no
  // longer touches the status (X7), so /process sees the real prior status.
  const readyDoc = (over: Record<string, unknown> = {}) => ({
    id: 50, projectId: 1, revision: 2, status: 'ready', filename: 'old.pdf', mimeType: 'application/pdf', fileSize: 5,
    storagePath: 'documents/1/50/rev2/old.pdf', thumbnailPath: null, charCount: 10, chunkCount: 3, extractionMethod: 'text',
    ...over,
  })
  const replaceReq = (id: number, filename = 'new.pdf') => new Request('http://localhost/api/documents/process', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentId: id, filename, mimeType: 'application/pdf', fileSize: 9 }),
  })
  const statusesWritten = () => m.updateDocumentStatus.mock.calls.map((c: unknown[]) => c[1])

  it('replace: no embedding provider keeps a ready document ready (B8 exit 1)', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.ensureEmbeddingModel.mockResolvedValue({ available: false })
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(503)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
    expect(statusesWritten()).not.toContain('error')
  })

  it('replace: download failure keeps a ready document ready (B8 exit 2)', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.downloadToBuffer.mockRejectedValue(new Error('404'))
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(500)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
    expect(statusesWritten()).not.toContain('error')
  })

  it('replace: extractor throwing keeps a ready document ready (B8 exit 3)', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.extractTextFromBuffer.mockRejectedValue(new Error('corrupt'))
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(500)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
    expect(statusesWritten()).not.toContain('error')
  })

  it('replace: empty extraction keeps a ready document ready (B8 exit 4)', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.extractTextFromBuffer.mockResolvedValue(extRes(''))
    m.extractViaVision.mockResolvedValue(extRes(''))
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(400)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
    expect(statusesWritten()).not.toContain('error')
  })

  // B25: the embed-abort exit used to set 'ready' unconditionally, reviving a
  // document that was already 'error' before the replace.
  it('replace: a failure on a document that was error before leaves it error', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc({ status: 'error' }))
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    m.embedContents.mockResolvedValue({ embeddings: [null], embedded: 0, failed: 1, skipped: 0, aborted: false })
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(502)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'error', expect.objectContaining({ errorMessage: expect.any(String) }), { status: 'processing' })
    expect(statusesWritten()).not.toContain('ready')
  })

  // A ready document can carry a note (the "Embedding stopped early" one); the
  // status write clears error_message on any write to 'ready' that sets none, so a
  // failed replace passes the note it read back, returning the row to exactly the
  // state it had.
  it('replace: a failure on a ready document with a note keeps the note', async () => {
    const note = 'Embedding stopped early: some chunks are keyword-only.'
    m.getDocumentById.mockResolvedValue(readyDoc({ errorMessage: note }))
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    m.embedContents.mockResolvedValue({ embeddings: [null], embedded: 0, failed: 1, skipped: 0, aborted: false })
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(502)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', { errorMessage: note }, { status: 'processing' })
  })

  it('replace: a failure on a ready document without a note stays without one', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc({ errorMessage: null }))
    m.downloadToBuffer.mockRejectedValue(new Error('404'))
    const POST = await importRoute()
    await POST(replaceReq(50) as never)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
  })

  it('replace: a failure on a legacy uploading row with chunks does not carry the failure note back', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc({ status: 'uploading', errorMessage: 'Upload never completed' }))
    m.downloadToBuffer.mockRejectedValue(new Error('404'))
    const POST = await importRoute()
    await POST(replaceReq(50) as never)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
  })

  // A row an older deploy left 'uploading' carries no prior status: fall back to
  // "had chunks before the request".
  it('replace: a legacy uploading row with no chunks falls back to error', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc({ status: 'uploading', chunkCount: 0 }))
    m.downloadToBuffer.mockRejectedValue(new Error('404'))
    const POST = await importRoute()
    await POST(replaceReq(50) as never)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'error', expect.objectContaining({ errorMessage: expect.any(String) }), { status: 'processing' })
  })

  it('replace: a legacy uploading row with chunks falls back to ready', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc({ status: 'uploading' }))
    m.downloadToBuffer.mockRejectedValue(new Error('404'))
    const POST = await importRoute()
    await POST(replaceReq(50) as never)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
  })

  // X8: nothing caught a throw after 'processing', so the row sat until the
  // 20-minute reaper flipped it to error.
  it('replace: a throw mid-tail restores the prior status', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    // A throw in the replace tail before the commit (the chunker, here; the route
    // no longer writes the revision snapshot that used to throw in this test).
    m.chunkText.mockImplementation(() => { throw new Error('chunker hiccup') })
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(500)
    expect(m.commitDocumentReplacement).not.toHaveBeenCalled()
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
  })

  it('new upload: a throw mid-tail sets error instead of leaving processing', async () => {
    m.getDocumentById.mockResolvedValue({ id: 51, projectId: 1, status: 'uploading', filename: 'doc.pdf', mimeType: 'application/pdf', storagePath: 'documents/1/51/doc.pdf', chunkCount: 0 })
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    m.commitDocumentIngest.mockRejectedValue(new Error('db hiccup'))
    const POST = await importRoute()
    const res = await POST(req(51) as never)
    expect(res.status).toBe(500)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(51, 'error', expect.objectContaining({ errorMessage: expect.any(String) }), { status: 'processing' })
  })

  // X12: the abort used to leave the new rev<N> objects behind.
  it('replace: the embed abort removes the rev objects of the failed revision', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    m.embedContents.mockResolvedValue({ embeddings: [null], embedded: 0, failed: 1, skipped: 0, aborted: true })
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(502)
    const removed = m.removeObjects.mock.calls.flatMap((c: unknown[]) => c[0] as string[])
    expect(removed).toEqual(expect.arrayContaining([
      'documents/1/50/rev3/new.pdf', 'documents/1/50/rev3/thumb.webp', 'documents/1/50/rev3/extracted.txt',
    ]))
    // Never the active revision's objects.
    expect(removed.every(p => p.startsWith('documents/1/50/rev3/'))).toBe(true)
  })

  it('replace: a failed cleanup does not change the response', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.downloadToBuffer.mockRejectedValue(new Error('404'))
    m.removeObjects.mockRejectedValue(new Error('storage down'))
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(500)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
  })

  it('new upload: a failure does not remove the uploaded original', async () => {
    m.getDocumentById.mockResolvedValue({ id: 52, projectId: 1, status: 'uploading', filename: 'doc.pdf', mimeType: 'application/pdf', storagePath: 'documents/1/52/doc.pdf', chunkCount: 0 })
    m.extractTextFromBuffer.mockRejectedValue(new Error('corrupt'))
    const POST = await importRoute()
    await POST(req(52) as never)
    expect(m.removeObjects).not.toHaveBeenCalled()
  })

  // Prior audit S5: the MIME type is declared by the client and never checked, so
  // HTML bytes uploaded as report.pdf were ingested, and the preview iframes any
  // application/pdf row. /process now checks the leading bytes first.
  it('new upload: bytes that do not match the declared type → 400, error status, nothing extracted', async () => {
    m.getDocumentById.mockResolvedValue({ id: 53, projectId: 1, status: 'uploading', filename: 'report.pdf', mimeType: 'application/pdf', storagePath: 'documents/1/53/report.pdf', chunkCount: 0 })
    m.downloadToBuffer.mockResolvedValue(Buffer.from('<html><script>alert(1)</script></html>'))
    const POST = await importRoute()
    const res = await POST(req(53) as never)
    expect(res.status).toBe(400)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(53, 'error', expect.objectContaining({ errorMessage: expect.stringMatching(/does not match/) }), { status: 'processing' })
    expect(m.extractTextFromBuffer).not.toHaveBeenCalled()
    expect(m.commitDocumentIngest).not.toHaveBeenCalled()
  })

  it('new upload: a PDF whose header follows a BOM is still ingested', async () => {
    m.getDocumentById.mockResolvedValue({ id: 54, projectId: 1, status: 'uploading', filename: 'bom.pdf', mimeType: 'application/pdf', storagePath: 'documents/1/54/bom.pdf', chunkCount: 0 })
    m.downloadToBuffer.mockResolvedValue(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('%PDF-1.7\nbytes')]))
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    const POST = await importRoute()
    const res = await POST(req(54) as never)
    expect(res.status).toBe(200)
    expect(m.commitDocumentIngest).toHaveBeenCalledWith(54, 'ready', expect.anything(), expect.any(Array))
  })

  it('replace: bytes that do not match the declared type keep the document ready and remove the upload', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.downloadToBuffer.mockResolvedValue(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(400)
    expect(m.updateDocumentStatus).toHaveBeenCalledWith(50, 'ready', undefined, { status: 'processing' })
    expect(m.removeObjects).toHaveBeenCalledWith(['documents/1/50/rev3/new.pdf'])
    expect(m.commitDocumentReplacement).not.toHaveBeenCalled()
  })

  // D2: a second /process call for a document already being processed is a
  // no-op instead of a second extraction + chunk set.
  it('409 without touching the document when another call holds the claim', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.claimDocumentForProcessing.mockResolvedValue(false)
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(409)
    expect(m.downloadToBuffer).not.toHaveBeenCalled()
    expect(m.updateDocumentStatus).not.toHaveBeenCalled()
    expect(m.removeObjects).not.toHaveBeenCalled()
  })

  it('claims against the status and revision it read', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc())
    m.extractTextFromBuffer.mockResolvedValue(extRes('A'.repeat(300)))
    const POST = await importRoute()
    await POST(replaceReq(50) as never)
    expect(m.claimDocumentForProcessing).toHaveBeenCalledWith(50, { status: 'ready', revision: 2 })
  })

  it('409 without claiming when the document is read as processing', async () => {
    m.getDocumentById.mockResolvedValue(readyDoc({ status: 'processing' }))
    const POST = await importRoute()
    const res = await POST(replaceReq(50) as never)
    expect(res.status).toBe(409)
    expect(m.claimDocumentForProcessing).not.toHaveBeenCalled()
    expect(m.updateDocumentStatus).not.toHaveBeenCalled()
    expect(m.downloadToBuffer).not.toHaveBeenCalled()
  })
})
