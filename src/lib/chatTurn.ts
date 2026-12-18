// One chat turn = the user's message plus the assistant's reply to it. `/api/chat`
// persists both rows server-side, bound to the request's chat, and reports their ids
// to the client as assistant-message metadata. This module is the shared contract:
// the metadata shape, its client-side reader, and the server-side recorder that
// turns the model stream into exactly one assistant row. It imports types only, so
// it is safe in both the route and client hooks.
import type { TextStreamPart, ToolSet } from 'ai'

/**
 * Server-authoritative ids for a turn, sent as the assistant UI message's metadata.
 * `projectId` is read from the chat's DB row — never from the client's nav state.
 *
 * - On the `start` chunk: `assistantMessageDbId` is usually null (no reply row yet;
 *   a streaming checkpoint can occasionally land first, so do not rely on it).
 * - On the `finish` chunk: `assistantMessageDbId` is the saved row, or null when
 *   the turn produced nothing to save, its row was taken over or deleted, or its
 *   final write was never acknowledged.
 * - A stopped/failed turn never receives `finish`; the server still saves the
 *   partial reply, and the client looks the row up (see `useChatPersistence`),
 *   then writes the found id into the reply's metadata.
 * - `userMessageDbId` is the user row this reply answers: the row the request
 *   inserted, or, on a regenerate, the existing row (nothing is inserted). It is
 *   null when the request's last message was already a DB row on an ordinary send
 *   (nothing was inserted for it).
 */
export type TurnMetadata = {
  chatId: number
  projectId: number | null
  userMessageDbId: number | null
  assistantMessageDbId: number | null
}

const isRowId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0

/** Parse turn metadata off an assistant message; null if the server sent none. */
export function readTurnMetadata(message: { metadata?: unknown } | null | undefined): TurnMetadata | null {
  const m = message?.metadata
  if (!m || typeof m !== 'object') return null
  const raw = m as Record<string, unknown>
  if (!isRowId(raw.chatId)) return null
  return {
    chatId: raw.chatId,
    projectId: isRowId(raw.projectId) ? raw.projectId : null,
    userMessageDbId: isRowId(raw.userMessageDbId) ? raw.userMessageDbId : null,
    assistantMessageDbId: isRowId(raw.assistantMessageDbId) ? raw.assistantMessageDbId : null,
  }
}

const INT4_MAX = 2147483647

/**
 * True when a UI message id is a stringified `messages.id` — i.e. the message was
 * loaded from the DB (`loadMessages` assigns `String(row.id)`) and must not be
 * inserted again. Messages created by `useChat` carry the SDK's 16-character
 * generated id, which can never match (at most 10 digits here).
 */
export function isDbMessageId(id: unknown): boolean {
  return typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id) && Number(id) <= INT4_MAX
}

/**
 * The DB row id of `messages[index]` in a client transcript, or null when it is
 * not known (yet). Client ids are never rewritten to DB ids, so:
 *
 * - a message loaded from the DB carries its row id as its own id;
 * - a reply sent this session carries it in its turn metadata (for a stopped
 *   turn, once `useChatPersistence` has looked it up);
 * - a user message sent this session has no metadata of its own — its row id
 *   rides on the metadata of the reply right after it. With no reply after it
 *   (stopped before the first token, or failed before the stream) it is unknown
 *   until the chat is reopened.
 */
export function resolveMessageDbId(
  messages: ReadonlyArray<{ id: string; role: string; metadata?: unknown }>,
  index: number,
): number | null {
  const message = messages[index]
  if (!message) return null
  if (isDbMessageId(message.id)) return Number(message.id)
  if (message.role === 'assistant') return readTurnMetadata(message)?.assistantMessageDbId ?? null
  const next = messages[index + 1]
  if (message.role === 'user' && next?.role === 'assistant') return readTurnMetadata(next)?.userMessageDbId ?? null
  return null
}

/**
 * Does a `tool-result` count as reply content worth a row? Mirrors the client's
 * media-only-turn rule: a generated image (a real one — the tool reports failures
 * in-band as `{ error }`) or an artifact call.
 */
function isMediaToolResult(toolName: string, output: unknown): boolean {
  if (toolName === 'generate_artifact') return true
  if (toolName === 'generate_image') {
    return typeof (output as { storagePath?: unknown } | null | undefined)?.storagePath === 'string'
  }
  return false
}

