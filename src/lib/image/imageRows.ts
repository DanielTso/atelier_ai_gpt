// Server-only reads and writes of the Images gallery's `generated_images` rows
// that must NOT be callable from the browser. Deliberately not in the 'use
// server' actions module (every export there is a network endpoint); import it
// from route handlers and other server modules only (the actions module may
// import it; it must not re-export it).
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { generatedImages } from '@/db/schema'

export async function createGeneratedImage(data: {
  projectId: number | null
  prompt: string
  aspectRatio?: string | null
  mediaType: string
  storagePath: string
  fileSize: number
}) {
  const [row] = await db.insert(generatedImages).values({
    projectId: data.projectId ?? null,
    prompt: data.prompt,
    aspectRatio: data.aspectRatio ?? null,
    mediaType: data.mediaType,
    storagePath: data.storagePath,
    fileSize: data.fileSize,
  }).returning()
  return row ?? null
}

/**
 * Does a `generated_images` row name `storagePath`? `POST /api/images/generate`
 * asks before removing an upload whose insert threw: an insert whose COMMIT
 * landed but whose acknowledgement was lost throws too, and its object must stay.
 */
export async function isImagePathSaved(storagePath: string): Promise<boolean> {
  const [row] = await db.select({ id: generatedImages.id })
    .from(generatedImages)
    .where(eq(generatedImages.storagePath, storagePath))
    .limit(1)
  return Boolean(row)
}
