import { describe, it, expect, vi } from 'vitest'
import type { UIMessage } from 'ai'
import { createAssistantTurnRecorder, isDbMessageId, readTurnMetadata, replyHasSavedContent, resolveMessageDbId } from '@/lib/chatTurn'

// Stream parts as streamText hands them to an `experimental_transform` (verified
// against ai@6.0.230: text deltas carry `.text`, tool results `.toolName`/`.output`).
type Part = { type: string; [key: string]: unknown }

/** Pipe parts through the recorder's transform and collect what comes out. */
async function run(recorder: ReturnType<typeof createAssistantTurnRecorder>, parts: Part[]) {
  const out: Part[] = []
  const source = new ReadableStream<Part>({
    start(controller) {
      for (const p of parts) controller.enqueue(p)
      controller.close()
    },
  })
  // The recorder is typed against the SDK's TextStreamPart; the test feeds the
  // minimal shapes it actually reads.
  const transform = recorder.transform() as unknown as TransformStream<Part, Part>
  const reader = source.pipeThrough(transform).getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    out.push(value)
  }
  return out
}

/**
 * Feed parts one at a time and keep the stream open — no finish/abort/flush
 * follows unless the test sends one — so checkpoint writes can be observed on
 * their own. The output side is drained so the transform never backs up.
 */
function open(recorder: ReturnType<typeof createAssistantTurnRecorder>) {
  const stream = recorder.transform() as unknown as TransformStream<Part, Part>
  const out: Part[] = []
  void (async () => {
    const reader = stream.readable.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      out.push(value)
    }
  })()
  const writer = stream.writable.getWriter()
  return { out, write: (part: Part) => writer.write(part) }
}

/** Let un-awaited checkpoint writes settle. */
const settle = () => new Promise(r => setTimeout(r, 0))

const delta = (text: string): Part => ({ type: 'text-delta', id: 't', text })
const toolCall: Part = { type: 'tool-call', toolCallId: 'c1', toolName: 'generate_image', input: {} }
const finishStep: Part = { type: 'finish-step' }

/** A recorder whose `update` is a succeeding no-op spy unless one is given. */
function recorderWith(
  save: (text: string) => Promise<number | null>,
  opts: { update?: (id: number, text: string, previous: readonly string[]) => Promise<boolean>; checkpointMs?: number; now?: () => number } = {},
) {
  const update = vi.fn(opts.update ?? (async () => true))
  const recorder = createAssistantTurnRecorder({ save, update, checkpointMs: opts.checkpointMs, now: opts.now })
  return { recorder, update }
}

/**
 * A one-row in-memory store behind the recorder's `save`/`update`, as the real
 * compare-and-set behaves: `update` rewrites only while the row holds one of
 * `previous`. A queued fault makes one `update` throw before it touches the row
 * ('throw') or after it committed ('commit-then-throw', the lost acknowledgement).
 */
function rowStore(faults: Array<'throw' | 'commit-then-throw' | 'ok'> = []) {
  const row: { content: string | null } = { content: null }
  const save = vi.fn(async (text: string) => { row.content = text; return 41 })
  const update = vi.fn(async (_id: number, text: string, previous: readonly string[]) => {
    const fault = faults.shift()
    if (fault === 'throw') throw new Error('db blip')
    const matches = row.content !== null && previous.includes(row.content)
    if (matches) row.content = text
    if (fault === 'commit-then-throw') throw new Error('reset after COMMIT')
    return matches
  })
  return { row, save, update }
}

describe('isDbMessageId', () => {
  it('accepts the stringified integer ids loadMessages assigns to DB rows', () => {
    expect(isDbMessageId('1')).toBe(true)
    expect(isDbMessageId('48213')).toBe(true)
    expect(isDbMessageId('2147483647')).toBe(true)
  })

  it('rejects client-generated ids and anything that cannot be an int4 key', () => {
    expect(isDbMessageId('aB3xK9mQ2LpT7vNc')).toBe(false)
    expect(isDbMessageId('3f2c1a9e-7b1d-4c55-9a0e-1f2d3c4b5a69')).toBe(false)
    expect(isDbMessageId('0')).toBe(false)
    expect(isDbMessageId('012')).toBe(false)
    expect(isDbMessageId('2147483648')).toBe(false)
    expect(isDbMessageId('1234567890123456')).toBe(false)
    expect(isDbMessageId('12a')).toBe(false)
    expect(isDbMessageId('')).toBe(false)
    expect(isDbMessageId(undefined)).toBe(false)
    expect(isDbMessageId(12)).toBe(false)
  })
})

describe('readTurnMetadata', () => {
  it('returns the server ids from assistant message metadata', () => {
    expect(readTurnMetadata({ metadata: { chatId: 3, projectId: 5, userMessageDbId: 10, assistantMessageDbId: 11 } }))
      .toEqual({ chatId: 3, projectId: 5, userMessageDbId: 10, assistantMessageDbId: 11 })
  })

  it('normalizes absent or malformed optional ids to null', () => {
    expect(readTurnMetadata({ metadata: { chatId: 3 } }))
      .toEqual({ chatId: 3, projectId: null, userMessageDbId: null, assistantMessageDbId: null })
    expect(readTurnMetadata({ metadata: { chatId: 3, projectId: 'x', userMessageDbId: -1, assistantMessageDbId: 1.5 } }))
      .toEqual({ chatId: 3, projectId: null, userMessageDbId: null, assistantMessageDbId: null })
  })

  it('returns null when there is no usable chat id — the turn never reached the server stream', () => {
    expect(readTurnMetadata(undefined)).toBeNull()
    expect(readTurnMetadata({ metadata: undefined })).toBeNull()
    expect(readTurnMetadata({ metadata: 'nope' })).toBeNull()
    expect(readTurnMetadata({ metadata: { projectId: 5 } })).toBeNull()
    expect(readTurnMetadata({ metadata: { chatId: '3' } })).toBeNull()
  })
})

