import { NextRequest, NextResponse } from 'next/server'
import { getProjectDocuments, getDocumentById, getDocumentRevisions } from '@/lib/documentRows'
import { deleteDocument, reapStaleProcessing } from '@/lib/documentIngestDb'
import { createSignedDownloadUrls, removeObjects, DOCUMENT_URL_TTL_SECONDS } from '@/lib/storage'
import { apiError } from '@/lib/errors'
import { PROJECT_CAPACITY_BYTES } from '@/lib/projectCapacity'

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const projectId = Number(searchParams.get('projectId'))
    if (!projectId || isNaN(projectId)) {
      return NextResponse.json({ error: 'Invalid projectId' }, { status: 400 })
    }
    // Lazy reaper: settle genuinely-stuck 'processing' rows (back to 'ready' when their
    // revision has embedded chunks, else 'error') and abandoned 'uploading' rows the
    // next time this project's documents are listed (a platform timeout can bypass
    // every catch).
    await reapStaleProcessing(projectId)
    const docs = await getProjectDocuments(projectId)
    // Taken before signing, so every URL below lives at least this long. The
    // client re-signs a document's URLs on open once this is near (refreshSignedUrls).
    const urlsExpireAt = Date.now() + DOCUMENT_URL_TTL_SECONDS * 1000
    const originalPaths = docs.map(d => d.storagePath).filter((p): p is string => Boolean(p))
    const thumbnailPaths = docs.map(d => d.thumbnailPath).filter((p): p is string => Boolean(p))
    const [originalUrls, thumbnailUrls] = await Promise.all([
      createSignedDownloadUrls(originalPaths, DOCUMENT_URL_TTL_SECONDS),
      createSignedDownloadUrls(thumbnailPaths, DOCUMENT_URL_TTL_SECONDS),
    ])
    const withUrls = docs.map(d => ({
      ...d,
      url: d.storagePath ? (originalUrls.get(d.storagePath) ?? null) : null,
      thumbnailUrl: d.thumbnailPath ? (thumbnailUrls.get(d.thumbnailPath) ?? null) : null,
    }))
    // The capacity cap is read here, on the server: PROJECT_CAPACITY_BYTES is not
    // a NEXT_PUBLIC variable, so a browser copy would always be the 2 GB default.
    return NextResponse.json({ documents: withUrls, urlsExpireAt, capacityBytes: PROJECT_CAPACITY_BYTES })
  } catch (error) {
    return apiError(error, 'Failed to load documents', 500)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const id = Number(searchParams.get('id'))
    if (!id || isNaN(id)) {
      return NextResponse.json({ error: 'Invalid document id' }, { status: 400 })
    }
    const doc = await getDocumentById(id)
    if (doc) {
      // Sweep the current file + all retained revision files (revision rows cascade in the DB).
      // extracted.txt lives at the base path for revision 1 and under rev<N>/ for a
      // replacement, the current revision's included (audit X6).
      const revisions = await getDocumentRevisions(id)
      const extractedTxtPaths = [
        `documents/${doc.projectId}/${doc.id}/extracted.txt`,
        ...(doc.revision > 1 ? [`documents/${doc.projectId}/${doc.id}/rev${doc.revision}/extracted.txt`] : []),
        ...revisions.map(r => `documents/${r.projectId}/${doc.id}/rev${r.revision}/extracted.txt`),
      ]
      const paths = [
        doc.storagePath, doc.thumbnailPath,
        ...revisions.flatMap(r => [r.storagePath, r.thumbnailPath]),
        ...extractedTxtPaths,
      ].filter((p): p is string => Boolean(p))
      await removeObjects(paths).catch((e) => {
        console.warn('[documents] storage cleanup failed:', e instanceof Error ? e.message : e)
      })
    }
    await deleteDocument(id)
    return NextResponse.json({ success: true })
  } catch (error) {
    return apiError(error, 'Failed to delete document', 500)
  }
}
