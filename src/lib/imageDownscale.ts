'use client'

// Browser only (canvas + createImageBitmap). Chat images travel inline as base64
// in the /api/chat body, which Vercel caps at 4.5 MB, so a phone photo has to be
// shrunk before it is attached. 2048 px on the long edge is more detail than
// Claude uses (it downsizes larger images itself), and WebP at 0.85 keeps a
// typical photo well under 1 MB.

export const DOWNSCALE_THRESHOLD_BYTES = 1024 * 1024
export const MAX_IMAGE_EDGE = 2048
export const IMAGE_QUALITY = 0.85
// Anthropic's API refuses an image over 8000 px on a side, whatever its file
// size, and a stored image it refuses fails every later turn of the chat.
export const MAX_SOURCE_EDGE = 8000

function toBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, type, IMAGE_QUALITY))
}

function renameExtension(name: string, ext: string): string {
  const dot = name.lastIndexOf('.')
  return `${dot > 0 ? name.slice(0, dot) : name}.${ext}`
}

/**
 * Returns the file unchanged when it is a GIF, or at most 1 MB with its long edge
 * within 8000 px; otherwise a re-encoded copy whose long edge is at most 2048 px
 * (WebP, or JPEG where the browser can't encode WebP). If re-encoding doesn't
 * make it smaller, the original is kept — unless the original is over 8000 px.
 * Throws if the browser can't decode an image over 1 MB (one at most 1 MB that
 * can't be decoded is returned as it is, as before the dimension check).
 */
export async function downscaleImage(file: File): Promise<File> {
  // Re-encoding through a canvas keeps only the first frame: an animated GIF
  // would silently become a still. GIFs go through as they are, and the size
  // limits downstream refuse one that is too large, with a message that says so.
  if (file.type === 'image/gif') return file

  let bitmap: ImageBitmap
  if (file.size <= DOWNSCALE_THRESHOLD_BYTES) {
    try {
      bitmap = await createImageBitmap(file)
    } catch {
      return file
    }
    if (Math.max(bitmap.width, bitmap.height) <= MAX_SOURCE_EDGE) {
      bitmap.close()
      return file
    }
  } else {
    bitmap = await createImageBitmap(file)
  }
  const tooManyPixels = Math.max(bitmap.width, bitmap.height) > MAX_SOURCE_EDGE
  try {
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas is not available')
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)

    let blob = await toBlob(canvas, 'image/webp')
    // A browser that can't encode WebP silently returns PNG — fall back to JPEG,
    // flattened onto white so transparent areas don't turn black.
    if (!blob || blob.type !== 'image/webp') {
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      blob = await toBlob(canvas, 'image/jpeg')
    }
    if (!blob || (blob.size >= file.size && !tooManyPixels)) return file

    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg'
    return new File([blob], renameExtension(file.name, ext), { type: blob.type })
  } finally {
    bitmap.close()
  }
}