describe('replyHasSavedContent (client mirror of the recorder\'s persist rule)', () => {
  it('is true for non-blank text, a file part, a generated image or an artifact result', () => {
    expect(replyHasSavedContent([{ type: 'text', text: 'Answer' }])).toBe(true)
    expect(replyHasSavedContent([{ type: 'file', mediaType: 'image/png', url: 'u' }])).toBe(true)
    expect(replyHasSavedContent([{ type: 'tool-generate_image', state: 'output-available', output: { storagePath: 'images/a.png' } }])).toBe(true)
    expect(replyHasSavedContent([{ type: 'tool-generate_artifact', state: 'output-available', output: { artifactId: 3 } }])).toBe(true)
    expect(replyHasSavedContent([{ type: 'dynamic-tool', toolName: 'generate_artifact', state: 'output-available', output: {} }])).toBe(true)
  })

  it('is false for reasoning, blank text, step markers and non-media or unfinished tool parts', () => {
    expect(replyHasSavedContent([])).toBe(false)
    expect(replyHasSavedContent([{ type: 'step-start' }, { type: 'reasoning', text: 'Thinking it over' }])).toBe(false)
    expect(replyHasSavedContent([{ type: 'text', text: '  ' }, { type: 'text', text: '\n' }])).toBe(false)
    expect(replyHasSavedContent([{ type: 'tool-web_search', state: 'output-available', output: [] }])).toBe(false)
    expect(replyHasSavedContent([{ type: 'tool-generate_image', state: 'input-available', input: { prompt: 'crane' } }])).toBe(false)
    // The image tool reports its failures in-band as { error }.
    expect(replyHasSavedContent([{ type: 'tool-generate_image', state: 'output-available', output: { error: 'quota' } }])).toBe(false)
  })
})

describe('resolveMessageDbId', () => {
  const msg = (id: string, role: 'user' | 'assistant', metadata?: unknown) =>
    ({ id, role, parts: [{ type: 'text', text: id }], ...(metadata ? { metadata } : {}) }) as UIMessage
  const meta = (userMessageDbId: number | null, assistantMessageDbId: number | null) =>
    ({ chatId: 1, projectId: null, userMessageDbId, assistantMessageDbId })

  it('reads a message loaded from the DB off its own id', () => {
    const messages = [msg('41', 'user'), msg('42', 'assistant')]
    expect(resolveMessageDbId(messages, 0)).toBe(41)
    expect(resolveMessageDbId(messages, 1)).toBe(42)
  })

  it('reads a reply sent this session off its turn metadata', () => {
    const messages = [msg('userSdkId0000001', 'user'), msg('asstSdkId0000001', 'assistant', meta(50, 51))]
    expect(resolveMessageDbId(messages, 1)).toBe(51)
  })

  it('reads a user message sent this session off the metadata of the reply after it', () => {
    const messages = [msg('userSdkId0000001', 'user'), msg('asstSdkId0000001', 'assistant', meta(50, 51))]
    expect(resolveMessageDbId(messages, 0)).toBe(50)
  })

  it('returns null while a stopped reply has no row id yet', () => {
    const messages = [msg('userSdkId0000001', 'user'), msg('asstSdkId0000001', 'assistant', meta(50, null))]
    expect(resolveMessageDbId(messages, 1)).toBeNull()
  })

  it('returns null for a session user message with no reply after it, and for an index out of range', () => {
    const messages = [msg('userSdkId0000001', 'user')]
    expect(resolveMessageDbId(messages, 0)).toBeNull()
    expect(resolveMessageDbId(messages, 5)).toBeNull()
    expect(resolveMessageDbId(messages, -1)).toBeNull()
  })
})

