import { NextRequest, NextResponse } from 'next/server'
import { isTavilyConfigured, extractUrl } from '@/lib/tavily'
import { ingestText } from '@/lib/ingest'
import { getDocumentById } from '@/lib/documentRows'
import { createUploadingDocument, updateDocumentStatus, updateDocumentStoragePath } from '@/lib/documentIngestDb'
import { ensureEmbeddingModel } from '@/lib/embeddings'
import { isStorageConfigured, uploadBuffer, createSignedDownloadUrl, DOCUMENT_URL_TTL_SECONDS } from '@/lib/storage'
import { DOCUMENT_MAX_CHARS } from '@/lib/fileExtraction'
import { webIngestRequestSchema } from '@/lib/validation'
import { apiError } from '@/lib/errors'
import { promptSafeLabel } from '@/lib/promptSafe'

// Tavily extract + chunk + embed can run long on a large page; give it headroom.
export const maxDuration = 800

// Fallback filename when the page title sanitizes to empty: <host><path>.
function urlLabel(url: string): string {
  try {
    const u = new URL(url)
    return promptSafeLabel(`${u.host}${u.pathname}`.replace(/\/$/, '')) || 'Web page'
  } catch {
    return promptSafeLabel(url) || 'Web page'
  }
}

export async function POST(request: NextRequest) {
  let docId: number | null = null
  try {
    const parsed = webIngestRequestSchema.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const { url, projectId } = parsed.data

    if (!(await isTavilyConfigured())) return NextResponse.json({ error: 'Set a Tavily API key in Settings.' }, { status: 503 })
    if (!isStorageConfigured()) return NextResponse.json({ error: 'Storage is not configured.' }, { status: 503 })
    if (!(await ensureEmbeddingModel()).available) return NextResponse.json({ error: 'No embedding provider available. Set a Gemini API key.' }, { status: 503 })

    let title: string
    let markdown: string
    try {
      ({ title, markdown } = await extractUrl(url))
    } catch (e) {
      const empty = e instanceof Error && e.message === 'No content extracted'
      return NextResponse.json(
        { error: empty ? 'No content could be extracted from that URL.' : 'Failed to fetch that URL.' },
        { status: empty ? 422 : 502 },
      )
    }

    let text = `Source: ${url}\n\n${markdown}`
    // Over the ceiling → drop the tail AND flag partial (no silent loss, same as file ingest).
    const partial = text.length > DOCUMENT_MAX_CHARS
    if (partial) text = text.slice(0, DOCUMENT_MAX_CHARS)

    // The filename reaches the system prompt (project manifest, retrieval source
    // header), and the title is page-controlled — store only a prompt-safe label.
    const filename = promptSafeLabel(title) || urlLabel(url)
    const [doc] = await createUploadingDocument({
      projectId, filename, mimeType: 'text/markdown', fileSize: Buffer.byteLength(text, 'utf-8'),
    })
    docId = doc.id
    await updateDocumentStatus(doc.id, 'processing')

    const storagePath = `documents/${projectId}/${doc.id}/source.md`
    await uploadBuffer(storagePath, Buffer.from(text, 'utf-8'), 'text/markdown')
    await updateDocumentStoragePath(doc.id, storagePath)

    // Also persist as extracted.txt so read_document (whole-document mode) can find
    // it — the manifest lists this doc as ready/readable the moment ingestion
    // succeeds, and read_document always looks for extracted.txt, never source.md.
    // Best-effort: chunks are the retrieval path, so a failure here never fails ingestion.
    try {
      const extractedTxtPath = `documents/${projectId}/${doc.id}/extracted.txt`
      await uploadBuffer(extractedTxtPath, Buffer.from(text, 'utf-8'), 'text/plain')
    } catch (e) {
      console.warn('[documents/web-ingest] extracted.txt upload failed:', e instanceof Error ? e.message : e)
    }

    const { status } = await ingestText({ id: doc.id, projectId }, text, { extractionMethod: 'text', partial })

    const fresh = await getDocumentById(doc.id)
    const signedUrl = await createSignedDownloadUrl(storagePath, DOCUMENT_URL_TTL_SECONDS).catch(() => null)
    return NextResponse.json({ document: { ...fresh, url: signedUrl, thumbnailUrl: null }, status })
  } catch (error) {
    // Only a row this request has not settled: an ingest commit that landed and
    // then threw has already written 'ready' (or its own 'error'), and a later
    // throw (the re-read below) must not overwrite it (C4 review).
    if (docId) await updateDocumentStatus(docId, 'error', { errorMessage: 'Failed to ingest URL.' }, { status: ['uploading', 'processing'] }).catch(() => {})
    return apiError(error, 'Failed to ingest URL', 500)
  }
}
