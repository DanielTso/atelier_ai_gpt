// Server-only reads of the Images gallery's `generated_images` rows. Not in the
// 'use server' actions module, so not a browser endpoint.
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { generatedImages } from '@/db/schema'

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
