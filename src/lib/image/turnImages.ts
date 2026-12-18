// Server-only. The images one `/api/chat` turn's `generate_image` tool uploaded,
// linked to the turn's reply row by the server — the client writes no attachment
// row for them (audit B20).
import { attachmentPathsInUse, linkGeneratedImages, pathsSafeToRemove, unlinkGeneratedImages, type GeneratedImage } from '@/lib/chatTurnDb'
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
 *   and the recorder's `persist()` has settled, with `recorder.ownedRow()`): if
 *   the turn owns the row, what is still pending is linked to it (a failed
 *   insert removes only those objects). If it owns none (wrote none, or another
 *   tab's regenerate or Delete took it) or the final compare finds the row
 *   taken, it takes back EVERY image it uploaded (`takeBack`): an eager link can
 *   pass its compare while another turn's reply holds the same text (two
 *   media-first replies both hold ''), so its rows are deleted wherever they
 *   landed and the objects removed.
 *
 * Removal never touches an object an attachment row still names or an artifact
 * of the chat embeds (`pathsSafeToRemove`, audit R4; `deleteChat` sweeps those);
 * a failed lookup keeps everything. Remaining gap: the images stay on another
 * turn's reply only when this turn ends believing it owns the row (its final
 * compare-and-set and settle's compare both passed) while the row holds the
 * other turn's byte-identical text — and then the turn reports that row's id
 * too (the recorder's identical-text gap).
 *
 * After `settle` it refuses new images: the tool removes an image that finishes
 * uploading after the turn ended (stopped mid-generation). Links run one at a
 * time, in order, and are idempotent. Nothing here rejects.
 */
export function createTurnImages(chatId: number) {
  // Every image this turn uploaded, in upload order — what a superseded turn takes back.
  const uploaded: GeneratedImage[] = []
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

  // Link everything pending to `row`: 'linked' when it is all linked, 'lost' when
  // the row no longer holds that text, 'failed' on a DB error. Unless linked, the
  // images stay pending. (The link is idempotent, so a failure whose COMMIT did
  // land is safe to retry.)
  const linkPending = async (row: Row, final: boolean): Promise<'linked' | 'lost' | 'failed'> => {
    if (pending.length === 0) return 'linked'
    const batch = pending.slice()
    try {
      if (await linkGeneratedImages(chatId, row.id, row.text, batch) > 0) {
        pending.splice(0, batch.length)
        return 'linked'
      }
      if (final) console.warn(`[chat] reply ${row.id} of chat ${chatId} is no longer this turn's; its generated images were not linked`)
      return 'lost'
    } catch (e) {
      const log = final ? console.error : console.warn
      log('[chat] failed to link generated images:', e instanceof Error ? e.message : e)
      return 'failed'
    }
  }

  const linkLatest = () => {
    const row = latest
    if (row && !settled && pending.length > 0) void enqueue(async () => { await linkPending(row, false) })
  }

  // Remove objects no row names any more. A path an attachment row still names
  // is kept (an insert whose COMMIT landed but read as a failure), and so is one
  // an artifact of the chat embeds (`pathsSafeToRemove`). If the lookup fails,
  // everything is kept: a kept object is recoverable, a removed one is not.
  const removeUnlinked = async (paths: string[]) => {
    let inUse: Set<string>
    try {
      inUse = new Set(await attachmentPathsInUse(paths))
    } catch (e) {
      console.warn('[chat] could not check generated images before removing them; keeping:', paths, e instanceof Error ? e.message : e)
      return
    }
    const candidates = paths.filter(p => !inUse.has(p))
    if (candidates.length === 0) return
    const removable = await pathsSafeToRemove(chatId, candidates)
    if (removable.length === 0) return
    await removeObjects(removable).catch(e =>
      console.warn('[chat] could not remove unlinked generated images:', removable, e instanceof Error ? e.message : e))
  }

  // The turn does not own the row (superseded, or taken at the final compare):
  // take back EVERY image it uploaded, linked or not, then remove the objects.
  // An earlier link may have passed its compare while another turn's reply held
  // the same text (two media-first replies both hold ''), so it can sit on that
  // reply now. A no-op for rows a take-over already dropped.
  const takeBack = async () => {
    const paths = uploaded.map(i => i.storagePath)
    pending.length = 0
    try {
      await unlinkGeneratedImages(chatId, paths)
    } catch (e) {
      console.error('[chat] could not take back a superseded turn\'s generated images; keeping them:', paths, e instanceof Error ? e.message : e)
      return
    }
    await removeUnlinked(paths)
  }

  return {
    /** The tool uploaded `image`. False once the turn has settled: the caller removes the object. */
    add(image: GeneratedImage): boolean {
      if (settled) return false
      uploaded.push(image)
      pending.push(image)
      linkLatest()
      return true
    },
    /** A write of the turn's row landed (the recorder's `onWrite`): link what is pending to it. */
    rowWritten(row: Row): void {
      latest = row
      linkLatest()
    },
    /**
     * The turn has ended. `row` is the row it owns (`recorder.ownedRow()`) or
     * null. Owned: link what is still pending; if that insert fails, remove only
     * those objects. Not owned, or the final compare finds the row taken: take
     * back everything (`takeBack`).
     */
    settle(row: Row | null): Promise<void> {
      settled = true
      return enqueue(async () => {
        if (uploaded.length === 0) return
        const outcome = row ? await linkPending(row, true) : 'lost'
        if (outcome === 'linked') return
        if (outcome === 'lost') return takeBack()
        await removeUnlinked(pending.splice(0).map(i => i.storagePath))
      })
    },
  }
}