describe('createAssistantTurnRecorder', () => {
  it('saves the text of every step, joined like the client joins text parts, before the finish part is forwarded', async () => {
    const order: string[] = []
    const save = vi.fn(async (text: string) => { order.push(`save:${text}`); return 41 })
    const { recorder, update } = recorderWith(save, {
      update: async (id, text) => { order.push(`update:${id}:${text}`); return true },
      now: () => 0,
    })

    const out = await run(recorder, [
      { type: 'start' },
      delta('Step one. '),
      { type: 'finish-step' },
      delta('Step two.'),
      { type: 'finish', finishReason: 'stop' },
    ])
    for (const p of out) order.push(`out:${p.type}`)

    // One row: inserted at the first checkpoint, then brought up to the full text.
    expect(save).toHaveBeenCalledExactlyOnceWith('Step one. ')
    expect(update).toHaveBeenLastCalledWith(41, 'Step one. Step two.', ['Step one. '])
    expect(recorder.assistantMessageDbId()).toBe(41)
    // Every part is passed through untouched and in order.
    expect(out.map(p => p.type)).toEqual(['start', 'text-delta', 'finish-step', 'text-delta', 'finish'])
    // The full text is written before `finish` leaves the transform — that is
    // what lets the synchronous messageMetadata callback put the id on the
    // finish chunk, and what the client reads afterwards.
    expect(order.indexOf('update:41:Step one. Step two.')).toBeLessThan(order.indexOf('out:finish'))
  })

  it('saves the text streamed so far when the stream aborts', async () => {
    const save = vi.fn(async () => 7)
    const { recorder } = recorderWith(save)
    await run(recorder, [{ type: 'start' }, delta('Partial ans'), { type: 'abort' }])
    expect(save).toHaveBeenCalledExactlyOnceWith('Partial ans')
    expect(recorder.assistantMessageDbId()).toBe(7)
  })

  it('saves on flush when the stream ends with neither a finish nor an abort part (provider error)', async () => {
    const save = vi.fn(async () => 9)
    const { recorder } = recorderWith(save)
    await run(recorder, [{ type: 'start' }, delta('Before the error'), { type: 'error', error: new Error('boom') }])
    expect(save).toHaveBeenCalledExactlyOnceWith('Before the error')
  })

  it('writes exactly once across finish, flush and a late persist() call', async () => {
    const save = vi.fn(async () => 5)
    const { recorder, update } = recorderWith(save)
    await run(recorder, [delta('Once'), { type: 'finish', finishReason: 'stop' }])
    await recorder.persist()
    await recorder.persist()
    expect(save).toHaveBeenCalledOnce()
    // The one confirming compare-and-set of an unchanged text, from the first persist().
    expect(update).toHaveBeenCalledExactlyOnceWith(5, 'Once', ['Once'])
  })

  it('persist() brings the checkpointed row up to the full text when the pipeline died before any terminal part', async () => {
    // A stream that ERRORS (not an error part) skips flush entirely — the route
    // calls persist() after draining as the catch-all. The first checkpoint wrote
    // the first delta; the second arrived inside checkpointMs, so only persist()
    // can write it.
    const save = vi.fn(async () => 12)
    const { recorder, update } = recorderWith(save, { checkpointMs: 3000, now: () => 0 })
    const { write } = open(recorder)
    await write(delta('Half a '))
    await settle()
    await write(delta('rep')) // no finish/abort/flush follows
    await settle()
    expect(update).not.toHaveBeenCalled()

    await recorder.persist()
    expect(save).toHaveBeenCalledExactlyOnceWith('Half a ')
    expect(update).toHaveBeenCalledExactlyOnceWith(12, 'Half a rep', ['Half a '])
    expect(recorder.assistantMessageDbId()).toBe(12)
  })

  it('writes nothing for a turn with no text and no media', async () => {
    const save = vi.fn(async () => 1)
    const { recorder, update } = recorderWith(save)
    await run(recorder, [{ type: 'start' }, delta('   '), { type: 'tool-result', toolName: 'web_search', output: {} }, finishStep, { type: 'abort' }])
    expect(save).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
    expect(recorder.assistantMessageDbId()).toBeNull()
  })

  it('still writes an (empty-text) row for a media-only turn', async () => {
    const image = vi.fn(async () => 2)
    await run(recorderWith(image).recorder, [
      { type: 'tool-result', toolName: 'generate_image', output: { storagePath: 'attachments/1/generated/a.png', url: 'u', mediaType: 'image/png' } },
      { type: 'finish', finishReason: 'stop' },
    ])
    expect(image).toHaveBeenCalledExactlyOnceWith('')

    const artifact = vi.fn(async () => 3)
    await run(recorderWith(artifact).recorder, [
      { type: 'tool-result', toolName: 'generate_artifact', output: { artifactId: 4 } },
      { type: 'finish', finishReason: 'stop' },
    ])
    expect(artifact).toHaveBeenCalledExactlyOnceWith('')

    // Gemini image models emit the picture as a `file` part.
    const file = vi.fn(async () => 4)
    const { recorder, update } = recorderWith(file)
    await run(recorder, [{ type: 'file', file: {} }, finishStep, { type: 'finish', finishReason: 'stop' }])
    expect(file).toHaveBeenCalledExactlyOnceWith('')
    // Only the finish's confirming compare-and-set: the text never changed.
    expect(update).toHaveBeenCalledExactlyOnceWith(4, '', [''])
  })

  it('does not count a failed generate_image call (in-band error output) as media', async () => {
    const save = vi.fn(async () => 1)
    await run(recorderWith(save).recorder, [
      { type: 'tool-result', toolName: 'generate_image', output: { error: 'Image storage is not configured.' } },
      { type: 'finish', finishReason: 'stop' },
    ])
    expect(save).not.toHaveBeenCalled()
  })

  it('never throws when the save fails — the id stays null and the stream still completes', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const save = vi.fn(async () => { throw new Error('db down') })
      const { recorder } = recorderWith(save)
      const out = await run(recorder, [delta('Answer'), { type: 'finish', finishReason: 'stop' }])
      expect(out.map(p => p.type)).toEqual(['text-delta', 'finish'])
      expect(recorder.assistantMessageDbId()).toBeNull()
      await expect(recorder.persist()).resolves.toBeUndefined()
      // The first checkpoint tried, then persist() tried again — and gave up quietly.
      expect(save).toHaveBeenCalledTimes(2)
    } finally {
      errSpy.mockRestore()
    }
  })

  describe('checkpoints while the reply streams', () => {
    it('checkpoints-first-savable-content: one save after the first non-blank delta, none before', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0 })
      const { write } = open(recorder)

      await write({ type: 'start' })
      await write({ type: 'reasoning-delta', id: 'r', text: 'Thinking it over' })
      await write(delta('  \n'))
      await settle()
      expect(save).not.toHaveBeenCalled()

      await write(delta('Hello'))
      expect(save).toHaveBeenCalledExactlyOnceWith('  \nHello')
      await settle()
      expect(recorder.assistantMessageDbId()).toBe(41)

      await write(delta(' there'))
      await settle()
      expect(save).toHaveBeenCalledOnce()
      expect(update).not.toHaveBeenCalled()
    })

    it('checkpoints-first-savable-content: writes nothing for a whitespace-only or reasoning-only stream', async () => {
      const save = vi.fn(async () => 1)
      const { recorder, update } = recorderWith(save, { now: () => 0 })
      const { write } = open(recorder)
      await write({ type: 'reasoning-delta', id: 'r', text: 'Only thoughts' })
      await write(delta('   '))
      await write(toolCall)
      await write(finishStep)
      await settle()
      expect(save).not.toHaveBeenCalled()
      expect(update).not.toHaveBeenCalled()
    })

    it('throttles-text-checkpoints: no extra write inside checkpointMs, one update with the text so far past it', async () => {
      let clock = 1_000
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { checkpointMs: 3000, now: () => clock })
      const { write } = open(recorder)

      await write(delta('A'))
      await settle()
      expect(save).toHaveBeenCalledExactlyOnceWith('A')

      clock = 3_999
      await write(delta('B'))
      await settle()
      expect(update).not.toHaveBeenCalled()

      clock = 4_000
      await write(delta('C'))
      await settle()
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'ABC', ['A'])

      // The clock restarted at that write.
      clock = 6_999
      await write(delta('D'))
      await settle()
      expect(update).toHaveBeenCalledOnce()
      clock = 7_000
      await write(delta('E'))
      await settle()
      expect(update).toHaveBeenLastCalledWith(41, 'ABCDE', ['ABC'])
      expect(save).toHaveBeenCalledOnce()
    })

    it('checkpoints-at-step-boundaries: tool-call and finish-step write the text when it changed', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0 })
      const { write } = open(recorder)

      await write(delta('Let me draw that. '))
      await settle()
      await write(delta('One moment.'))
      await write(toolCall)
      await settle()
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'Let me draw that. One moment.', ['Let me draw that. '])

      // Nothing new since the last write: no write.
      await write(finishStep)
      await settle()
      expect(update).toHaveBeenCalledOnce()

      await write(delta(' Here it is.'))
      await write(finishStep)
      await settle()
      expect(update).toHaveBeenLastCalledWith(41, 'Let me draw that. One moment. Here it is.', ['Let me draw that. One moment.'])
      expect(update).toHaveBeenCalledTimes(2)
      expect(save).toHaveBeenCalledOnce()
    })

    it('checkpoints when a tool input starts streaming, before the tool call is complete', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0 })
      const { write } = open(recorder)

      await write(delta('Building the page. '))
      await settle()
      await write(delta('It will take a moment.'))
      await write({ type: 'tool-input-start', id: 'c1', toolName: 'generate_artifact' })
      await settle()
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'Building the page. It will take a moment.', ['Building the page. '])

      // The input streaming and the finished call add no text: no further write.
      await write({ type: 'tool-input-delta', id: 'c1', delta: '{"html":"<p>' })
      await write({ type: 'tool-call', toolCallId: 'c1', toolName: 'generate_artifact', input: {} })
      await settle()
      expect(update).toHaveBeenCalledOnce()
    })

    it('never-overlaps-writes: no second write while a slow save is in flight; persist() waits, then updates', async () => {
      let clock = 0
      let landSave!: (id: number) => void
      const save = vi.fn(() => new Promise<number>(resolve => { landSave = resolve }))
      const { recorder, update } = recorderWith(save, { checkpointMs: 3000, now: () => clock })
      const { write } = open(recorder)

      await write(delta('Slow '))
      expect(save).toHaveBeenCalledOnce()
      clock = 10_000
      await write(delta('save, '))
      await write(toolCall)
      await write(finishStep)
      await write(delta('still going.'))
      await settle()
      expect(save).toHaveBeenCalledOnce()
      expect(update).not.toHaveBeenCalled()
      expect(recorder.assistantMessageDbId()).toBeNull()

      let persisted = false
      const persisting = recorder.persist().then(() => { persisted = true })
      await settle()
      expect(persisted).toBe(false)
      expect(update).not.toHaveBeenCalled()

      landSave(41)
      await persisting
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'Slow save, still going.', ['Slow '])
      expect(save).toHaveBeenCalledOnce()
      expect(recorder.assistantMessageDbId()).toBe(41)
    })

    it('failed-checkpoint-then-persist: a rejected checkpoint is logged, the stream goes on, persist() saves', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const save = vi.fn<(text: string) => Promise<number | null>>()
          .mockRejectedValueOnce(new Error('db blip'))
          .mockResolvedValue(9)
        const { recorder } = recorderWith(save, { now: () => 0 })
        const out = await run(recorder, [delta('Answer'), delta(' text'), { type: 'finish', finishReason: 'stop' }])
        expect(out.map(p => p.type)).toEqual(['text-delta', 'text-delta', 'finish'])
        expect(save.mock.calls).toEqual([['Answer'], ['Answer text']])
        expect(recorder.assistantMessageDbId()).toBe(9)
        expect(String(errSpy.mock.calls[0]?.[0])).toMatch(/failed to save the assistant message/)
      } finally {
        errSpy.mockRestore()
      }
    })

    it('calls save again when the first save found nothing to write to (resolved null)', async () => {
      const save = vi.fn<(text: string) => Promise<number | null>>()
        .mockResolvedValueOnce(null)
        .mockResolvedValue(9)
      const { recorder, update } = recorderWith(save, { now: () => 0 })
      const { write } = open(recorder)
      await write(delta('Answer'))
      await settle()
      expect(recorder.assistantMessageDbId()).toBeNull()
      await write(toolCall)
      await settle()
      expect(save.mock.calls).toEqual([['Answer'], ['Answer']])
      expect(recorder.assistantMessageDbId()).toBe(9)
      expect(update).not.toHaveBeenCalled()
    })

    it('final-update-rewrites-when-text-changed, and only confirms when it did not', async () => {
      const unchanged = vi.fn(async () => 3)
      const first = recorderWith(unchanged, { now: () => 0 })
      await run(first.recorder, [delta('Done.'), finishStep, { type: 'finish', finishReason: 'stop' }])
      expect(unchanged).toHaveBeenCalledExactlyOnceWith('Done.')
      expect(first.update).toHaveBeenCalledExactlyOnceWith(3, 'Done.', ['Done.'])

      const changed = vi.fn(async () => 4)
      const second = recorderWith(changed, { now: () => 0 })
      await run(second.recorder, [delta('Do'), delta('ne.'), { type: 'finish', finishReason: 'stop' }])
      expect(changed).toHaveBeenCalledExactlyOnceWith('Do')
      expect(second.update).toHaveBeenCalledExactlyOnceWith(4, 'Done.', ['Do'])
    })

    it('starts no checkpoint once persist() has begun', async () => {
      const save = vi.fn(async () => 5)
      const { recorder, update } = recorderWith(save, { now: () => 0 })
      const { write } = open(recorder)
      await write(delta('Before'))
      await recorder.persist()
      await write(delta(' after'))
      await write(toolCall)
      await settle()
      expect(save).toHaveBeenCalledOnce()
      // persist()'s own confirming write only — nothing carries ' after'.
      expect(update).toHaveBeenCalledExactlyOnceWith(5, 'Before', ['Before'])
    })
  })

  describe('another turn takes the row over (compare-and-set updates)', () => {
    it('superseded-writer-stops: an update that matched no row ends all writes and drops the row id', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0, update: async () => false })
      const { out, write } = open(recorder)

      await write(delta('Mine '))
      await settle()
      await write(delta('so far'))
      await write(toolCall)
      await settle()
      // The update compared against the text this turn last wrote — and lost.
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'Mine so far', ['Mine '])
      expect(recorder.assistantMessageDbId()).toBeNull()

      // No checkpoint, no finish write, no late persist() writes again.
      await write(delta(' and more'))
      await write(finishStep)
      await settle()
      await write({ type: 'finish', finishReason: 'stop' })
      await recorder.persist()
      await settle()
      expect(update).toHaveBeenCalledOnce()
      expect(save).toHaveBeenCalledOnce()
      expect(recorder.assistantMessageDbId()).toBeNull()
      // The stream itself is untouched.
      expect(out.map(p => p.type)).toEqual(['text-delta', 'text-delta', 'tool-call', 'text-delta', 'finish-step', 'finish'])
    })

    it('superseded-writer-stops: an update that loses inside persist() leaves no row id on the finish', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0, update: async () => false })
      await run(recorder, [delta('Mine'), delta(' and more'), { type: 'finish', finishReason: 'stop' }])
      await recorder.persist()
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'Mine and more', ['Mine'])
      expect(recorder.assistantMessageDbId()).toBeNull()
    })

    it('rejected-update-is-not-supersession: a DB error is logged and the next write tries again', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const save = vi.fn(async () => 41)
        const update = vi.fn<(id: number, text: string, previous: readonly string[]) => Promise<boolean>>()
          .mockRejectedValueOnce(new Error('db blip'))
          .mockResolvedValue(true)
        const { recorder } = recorderWith(save, { now: () => 0, update })
        const { write } = open(recorder)

        await write(delta('A'))
        await settle()
        await write(delta('B'))
        await write(toolCall)
        await settle()
        expect(String(errSpy.mock.calls[0]?.[0])).toMatch(/failed to save the assistant message/)
        expect(recorder.assistantMessageDbId()).toBe(41)

        // The next checkpoint retries — still comparing against what last LANDED.
        await write(delta('C'))
        await write(finishStep)
        await settle()
        await write(delta('D'))
        await recorder.persist()
        expect(update.mock.calls).toEqual([[41, 'AB', ['A']], [41, 'AB', ['A', 'AB']], [41, 'ABCD', ['AB']]])
        expect(recorder.assistantMessageDbId()).toBe(41)
      } finally {
        errSpy.mockRestore()
      }
    })
  })

  describe('persist() confirms the row before reporting it, even when the text is unchanged', () => {
    // The checkpoint at `finish-step` already wrote the final text, then another
    // tab's regenerate or Delete took the row: only a compare-and-set at the end
    // can tell (the stale-claim finding of the chat-turn-persistence check).
    const checkpointedThenFinished = [delta('Done.'), finishStep, { type: 'finish', finishReason: 'stop' }]

    it('confirm-still-owns: the row is still the turn\'s, so its id is reported', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0, update: async () => true })
      await run(recorder, checkpointedThenFinished)
      expect(save).toHaveBeenCalledExactlyOnceWith('Done.')
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'Done.', ['Done.'])
      expect(recorder.assistantMessageDbId()).toBe(41)
    })

    it('confirm-lost: the row was taken over or deleted, so no id is reported', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0, update: async () => false })
      await run(recorder, checkpointedThenFinished)
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'Done.', ['Done.'])
      expect(recorder.assistantMessageDbId()).toBeNull()
    })

    it('confirm-rejected: a DB error is not supersession, but the id is not reported — the final write was tried twice and never acknowledged', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const save = vi.fn(async () => 41)
        const { recorder, update } = recorderWith(save, { now: () => 0, update: async () => { throw new Error('db blip') } })
        const out = await run(recorder, checkpointedThenFinished)
        expect(out.map(p => p.type)).toEqual(['text-delta', 'finish-step', 'finish'])
        await expect(recorder.persist()).resolves.toBeUndefined()
        expect(update.mock.calls).toEqual([[41, 'Done.', ['Done.']], [41, 'Done.', ['Done.']]])
        expect(String(errSpy.mock.calls[0]?.[0])).toMatch(/failed to save the assistant message/)
        expect(recorder.assistantMessageDbId()).toBeNull()
        expect(recorder.ownedRow()).toEqual({ id: 41, text: 'Done.' })
      } finally {
        errSpy.mockRestore()
      }
    })

    it('confirm-nothing-savable: a turn with no text and no media confirms nothing', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0 })
      await run(recorder, [delta('  '), finishStep, { type: 'finish', finishReason: 'stop' }])
      await recorder.persist()
      expect(save).not.toHaveBeenCalled()
      expect(update).not.toHaveBeenCalled()
      expect(recorder.assistantMessageDbId()).toBeNull()
    })

    it('confirm-once: finish, flush and a late persist() run the confirming update once', async () => {
      const save = vi.fn(async () => 41)
      const { recorder, update } = recorderWith(save, { now: () => 0 })
      // `run` closes the stream after `finish`, so the transform's flush runs too.
      await run(recorder, checkpointedThenFinished)
      await recorder.persist()
      expect(update).toHaveBeenCalledExactlyOnceWith(41, 'Done.', ['Done.'])
      expect(save).toHaveBeenCalledOnce()
    })
  })

  // The server links the turn's generated images to this row, compare-and-set on
  // the same text (src/lib/image/turnImages.ts), so it must be the text that last
  // LANDED, and nothing at all once the turn no longer owns the row.
  describe('ownedRow() — the row and the text the turn last wrote there', () => {
    it('owned-row-after-persist: the row id and the final text once the confirming write landed', async () => {
      const { recorder } = recorderWith(vi.fn(async () => 41), { now: () => 0 })
      await run(recorder, [delta('Here '), finishStep, delta('it is.'), { type: 'finish', finishReason: 'stop' }])
      expect(recorder.ownedRow()).toEqual({ id: 41, text: 'Here it is.' })
    })

    it('owned-row-media-only: an empty-text row is still owned', async () => {
      const { recorder } = recorderWith(vi.fn(async () => 41), { now: () => 0 })
      const imageResult = { type: 'tool-result', toolCallId: 'c1', toolName: 'generate_image', output: { storagePath: 'attachments/1/generated/a.png' } }
      await run(recorder, [toolCall, imageResult, { type: 'finish', finishReason: 'stop' }])
      expect(recorder.ownedRow()).toEqual({ id: 41, text: '' })
    })

    it('owned-row-keeps-the-landed-text: a rejected final write leaves the text the row really holds', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const update = vi.fn<(id: number, text: string, previous: readonly string[]) => Promise<boolean>>().mockRejectedValue(new Error('db blip'))
        const { recorder } = recorderWith(vi.fn(async () => 41), { now: () => 0, update })
        await run(recorder, [delta('Saved'), finishStep, delta(' not saved'), { type: 'finish', finishReason: 'stop' }])
        expect(recorder.ownedRow()).toEqual({ id: 41, text: 'Saved' })
      } finally {
        errSpy.mockRestore()
      }
    })

    it('on-write-hook: reports every write that landed — the first save and each update that matched — and nothing else', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const onWrite = vi.fn()
        const update = vi.fn<(id: number, text: string, previous: readonly string[]) => Promise<boolean>>()
          .mockResolvedValueOnce(true)
          .mockRejectedValueOnce(new Error('db blip'))
          .mockResolvedValueOnce(false)
        const recorder = createAssistantTurnRecorder({ save: async () => 41, update, onWrite, now: () => 0 })
        const { write } = open(recorder)

        await write(delta('A'))
        await settle()
        await write(delta('B'))
        await write(finishStep)
        await settle()
        await write(delta('C'))
        await write(finishStep)
        await settle()
        await write(delta('D'))
        await recorder.persist()

        // save 'A', update 'AB' landed; the rejected 'ABC' and the lost 'ABCD' are not reported.
        expect(onWrite.mock.calls).toEqual([[{ id: 41, text: 'A' }], [{ id: 41, text: 'AB' }]])
      } finally {
        errSpy.mockRestore()
      }
    })

    it('on-write-hook: a throwing hook neither fails the write nor the stream', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const recorder = createAssistantTurnRecorder({ save: async () => 41, update: async () => true, onWrite: () => { throw new Error('boom') }, now: () => 0 })
        const out = await run(recorder, [delta('Done.'), { type: 'finish', finishReason: 'stop' }])
        expect(out.map(p => p.type)).toEqual(['text-delta', 'finish'])
        expect(recorder.ownedRow()).toEqual({ id: 41, text: 'Done.' })
      } finally {
        errSpy.mockRestore()
      }
    })

    // Fix round 2: a write that committed but threw leaves `ownedRow().text` one
    // write behind the row; the route retries its image link on this text.
    it('attempted-text: the text of the last write tried on the row, landed or not, and changes nothing else', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const update = vi.fn<(id: number, text: string, previous: readonly string[]) => Promise<boolean>>().mockRejectedValue(new Error('reset after COMMIT'))
        const { recorder } = recorderWith(vi.fn(async () => 41), { now: () => 0, update })
        expect(recorder.attemptedText()).toBeNull()
        await run(recorder, [delta('Saved'), finishStep, delta(' then more'), { type: 'finish', finishReason: 'stop' }])
        expect(recorder.attemptedText()).toBe('Saved then more')
        expect(recorder.ownedRow()).toEqual({ id: 41, text: 'Saved' })
        expect(recorder.assistantMessageDbId()).toBeNull()
      } finally {
        errSpy.mockRestore()
      }
    })

    it('owned-row-null: no row was written, or the row was taken over or deleted', async () => {
      const nothing = recorderWith(vi.fn(async () => 41), { now: () => 0 }).recorder
      await run(nothing, [delta('  '), { type: 'finish', finishReason: 'stop' }])
      expect(nothing.ownedRow()).toBeNull()

      const lost = recorderWith(vi.fn(async () => 41), { now: () => 0, update: async () => false }).recorder
      await run(lost, [delta('Done.'), finishStep, { type: 'finish', finishReason: 'stop' }])
      expect(lost.ownedRow()).toBeNull()
    })
  })

  // A write that throws has an unknown outcome: it may have committed. The recorder
  // keeps every text the row may hold and compares on all of them.
  describe('uncertain writes (a write that threw may have committed)', () => {
    const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

    it('lost-ack-on-checkpoint-keeps-writing: a checkpoint that committed then threw is not supersession', async () => {
      const errSpy = quiet()
      try {
        const { row, save, update } = rowStore(['commit-then-throw'])
        const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
        const { write } = open(recorder)

        await write(delta('A'))
        await settle()
        await write(delta('B'))
        await write(toolCall) // checkpoint of 'AB': commits, then throws
        await settle()
        expect(row.content).toBe('AB')
        await write(delta('C'))
        await write(finishStep)
        await settle()
        await write(delta('D'))
        await write({ type: 'finish', finishReason: 'stop' })
        await recorder.persist()

        expect(row.content).toBe('ABCD')
        expect(recorder.assistantMessageDbId()).toBe(41)
        expect(recorder.ownedRow()).toEqual({ id: 41, text: 'ABCD' })
      } finally {
        errSpy.mockRestore()
      }
    })

    it('checkpoint-while-uncertain-resends: the next checkpoint repeats the uncertain snapshot, then the newer text goes', async () => {
      const errSpy = quiet()
      try {
        const { update, save } = rowStore(['commit-then-throw'])
        const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
        const { write } = open(recorder)

        await write(delta('A'))
        await settle()
        await write(delta('B'))
        await write(toolCall)
        await settle()
        await write(delta('C'))
        await write(finishStep)
        await settle()
        await write(finishStep)
        await settle()
        expect(update.mock.calls).toEqual([
          [41, 'AB', ['A']],
          [41, 'AB', ['A', 'AB']],
          [41, 'ABC', ['AB']],
        ])
      } finally {
        errSpy.mockRestore()
      }
    })

    it('persist-with-uncertain-writes-the-final-text: the final write compares on the uncertain text too and sends the final text', async () => {
      const errSpy = quiet()
      try {
        const { row, save, update } = rowStore(['commit-then-throw'])
        const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
        const { write } = open(recorder)

        await write(delta('A'))
        await settle()
        await write(delta('B'))
        await write(toolCall)
        await settle()
        await write(delta('C'))
        await write({ type: 'finish', finishReason: 'stop' })
        await recorder.persist()

        expect(update.mock.calls).toEqual([[41, 'AB', ['A']], [41, 'ABC', ['A', 'AB']]])
        expect(row.content).toBe('ABC')
        expect(recorder.assistantMessageDbId()).toBe(41)
      } finally {
        errSpy.mockRestore()
      }
    })

    for (const [name, takeOver] of [
      ['uncertain-then-taken-over', (row: { content: string | null }) => { row.content = 'Another turn\'s reply' }],
      ['uncertain-then-deleted', (row: { content: string | null }) => { row.content = null }],
    ] as const) {
      it(`${name}: the next write compares and finds nothing — superseded, no id, no later write`, async () => {
        const errSpy = quiet()
        try {
          const { row, save, update } = rowStore(['commit-then-throw'])
          const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
          const { write } = open(recorder)

          await write(delta('A'))
          await settle()
          await write(delta('B'))
          await write(toolCall) // commits then throws
          await settle()
          takeOver(row)
          const before = row.content

          await write(delta('C'))
          await write(finishStep) // resends 'AB' on ['A','AB'] — matches nothing
          await settle()
          expect(update.mock.calls).toEqual([[41, 'AB', ['A']], [41, 'AB', ['A', 'AB']]])
          expect(recorder.assistantMessageDbId()).toBeNull()
          expect(recorder.ownedRow()).toBeNull()

          await write(delta('D'))
          await write(finishStep)
          await write({ type: 'finish', finishReason: 'stop' })
          await recorder.persist()
          expect(update).toHaveBeenCalledTimes(2)
          expect(save).toHaveBeenCalledOnce()
          expect(row.content).toBe(before)
          expect(recorder.assistantMessageDbId()).toBeNull()
          expect(recorder.ownedRow()).toBeNull()
        } finally {
          errSpy.mockRestore()
        }
      })
    }

    it('final-update-retried-once: a final write that threw without committing is tried once more, comparing on the final text too', async () => {
      const errSpy = quiet()
      try {
        const { row, save, update } = rowStore(['throw'])
        const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
        await run(recorder, [delta('Do'), delta('ne.'), { type: 'finish', finishReason: 'stop' }])
        expect(update.mock.calls).toEqual([[41, 'Done.', ['Do']], [41, 'Done.', ['Do', 'Done.']]])
        expect(row.content).toBe('Done.')
        expect(recorder.assistantMessageDbId()).toBe(41)
      } finally {
        errSpy.mockRestore()
      }
    })

    it('final-update-lost-ack-then-confirmed: the final write committed then threw; the retry confirms it and the id is reported', async () => {
      const errSpy = quiet()
      try {
        const { row, save, update } = rowStore(['commit-then-throw'])
        const onWrite = vi.fn()
        const recorder = createAssistantTurnRecorder({ save, update, onWrite, now: () => 0 })
        await run(recorder, [delta('Do'), delta('ne.'), { type: 'finish', finishReason: 'stop' }])
        expect(row.content).toBe('Done.')
        expect(recorder.assistantMessageDbId()).toBe(41)
        expect(recorder.ownedRow()).toEqual({ id: 41, text: 'Done.' })
        expect(onWrite.mock.calls).toEqual([[{ id: 41, text: 'Do' }], [{ id: 41, text: 'Done.' }]])
      } finally {
        errSpy.mockRestore()
      }
    })

    it('final-update-never-acknowledged: two failed attempts, no id reported, the row is still owned, the stream completes', async () => {
      const errSpy = quiet()
      try {
        const { save, update } = rowStore(['throw', 'throw'])
        const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
        const out = await run(recorder, [delta('Do'), delta('ne.'), { type: 'finish', finishReason: 'stop' }])
        expect(out.map(p => p.type)).toEqual(['text-delta', 'text-delta', 'finish'])
        await expect(recorder.persist()).resolves.toBeUndefined()
        expect(update).toHaveBeenCalledTimes(2)
        expect(recorder.assistantMessageDbId()).toBeNull()
        expect(recorder.ownedRow()).toEqual({ id: 41, text: 'Do' })
        expect(recorder.attemptedText()).toBe('Done.')
        expect(errSpy.mock.calls.some(c => /never acknowledged/.test(String(c[0])))).toBe(true)
      } finally {
        errSpy.mockRestore()
      }
    })

    it('final-unacknowledged-after-take-over: the row was taken over and both final attempts threw — no id', async () => {
      const errSpy = quiet()
      try {
        const { row, save, update } = rowStore(['throw', 'throw'])
        const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
        const { write } = open(recorder)
        await write(delta('Do'))
        await settle()
        row.content = 'Another turn\'s reply'
        await write(delta('ne.'))
        await write({ type: 'finish', finishReason: 'stop' })
        await recorder.persist()
        expect(update).toHaveBeenCalledTimes(2)
        expect(recorder.assistantMessageDbId()).toBeNull()
      } finally {
        errSpy.mockRestore()
      }
    })

    it('confirm-throw-adds-no-duplicate: an unchanged text that throws twice compares on itself alone, both times', async () => {
      const errSpy = quiet()
      try {
        const { save, update } = rowStore(['throw', 'throw'])
        const recorder = createAssistantTurnRecorder({ save, update, now: () => 0 })
        await run(recorder, [delta('Done.'), finishStep, { type: 'finish', finishReason: 'stop' }])
        expect(update.mock.calls).toEqual([[41, 'Done.', ['Done.']], [41, 'Done.', ['Done.']]])
      } finally {
        errSpy.mockRestore()
      }
    })

    it('save-is-not-retried-inside-persist: a save that threw is tried once by the checkpoint and once by persist(), never a third time', async () => {
      const errSpy = quiet()
      try {
        const save = vi.fn(async () => { throw new Error('db down') })
        const recorder = createAssistantTurnRecorder({ save, update: async () => true, now: () => 0 })
        await run(recorder, [delta('Answer'), { type: 'finish', finishReason: 'stop' }])
        await recorder.persist()
        expect(save).toHaveBeenCalledTimes(2)
        expect(recorder.assistantMessageDbId()).toBeNull()
      } finally {
        errSpy.mockRestore()
      }
    })
  })
})