/**
 * Client mirror of the recorder's persist rule (`persist` below): would the
 * server have saved a row for a reply with these UI parts? Non-blank text (all
 * text parts joined, like the recorder's concatenated deltas), a model-emitted
 * file part, or a finished media tool result (`isMediaToolResult`). Reasoning,
 * step markers and other tool calls (web search) do not count. A regenerate
 * that ends on such a reply saved nothing, so the old reply is still the one in
 * the DB (see `handleRegenerate` in page.tsx).
 */
export function replyHasSavedContent(parts: ReadonlyArray<{ type: string; [key: string]: unknown }>): boolean {
  let text = ''
  for (const part of parts) {
    if (part.type === 'text' && typeof part.text === 'string') text += part.text
    else if (part.type === 'file') return true
    else if (part.state === 'output-available') {
      const toolName = part.type === 'dynamic-tool'
        ? (typeof part.toolName === 'string' ? part.toolName : '')
        : part.type.startsWith('tool-') ? part.type.slice('tool-'.length) : ''
      if (toolName && isMediaToolResult(toolName, part.output)) return true
    }
  }
  return text.trim().length > 0
}

export type AssistantTurnRecorderOptions = {
  /** The first write: insert the row (or, on a regenerate, replace the old reply in place). Returns its id. */
  save: (text: string) => Promise<number | null>
  /**
   * A content-only rewrite of the row `save` returned, compare-and-set on
   * `previous`: the texts the row may hold if it is still this turn's (the last
   * write acknowledged, plus any `update` since that threw and so may have
   * committed). Rewrites the row only while it holds one of them, in one
   * statement. Resolves false when it holds none (deleted, or taken over by
   * another turn). The recorder never passes an empty list.
   */
  update: (id: number, text: string, previous: readonly string[]) => Promise<boolean>
  /**
   * Called, un-awaited, after every write that landed (the first `save` that
   * returned an id, each `update` that matched and was acknowledged) with the row
   * and the text it now holds. Never called for a write that threw (even if it
   * committed) or matched no row. A hook only: it
   * cannot change what the recorder writes or reports, and a throw is logged.
   * The route links the turn's generated images here (src/lib/image/turnImages.ts).
   */
  onWrite?: (row: { id: number; text: string }) => void
  /** Minimum gap between two text-delta checkpoints. */
  checkpointMs?: number
  /** Clock for the checkpoint throttle (injectable for tests). */
  now?: () => number
}

/**
 * Records one assistant turn from the model stream into exactly one row, written
 * while the reply streams and completed when it ends.
 *
 * Wired into `streamText` as an `experimental_transform`, which sits on the base
 * stream that `result.consumeStream()` drains — so it runs to the end whether or
 * not a client is still reading the response. Doing the final write here (instead
 * of in `onFinish`/`onAbort`) buys two things, both verified against ai@6.0.230:
 *
 * 1. Ordering. Every part passes through in order, so on `finish` or `abort` the
 *    accumulated text is exactly what streamed. `onAbort` is called un-awaited
 *    from upstream of the transforms and can run before in-flight deltas land.
 * 2. The id on the wire. `messageMetadata` is a synchronous callback evaluated as
 *    the `finish` part is converted to a UI chunk. Awaiting the write before
 *    forwarding `finish` means the row id exists by then; `onFinish` runs in the
 *    stream's flush, after `finish` has already been forwarded.
 *
 * Checkpoints (audit R2): a function killed mid-stream (timeout, crash, deploy)
 * never reaches `finish`/`abort`/flush, so the row is also written WHILE the reply
 * streams — un-awaited, adding nothing to the stream. The first checkpoint fires as
 * soon as there is savable content (`save`); later ones (`update`) on every
 * `tool-input-start`, `tool-call` and `finish-step` part, and on a text delta once `checkpointMs` has
 * passed since the last write started. A checkpoint is skipped while another write
 * is in flight (dropped, not queued: the next one carries the newer text), when the
 * text has not changed and no write is uncertain, and once `persist()` has started.
 *
 * The text written is every step's text concatenated — the same thing the client
 * renders (`extractText` joins text parts with ''). A turn with no text and no
 * media writes nothing. A failed write is logged and never breaks the stream; the
 * next checkpoint or `persist()` tries again.
 *
 * A write that throws has an unknown outcome: its statement may have committed.
 * So the recorder keeps every text the row may hold if it is still the turn's:
 * `writtenText`, the last write acknowledged, and `uncertain`, the texts of
 * `update`s that threw since (oldest first, no duplicates, never `writtenText`).
 * Invariant: while the turn is not superseded and the row is still its own, the
 * row's content is one of `[writtenText, ...uncertain]`. Every `update` is
 * compare-and-set on all of them, in one statement; an acknowledgement empties
 * `uncertain`. While a write is uncertain a checkpoint sends that same snapshot
 * again (it compares on `[writtenText, snapshot]`), so the list holds one text
 * while the reply streams and at most two after `persist()`'s first attempt,
 * however long an outage lasts.
 *
 * A turn whose row was replaced (another tab's regenerate took it over) or
 * deleted — an acknowledged compare that matched none of those texts — is
 * superseded: it stops writing and reports no row id, so the client links no
 * embedding to a row it no longer owns, and `ownedRow()` is null, so the route
 * takes back any of the turn's generated images it had already linked (see
 * src/lib/image/turnImages.ts). A thrown `update` (a DB error, or a lost
 * acknowledgement) is not supersession — it is the failed-write path above.
 *
 * So that a take-over after the turn's last write is noticed too, `persist()`
 * always runs one compare-and-set before the id is reported, even when the text
 * has not changed since the last checkpoint (`update(id, text, [text])`), and
 * sends the final text, never an uncertain snapshot. If that `update` throws it is
 * tried once more at once (a `save` that threw is not retried inside `persist()`).
 * The id is reported only when one of the two was acknowledged. If both threw the
 * turn is `unconfirmed`: no id is reported (the row may hold older text, or may
 * belong to another turn), but `ownedRow()` still names the row, so the route
 * does not take its images back. Known gaps — the id is still reported when:
 * - the take-over wrote byte-identical text (the compare cannot tell them apart;
 *   two media-only replies both store empty text, so a media-only regenerate of
 *   a media-only reply is the likely form of this);
 * - the take-over or Delete lands after the final compare-and-set.
 * And a first `save` whose INSERT committed but threw is saved again by the next
 * checkpoint or by `persist()`, leaving a second assistant row.
 */
