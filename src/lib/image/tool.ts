import { tool } from 'ai'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { isStorageConfigured, uploadBuffer, createSignedDownloadUrl, removeObjects, ARTIFACT_URL_TTL_SECONDS } from '@/lib/storage'
import { generateImageBytes } from '@/lib/image/generate'
import { signFilePath } from '@/lib/auth'
import type { TurnImages } from '@/lib/image/turnImages'

/**
 * `generate_image` tool: generate an image from a prompt with Nano Banana, upload it to
 * storage, and return a small descriptor ({ storagePath, url, embedUrl, mediaType, filename,
 * fileSize }; embedUrl is the stable form HTML artifacts must use) — never base64, so the
 * tool result stays tiny in the conversation. Every uploaded image is handed to the turn
 * (`turnImages`), which links it to the reply row the server wrote (as the reply streams
 * once the row exists, and again at turn end), or removes it (src/lib/image/turnImages.ts).
 * An image that cannot be handed over — the turn already ended, or a step after the upload
 * failed — is removed here.
 */
export function createGenerateImageTool(ctx: { chatId: number; projectId: number | null; turnImages: Pick<TurnImages, 'add'> }) {
  return tool({
    description:
      'Generate an image INLINE from a text prompt (Nano Banana / Gemini), shown directly in the conversation. ' +
      'Use when the user asks to create, generate, draw, design, or make an image, illustration, mockup, logo, icon, diagram, concept art, or picture. ' +
      'Write a vivid, detailed prompt. Do NOT use this for downloadable documents (use generate_artifact) or for plain text answers. ' +
      'The result includes embedUrl — a permanent same-origin URL; when referencing the image inside a generate_artifact HTML page, always use embedUrl (the signed url expires in 24h).',
    inputSchema: z.object({
      prompt: z.string().min(1).max(1500),
      aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']).optional(),
    }),
    execute: async ({ prompt, aspectRatio }) => {
      // Set once the bytes are in Storage and cleared once the turn has the
      // image: a failure in between removes the object instead of orphaning it.
      let uploaded: string | null = null
      try {
        if (!isStorageConfigured()) return { error: 'Image storage is not configured.' }

        const { bytes, mediaType, ext } = await generateImageBytes(prompt, aspectRatio, ctx)

        const path = `attachments/${ctx.chatId}/generated/${randomUUID()}.${ext}`
        await uploadBuffer(path, bytes, mediaType)
        uploaded = path
        const url = await createSignedDownloadUrl(path, ARTIFACT_URL_TTL_SECONDS)
        // embedUrl is the STABLE same-origin proxy form — the one to reference from
        // HTML artifacts, where the signed `url` would expire after 24h. Carries an
        // HMAC capability signature: the sandboxed preview iframe can't send the
        // auth cookie, so the proxy route authenticates by signature instead.
        const embedUrl = `/api/files/raw?path=${encodeURIComponent(path)}&sig=${await signFilePath(path)}`
        const filename = `generated-image.${ext}`
        if (!ctx.turnImages.add({ storagePath: path, mediaType, filename, fileSize: bytes.byteLength })) {
          throw new Error('The reply ended before the image was ready.')
        }
        uploaded = null
        return { storagePath: path, url, embedUrl, mediaType, filename, fileSize: bytes.byteLength }
      } catch (e) {
        if (uploaded) {
          const path = uploaded
          await removeObjects([path]).catch(err =>
            console.warn('[generate_image] could not remove the unlinked image:', path, err instanceof Error ? err.message : err))
        }
        // Surface generateImageBytes's specific, user-appropriate message (no Gemini
        // key / no image returned) — preserves the pre-refactor chat-tool behavior.
        console.warn('[generate_image] failed:', e instanceof Error ? e.message : e)
        return { error: e instanceof Error ? e.message : 'Image generation failed.' }
      }
    },
  })
}
