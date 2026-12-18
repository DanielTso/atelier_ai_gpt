import { NextResponse } from 'next/server'
import { getArtifactById } from '@/app/actions'
import { addArtifactVersion } from '@/lib/artifacts/artifactRows'
import { isStorageConfigured, uploadBuffer, signedArtifactUrl, removeObjects } from '@/lib/storage'
import { renderArtifact } from '@/lib/artifacts/render'
import { artifactContentShapeError } from '@/lib/artifacts/shape'
import { artifactStoragePath } from '@/lib/artifacts/path'
import { artifactLanguage, codeLanguage } from '@/lib/artifacts/code'
import type { ArtifactType } from '@/lib/artifacts/types'
import { artifactEditRequestSchema } from '@/lib/validation'
import { apiError } from '@/lib/errors'

// POST /api/artifacts/:id/edit — re-render the artifact from edited source and
// append a new version (no AI call).
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!isStorageConfigured()) {
      return NextResponse.json({ error: 'File storage is not configured.' }, { status: 503 })
    }
    const id = Number((await params).id)
    if (!id || isNaN(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 })

    const body = artifactEditRequestSchema.safeParse(await req.json())
    if (!body.success) return apiError(body.error, 'Invalid request body', 400)

    const artifact = await getArtifactById(id)
    if (!artifact) return NextResponse.json({ error: 'Artifact not found' }, { status: 404 })

    const type = artifact.type as ArtifactType
    const title = body.data.title ?? artifact.title
    const content = body.data.content
    // Guard the content shape against the artifact type (a string for xlsx, an array
    // for docx/pdf/pptx/html, or sheets whose rows are not arrays). renderArtifact
    // throws on a mismatch, so checking here keeps a bad shape a 422, never a 500.
    const shapeError = artifactContentShapeError(type, content)
    if (shapeError) return NextResponse.json({ error: `Invalid content shape: ${shapeError}` }, { status: 422 })
    const format = artifact.format ?? (type === 'html' ? 'html' : typeof content === 'string' ? 'markdown' : 'sheets')

    // Code artifacts store their language in the format column — re-derive it
    // so the re-render keeps the right file extension.
    const language = artifactLanguage(type, artifact.format)
    if (type === 'code' && !codeLanguage(language)) {
      return NextResponse.json({ error: 'This code artifact has no valid language recorded — cannot re-render.' }, { status: 422 })
    }
    const { buffer, contentType, ext } = await renderArtifact(type, title, content, language)
    const path = artifactStoragePath(artifact.projectId, title, ext)
    await uploadBuffer(path, buffer, contentType)

    const contentStr = typeof content === 'string' ? content : JSON.stringify(content)
    let result: { version: number }
    try {
      result = await addArtifactVersion(id, { type, title, format, content: contentStr, storagePath: path })
    } catch (e) {
      await removeObjects([path]).catch(() => {})
      throw e
    }

    // HTML downloads go same-origin (Supabase serves text/html signed URLs named .txt).
    const downloadUrl = type === 'html' ? `/api/artifacts/${id}/raw?download=1` : await signedArtifactUrl(path)
    return NextResponse.json({ artifactId: id, version: result.version, title, type, downloadUrl })
  } catch (error) {
    return apiError(error, 'Failed to edit artifact', 500)
  }
}