export function createAssistantTurnRecorder({ save, update, onWrite, checkpointMs = 3000, now = Date.now }: AssistantTurnRecorderOptions) {
  let text = ''
  let hasMedia = false
  let assistantMessageDbId: number | null = null
  // The text the row holds — the last write that was acknowledged. Meaningful
  // once `assistantMessageDbId` is set; it heads the compare list of every `update`.
  let writtenText = ''
  // The texts of `update`s that threw since the last acknowledged write (each may
  // or may not have committed), oldest first. Never holds `writtenText`; no
  // duplicates. While the turn is live the row holds one of
  // `[writtenText, ...uncertain]`.
  let uncertain: string[] = []
  // An acknowledged `update` matched no row: another turn owns it now, or it was deleted.
  let superseded = false
  // `persist()`'s final `update` threw on both attempts: the row's content is unknown.
  let unconfirmed = false
  // The text of the last write tried, landed or not (`attemptedText()`).
  let attempted: string | null = null
  let inFlight: Promise<unknown> | undefined
  let lastWriteStartedAt: number | undefined
  let persisting: Promise<void> | undefined

  // The persist rule — mirrored on the client by `replyHasSavedContent`.
  const hasSavableContent = () => text.trim().length > 0 || hasMedia

  // A write landed: tell the hook, outside the write's own error handling.
  const landed = (id: number) => {
    try {
      onWrite?.({ id, text: writtenText })
    } catch (e) {
      console.error('[chat] onWrite hook failed:', e instanceof Error ? e.message : e)
    }
  }

  // One write of `snapshot`: insert when no row exists yet (a `save` that
  // resolved null left none), rewrite it afterwards. Never rejects. 'landed': the
  // write was acknowledged. 'superseded': an `update` matched no row. 'failed':
  // it threw (an `update` leaves its snapshot in `uncertain`; a `save` leaves
  // nothing, there is no row to compare). 'no-row': a `save` returned null.
  const writeRow = async (snapshot: string): Promise<'landed' | 'superseded' | 'failed' | 'no-row'> => {
    const id = assistantMessageDbId
    let outcome: 'landed' | 'superseded' | 'failed' | 'no-row'
    // Recorded only; no decision below reads it.
    attempted = snapshot
    try {
      if (id == null) {
        assistantMessageDbId = await save(snapshot)
        if (assistantMessageDbId != null) {
          writtenText = snapshot
          outcome = 'landed'
        } else {
          outcome = 'no-row'
        }
      } else if (await update(id, snapshot, [writtenText, ...uncertain])) {
        writtenText = snapshot
        uncertain = []
        outcome = 'landed'
      } else {
        superseded = true
        outcome = 'superseded'
      }
    } catch (e) {
      console.error('[chat] failed to save the assistant message:', e instanceof Error ? e.message : e)
      // The statement may have committed: the row may now hold `snapshot`.
      if (id != null && snapshot !== writtenText && !uncertain.includes(snapshot)) uncertain.push(snapshot)
      outcome = 'failed'
    }
    if (outcome === 'landed' && assistantMessageDbId != null) landed(assistantMessageDbId)
    return outcome
  }

  // Fire-and-forget: the transform never awaits it. While a write is uncertain it
  // is sent again as it was (compared on `[writtenText, snapshot]`), so a failing
  // database never grows the list; the next checkpoint after an acknowledgement
  // carries the newer text.
  const checkpoint = () => {
    if (superseded || persisting || inFlight || !hasSavableContent()) return
    if (assistantMessageDbId != null && text === writtenText && uncertain.length === 0) return
    lastWriteStartedAt = now()
    inFlight = writeRow(uncertain.length > 0 ? uncertain[0] : text).finally(() => { inFlight = undefined })
  }

  // First call wins; later calls (flush after finish, the route's post-drain
  // catch-all) await the same write. Waits for an in-flight checkpoint first, so
  // writes never overlap and the final text always lands last. Writes even when
  // the text is unchanged since the last write: that `update(id, text, [text])` is
  // the turn's confirmation that it still owns the row before it reports the id.
  // An `update` that threw is tried once more, at once; a `save` that threw is
  // not (a second INSERT could duplicate the row). Two failures leave the turn
  // `unconfirmed`.
  const persist = (): Promise<void> => {
    persisting ??= (async () => {
      await inFlight
      if (superseded || !hasSavableContent()) return
      let outcome = await writeRow(text)
      if (outcome === 'failed' && assistantMessageDbId != null) outcome = await writeRow(text)
      if (outcome === 'failed' && assistantMessageDbId != null) {
        unconfirmed = true
        console.error(`[chat] the final write of assistant message ${assistantMessageDbId} was never acknowledged; no row id reported`)
      }
    })()
    return persisting
  }

  const transform = <TOOLS extends ToolSet>() =>
    new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      async transform(part, controller) {
        if (part.type === 'text-delta') {
          text += part.text
        } else if (part.type === 'file') {
          hasMedia = true
        } else if (part.type === 'tool-result') {
          if (isMediaToolResult(part.toolName, part.output)) hasMedia = true
        } else if (part.type === 'finish' || part.type === 'abort') {
          // Write BEFORE forwarding, so the id is known when `finish` reaches the
          // UI stream's metadata callback.
          await persist()
        }

        // Step boundaries: text written before a tool (whose input can stream for
        // a long time, e.g. an artifact page) or a step ends does not wait for it.
        if (part.type === 'tool-input-start' || part.type === 'tool-call' || part.type === 'finish-step') {
          checkpoint()
        } else if (lastWriteStartedAt === undefined) {
          // No write yet: checkpoint as soon as there is savable content.
          checkpoint()
        } else if (part.type === 'text-delta' && now() - lastWriteStartedAt >= checkpointMs) {
          checkpoint()
        }
        controller.enqueue(part)
      },
      // The stream closed without a finish/abort part (a provider error part).
      async flush() {
        await persist()
      },
    })

  return {
    /** Pass as `experimental_transform`. */
    transform,
    /**
     * Write the final text (insert, or update the checkpointed row — a confirming
     * compare-and-set when the text is unchanged; a thrown `update` is tried once
     * more). Idempotent; never rejects.
     */
    persist,
    /**
     * The row's id — set when the first write lands; null if the turn had nothing
     * to save, once it is superseded (its row was taken over or deleted), or when
     * its final write was never acknowledged (`unconfirmed`).
     */
    assistantMessageDbId: () => (superseded || unconfirmed ? null : assistantMessageDbId),
    /**
     * The row this turn holds and the text it last wrote there (the last write
     * that was acknowledged), or null when it wrote no row or was superseded. An
     * unconfirmed turn still owns its row, so this still names it. Read once
     * `persist()` has settled: the route links the turn's generated images to
     * this row, compare-and-set on this text (`linkGeneratedImages`). Read-only:
     * it changes nothing the recorder writes.
     */
    ownedRow: (): { id: number; text: string } | null =>
      superseded || assistantMessageDbId == null ? null : { id: assistantMessageDbId, text: writtenText },
    /**
     * The text of the last write this turn tried (insert or update), whether it
     * landed or threw; null before the first. A write whose COMMIT landed but
     * whose acknowledgement was lost leaves `ownedRow().text` behind the row,
     * which may then hold this text: the route retries its image link on it.
     * Read-only: no write or claim decision uses it.
     */
    attemptedText: (): string | null => attempted,
  }
}
