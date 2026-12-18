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
 *   and the recorder's `persist()` has settled, with `recorder.ownedRow()` and
 *   `recorder.attemptedText()`):
 *   - **The recorder still owns the row:** images already linked stay. What is
 *     still pending is linked on the row's written text and, if that compare
 *     matches nothing, once more on the text the turn last tried to write (a
 *     final write whose COMMIT landed but whose acknowledgement was lost leaves
 *     the written text one write behind the row). A pending image that still
 *     cannot be linked has its object removed.
 *   - **The recorder says the turn is superseded** (`ownedRow()` is null: it
 *     wrote no row, or another tab's regenerate or Delete took it): it takes
 *     back EVERY image it uploaded (`takeBack`) — its attachment rows are
 *     deleted wherever they landed and the objects removed — because an eager
 *     link can pass its compare while another turn's reply holds the same text
 *     (two media-first replies both hold '').
 *
 * Removal never touches an object an attachment row still names or an artifact
 * of the chat embeds (`pathsSafeToRemove`, audit R4; `deleteChat` sweeps those);
 * a failed lookup keeps the objects.
 *
 * Wrong links that remain: a turn's image can end up on a reply it does not own
 * only after a take-over wrote byte-identical text (to what the turn wrote or
 * last tried to write) while the turn was linking — in practice a media-first
 * regenerate holding ''. It then stays when (1) the turn ends with the recorder
 * still owning the row, and then the turn also reports that row's id; (2) the
 * take-back write fails (`unlinkGeneratedImages` rejects) — the turn reports no
 * id and the wrong link stays visible; (3) the function dies after the eager
 * link and before the turn settles. Separately, a loss rather than a wrong link:
 * a turn the recorder marks superseded because one of its own text writes
 * committed but threw (the recorder's lost-acknowledgement residual) takes back
 * the images on its own reply.
 *
 * After `settle` it refuses new images: the tool removes an image that finishes
 * uploading after the turn ended (stopped mid-generation). Links run one at a
 * time, in order, and are idempotent. Nothing here rejects.
 */
export function createTurnImages(chatId: number) {
  // Every image this turn uploaded, in upload order — what a superseded turn takes back.
  const uploaded: GeneratedImage[] = []
  // Uploaded and not linked yet, in upload order: `add` appends, a link removes
  // the images it linked from the front, and settle empties it.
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
      if (final) console.warn(`[chat] reply ${row.id} of chat ${chatId} does not hold the text compared on; pending generated images not linked to it`)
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

  // The recorder says the turn is superseded: take back EVERY image it uploaded,
  // linked or not, then remove the objects. If the take-back fails, nothing is
  // removed, and a wrong link it was meant to undo stays visible.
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
     * The turn has ended. `row` is the row the recorder says it owns
     * (`recorder.ownedRow()`), null once superseded; `attemptedText` is the text
     * of its last write tried (`recorder.attemptedText()`). Superseded: take back
     * everything (`takeBack`). Owned: keep what is linked, link what is pending
     * (on the written text, then on the attempted text), remove what still
     * cannot be linked.
     */
    settle(row: Row | null, attemptedText?: string | null): Promise<void> {
      settled = true
      return enqueue(async () => {
        if (uploaded.length === 0) return
        if (!row) return takeBack()
        let outcome = await linkPending(row, true)
        if (outcome === 'lost' && attemptedText != null && attemptedText !== row.text) {
          outcome = await linkPending({ id: row.id, text: attemptedText }, true)
        }
        if (outcome === 'linked') return
        await removeUnlinked(pending.splice(0).map(i => i.storagePath))
      })
    },
  }
}
