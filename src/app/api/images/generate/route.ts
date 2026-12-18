import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { imageGenerateRequestSchema } from '@/lib/validation'
import { apiError } from '@/lib/errors'
import { generateImageBytes } from '@/lib/image/generate'
import { isStorageConfigured, uploadBuffer, createSignedDownloadUrl, removeObjects } from '@/lib/storage'
import { getGeminiApiKey } from '@/lib/settings'
import { createGeneratedImage } from '@/app/actions'
import { isImagePathSaved } from '@/lib/image/imageRows'

const IMAGE_URL_TTL_SECONDS = 60 * 60 // 1h

export async function POST(req: Request) {
  try {
    let body: unknown
    try {
      body = await req.json()
    } catch {
      return apiError(null, 'Invalid JSON body', 400)
    }

    const parsed = imageGenerateRequestSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 })
    }

    const { prompt, aspectRatio, projectId } = parsed.data

    const apiKey = await getGeminiApiKey()
    if (!apiKey) {
      // `reason` lets the Images view tell its two 503s apart without matching wording.
      return NextResponse.json({ error: 'Set a Gemini API key in Settings.', reason: 'no-gemini-key' }, { status: 503 })
    }

    if (!isStorageConfigured()) {
      return NextResponse.json({ error: 'Image storage is not configured.', reason: 'storage-not-configured' }, { status: 503 })
    }

    let bytes: Buffer, mediaType: string, ext: string
    try {
      ;({ bytes, mediaType, ext } = await generateImageBytes(prompt, aspectRatio, { chatId: null, projectId: projectId ?? null }))
    } catch (e) {
      return apiError(e, 'Image generation failed', 502)
    }

    const storagePath = `images/${projectId ?? 'standalone'}/${randomUUID()}.${ext}`
    await uploadBuffer(storagePath, bytes, mediaType)

    // The object exists before its row: if the row cannot be written, remove the
    // object too, or nothing would ever name it again (audit B20) — unless a row
    // does name it (an insert whose COMMIT landed but whose acknowledgement was
    // lost throws too). If that check fails, the object is kept.
    let row: Awaited<ReturnType<typeof createGeneratedImage>> | null = null
    let insertError: unknown = null
    try {
      row = await createGeneratedImage({
        projectId: projectId ?? null,
        prompt,
        aspectRatio: aspectRatio ?? null,
        mediaType,
        storagePath,
        fileSize: bytes.byteLength,
      })
    } catch (e) {
      insertError = e
    }
    if (!row) {
      const saved = await isImagePathSaved(storagePath).catch(e => {
        console.warn('[images/generate] could not check the image row; keeping the object:', storagePath, e instanceof Error ? e.message : e)
        return true
      })
      if (!saved) {
        await removeObjects([storagePath]).catch(e =>
          console.warn('[images/generate] could not remove the unsaved image:', storagePath, e instanceof Error ? e.message : e))
      }
      return apiError(insertError, 'Failed to save image record', 500)
    }

    const url = await createSignedDownloadUrl(storagePath, IMAGE_URL_TTL_SECONDS).catch(e => {
      console.warn('[images/generate] signed url failed:', e instanceof Error ? e.message : e)
      return null
    })

    return Response.json({
      image: {
        id: row.id,
        projectId: row.projectId,
        prompt: row.prompt,
        aspectRatio: row.aspectRatio,
        mediaType: row.mediaType,
        fileSize: row.fileSize,
        createdAt: row.createdAt,
        url,
      },
    })
  } catch (e) {
    return apiError(e, 'Unexpected error', 500)
  }
}
