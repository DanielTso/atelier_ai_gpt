// Server-only. The images one `/api/chat` turn's `generate_image` tool uploaded,
// linked to the turn's reply row by the server — the client writes no attachment
// row for them (audit B20).
import { linkGeneratedImages, pathsSafeToRemove, type GeneratedImage } from '@/lib/chatTurnDb'
import { removeObjects } from '@/lib/storage'

export type TurnImages = ReturnType<typeof createTurnImages>

type Row = { id: number; text: string }

/**
 * Collects a turn's generated images as the tool uploads them (`add`) and links
 * them to the turn's reply row, compare-and-set on the text the turn last wrote
 * there (`linkGeneratedImages`), so an image can only land on a row that still
 * holds this turn's reply:
 *
 * - **While the reply streams** (`rowWritten`, the recorder's `onWrite` hook):
 *   as soon as a write of the row has landed and an image is pending, it is
 *   linked — so a function killed mid-stream (maxDuration, a crash, a deploy)
 *   keeps its images like it keeps its text. A link that loses the compare (a
 *   newer write of the same turn landed first) or fails is retried at the next
 *   write and at `settle`; it is never final.
 * - **At turn end** (`settle`, called by the route once the stream has drained
 *   and the recorder's `persist()` has settled, with `recorder.ownedRow()`): what
 *   is still pending is linked to the row the turn owns, or — when it owns none
 *   (wrote none, or another tab's regenerate or Delete took it), when the
 *   compare-and-set finds the row taken, or when the insert fails — its Storage
 *   objects are removed, except an image an artifact of the chat embeds
 *   (`pathsSafeToRemove`, audit R4; `deleteChat` sweeps it later). An image
 *   linked earlier belongs to the row: a regenerate that takes the row drops its
 *   attachment rows and objects (`replaceAssistantReply`), as Delete does.
 *
 * After `settle` it refuses new images: the tool removes an image that finishes
 * uploading after the turn ended (stopped mid-generation). Links run one at a
 * time, in order. Nothing here rejects.
 */
export function createTurnImages(chatId: number) {
  // Uploaded and not linked yet, in upload order (only ever appended to).
  const pending: GeneratedImage[] = []
  let settled = false
  // The last write of the turn's row that landed.
  let latest: Row | null = null
  let queue: Promise<void> = Promise.resolve()
  const enqueue = (step: () => Promise<void>) => {
    queue = queue.then(step).catch(e => console.error('[chat] generated-image linking failed:', e instanceof Error ? e.message : e))
    return queue
  }

  // Link everything pending to `row`. True when it is all linked; on a lost
  // compare or an error the images stay pending.
  const linkPending = async (row: Row, final: boolean): Promise<boolean> => {
    if (pending.length === 0) return true
    const batch = pending.slice()
    try {
      if (await linkGeneratedImages(chatId, row.id, row.text, batch) > 0) {
        pending.splice(0, batch.length)
        return true
      }
      if (final) console.warn(`[chat] reply ${row.id} of chat ${chatId} is no longer this turn's; its generated images were not linked`)
    } catch (e) {
      const log = final ? console.error : console.warn
      log('[chat] failed to link generated images:', e instanceof Error ? e.message : e)
    }
    return false
  }

  const linkLatest = () => {
    const row = latest
    if (row && !settled && pending.length > 0) void enqueue(async () => { await linkPending(row, false) })
  }

  const removeUnlinked = async (paths: string[]) => {
    const removable = await pathsSafeToRemove(chatId, paths)
    if (removable.length === 0) return
    await removeObjects(removable).catch(e =>
      console.warn('[chat] could not remove unlinked generated images:', removable, e instanceof Error ? e.message : e))
  }

  return {
    /** The tool uploaded `image`. False once the turn has settled: the caller removes the object. */
    add(image: GeneratedImage): boolean {
      if (settled) return false
      pending.push(image)
      linkLatest()
      return true
    },
    /** A write of the turn's row landed (the recorder's `onWrite`): link what is pending to it. */
    rowWritten(row: Row): void {
      latest = row
      linkLatest()
    },
    /** The turn has ended: link what is still pending to `row` (the row the turn owns, or null), or remove it. */
    settle(row: Row | null): Promise<void> {
      settled = true
      return enqueue(async () => {
        if (pending.length === 0) return
        if (row && await linkPending(row, true)) return
        await removeUnlinked(pending.splice(0).map(i => i.storagePath))
      })
    },
  }
}
