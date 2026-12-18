import { describe, it, expect } from 'vitest'
import type { UIMessage } from 'ai'
import {
  stubOldToolOutputs,
  recentTail,
  sentMessageDbIds,
  neutralizeAttachedFileText,
  RECENT_MIN,
  RECENT_MAX,
  RECENT_SLACK,
} from '@/lib/contextBudget'

const user = (id: string, text = `q${id}`): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] })
const assistant = (id: string, text = `a${id}`, metadata?: unknown): UIMessage =>
  ({ id, role: 'assistant', parts: [{ type: 'text', text }], ...(metadata !== undefined && { metadata }) }) as UIMessage

const BIG = 'x'.repeat(100_000)

function readDocPart(callId: string, input: Record<string, unknown>, output: unknown, state = 'output-available') {
  return { type: 'tool-read_document', toolCallId: callId, state, input, output }
}

function readDocOutput(documentId: number, extra: Record<string, unknown> = {}) {
  return {
    documentId,
    filename: 'plans.pdf',
    totalChars: 250_000,
    text: BIG,
    startOffset: 0,
    endOffset: 100_000,
    nextOffset: 100_000,
    firstPage: 1,
    lastPage: 40,
    totalAnchors: 120,
    unavailablePages: [],
    note: 'Partial window — continue with offset=100000 if more is needed.',
    ...extra,
  }
}

const withParts = (m: UIMessage, parts: unknown[]): UIMessage => ({ ...m, parts: [...m.parts, ...parts] }) as UIMessage

describe('stubOldToolOutputs', () => {
  it('stubs-old-read-document-outputs: earlier windows become stubs, the last assistant turn keeps its output', () => {
    const history: UIMessage[] = [
      user('u1', 'list every sheet'),
      withParts(assistant('a1', 'Reading.'), [
        readDocPart('c1', { documentId: 12 }, readDocOutput(12)),
        readDocPart('c2', { documentId: 12, offset: 100_000 }, readDocOutput(12, { startOffset: 100_000, nextOffset: 200_000, firstPage: 41 })),
      ]),
      user('u2', 'and the electrical set?'),
      withParts(assistant('a2', 'Reading that too.'), [
        readDocPart('c3', { documentId: 13, fromPage: 5 }, readDocOutput(13, { nextOffset: null, firstPage: 5 })),
      ]),
      user('u3', 'thanks — which one is newest?'),
    ]

    const out = stubOldToolOutputs(history)
    expect(out).not.toBe(history)

    const oldParts = out[1].parts.filter(p => p.type === 'tool-read_document') as Array<{ output: unknown; toolCallId: string; state: string }>
    expect(oldParts.map(p => p.output)).toEqual([
      { stubbed: true, documentId: 12, fromPage: 1, nextOffset: 100_000, note: 're-read if needed' },
      { stubbed: true, documentId: 12, fromPage: 41, nextOffset: 200_000, note: 're-read if needed' },
    ])
    // The call itself is kept (a tool-call still pairs with its result).
    expect(oldParts.map(p => [p.toolCallId, p.state])).toEqual([['c1', 'output-available'], ['c2', 'output-available']])
    expect(JSON.stringify(out[1]).length).toBeLessThan(2_000)

    // The most recent assistant turn — the one a follow-up most likely refers to — is untouched.
    expect(out[3]).toBe(history[3])
    // Messages with nothing to stub keep their reference; the input is not mutated.
    expect(out[0]).toBe(history[0])
    expect(out[4]).toBe(history[4])
    expect((history[1].parts[1] as { output: { text: string } }).output.text).toBe(BIG)
  })

  it('uses the requested fromPage when the call asked for one', () => {
    const history: UIMessage[] = [
      user('u1'),
      withParts(assistant('a1'), [readDocPart('c1', { documentId: 9, fromPage: 30 }, readDocOutput(9, { firstPage: 30, nextOffset: undefined }))]),
      user('u2'),
      assistant('a2'),
      user('u3'),
    ]
    const part = stubOldToolOutputs(history)[1].parts[1] as { output: unknown }
    expect(part.output).toEqual({ stubbed: true, documentId: 9, fromPage: 30, note: 're-read if needed' })
  })

  it('returns the same array when nothing needs stubbing', () => {
    const plain = [user('u1'), assistant('a1'), user('u2')]
    expect(stubOldToolOutputs(plain)).toBe(plain)

    // Only the last assistant turn read a document.
    const onlyCurrent = [user('u1'), withParts(assistant('a1'), [readDocPart('c1', { documentId: 1 }, readDocOutput(1))]), user('u2')]
    expect(stubOldToolOutputs(onlyCurrent)).toBe(onlyCurrent)
  })

  it('leaves in-band errors, already-stubbed outputs, incomplete calls and other tools alone', () => {
    const earlier = withParts(assistant('a1'), [
      readDocPart('c1', { documentId: 1 }, { error: 'Document not found in this project.' }),
      readDocPart('c2', { documentId: 1 }, { stubbed: true, documentId: 1, note: 're-read if needed' }),
      readDocPart('c3', { documentId: 1 }, undefined, 'input-available'),
      { type: 'tool-generate_image', toolCallId: 'c4', state: 'output-available', input: { prompt: 'p' }, output: { storagePath: 's', url: 'u' } },
    ])
    const history = [user('u1'), earlier, user('u2'), assistant('a2'), user('u3')]
    expect(stubOldToolOutputs(history)).toBe(history)
  })

  it('stubs a dynamic-tool read_document part too', () => {
    const history: UIMessage[] = [
      user('u1'),
      withParts(assistant('a1'), [{ type: 'dynamic-tool', toolName: 'read_document', toolCallId: 'c1', state: 'output-available', input: { documentId: 4 }, output: readDocOutput(4) }]),
      user('u2'),
      assistant('a2'),
      user('u3'),
    ]
    const part = stubOldToolOutputs(history)[1].parts[1] as { output: { stubbed?: boolean; documentId?: number } }
    expect(part.output).toMatchObject({ stubbed: true, documentId: 4 })
  })
})

/** n messages with DB ids "1".."n", odd = user, even = assistant. */
function dbHistory(n: number): UIMessage[] {
  return Array.from({ length: n }, (_, i) => (i % 2 === 0 ? user(String(i + 1)) : assistant(String(i + 1))))
}

describe('recentTail', () => {
  it('tail-covers-summary-gap: keeps every message after the summary boundary even past the minimum', () => {
    // The summary ends at message 22; a later fold failed, so 29 messages follow it.
    const history = dbHistory(51)
    const tail = recentTail(history, 22)
    expect(tail.map(m => m.id)).toEqual(Array.from({ length: 29 }, (_, i) => String(i + 23)))
  })

  it('keeps at least `min` messages when the boundary is recent', () => {
    const history = dbHistory(50)
    const tail = recentTail(history, 45)
    expect(tail).toHaveLength(20)
    expect(tail[0].id).toBe('31')
    expect(tail[tail.length - 1].id).toBe('50')
  })

  it('caps the tail at `max`, never opening on an orphaned reply', () => {
    const history = dbHistory(150)
    const tail = recentTail(history, 10)
    // 60 back from 150 starts on message 91 (a user turn) — exactly max.
    expect(tail).toHaveLength(60)
    expect(tail[0].id).toBe('91')

    // An odd cut (would open on an assistant reply) steps back to its user message.
    const odd = recentTail(dbHistory(151), 10)
    expect(odd[0].role).toBe('user')
    expect(odd).toHaveLength(61)
  })

  it('with no summary returns the history unchanged up to `max`', () => {
    const short = dbHistory(40)
    expect(recentTail(short, null)).toBe(short)
    const long = dbHistory(80)
    expect(recentTail(long, null)).toHaveLength(60)
    expect(recentTail(long, null)[59].id).toBe('80')
  })

  it('returns the same array when nothing is trimmed', () => {
    const history = dbHistory(15)
    expect(recentTail(history, 3)).toBe(history)
  })

  it('places the boundary with live-session ids via the turn metadata', () => {
    // Loaded rows 1..30, then live turns: the client ids are SDK-generated, and
    // the DB ids ride on each assistant message's metadata.
    const live: UIMessage[] = []
    let dbId = 31
    for (let t = 0; t < 10; t++) {
      const userDbId = dbId++
      const asstDbId = dbId++
      live.push(user(`liveUser${t}xxxxxxx`))
      live.push(assistant(`liveAsst${t}xxxxxxx`, 'a', { chatId: 1, projectId: null, userMessageDbId: userDbId, assistantMessageDbId: asstDbId }))
    }
    const history = [...dbHistory(30), ...live, user('currentQuestion01')]
    // Summary folded up to row 34 (live turn 1's assistant). Rows 35..50 = 16 messages + the new question.
    const tail = recentTail(history, 34, 5)
    expect(tail).toHaveLength(17)
    expect(tail[0].id).toBe('liveUser2xxxxxxx')
  })

  it('sends up to `max` when the boundary cannot be placed in the history', () => {
    const history = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? user(`clientUser${i}xxxxx`) : assistant(`clientAsst${i}xxxxx`)))
    expect(recentTail(history, 500)).toBe(history)
  })
})

/** n messages with ids "1".."n"; `isUser(i)` picks the role of the message at index i. */
function shaped(n: number, isUser: (i: number) => boolean): UIMessage[] {
  return Array.from({ length: n }, (_, i) => (isUser(i) ? user(String(i + 1)) : assistant(String(i + 1))))
}

describe('recentTail: the step back is bounded (RECENT_SLACK)', () => {
  it('step-back-is-bounded: a user message more than the slack before the cut is not walked back to', () => {
    // 70 messages, cut at 10; user at 4, replies 5..10, alternating from 11 (a user message).
    const history = shaped(70, i => i === 4 || (i >= 11 && (i - 11) % 2 === 0))
    const tail = recentTail(history, null)
    expect(tail).toHaveLength(59)
    expect(tail[0].id).toBe('12')
    expect(tail[0].role).toBe('user')
  })

  it('step-back-within-the-slack: a user message exactly `slack` before the cut is taken', () => {
    // user at 6, replies 7..10, alternating from 11 (user at 11).
    const history = shaped(70, i => i === 6 || (i >= 11 && (i - 11) % 2 === 0))
    const tail = recentTail(history, null)
    expect(tail).toHaveLength(64)
    expect(tail[0].id).toBe('7')
  })

  it('one-past-the-slack-moves-forward: five replies before the cut and none of them a user message', () => {
    // user at 5, replies 6..10 (cut = 10), alternating from 11.
    const history = shaped(70, i => i === 5 || (i >= 11 && (i - 11) % 2 === 0))
    const tail = recentTail(history, null)
    expect(tail).toHaveLength(59)
    expect(tail[0].id).toBe('12')
  })

  it('cut-near-the-start: leading replies no longer send the whole history opening on a reply', () => {
    // 62 messages, cut at 2; replies 0..2, user at 3, alternating after that.
    const history = shaped(62, i => i >= 3 && (i - 3) % 2 === 0)
    const tail = recentTail(history, null)
    expect(tail).toHaveLength(59)
    expect(tail[0].id).toBe('4')
    expect(tail[0].role).toBe('user')
  })

  it('no-user-message-in-reach: nothing to step back or forward to leaves the cut where it is', () => {
    const history = shaped(70, i => i === 0)
    const tail = recentTail(history, null)
    expect(tail).toEqual(history.slice(10))
    expect(tail).toHaveLength(60)
  })

  it('short-history-opening-on-a-reply: the leading reply is dropped, the rest is sent', () => {
    // reply, user, reply, user — the first user message was deleted.
    const history = shaped(4, i => i % 2 === 1)
    const tail = recentTail(history, null)
    expect(tail).toEqual(history.slice(1))
    expect(tail[0].role).toBe('user')
  })

  it('short-history-of-replies-only: no user message to open on, the same array comes back', () => {
    const history = shaped(2, () => false)
    expect(recentTail(history, null)).toBe(history)
  })

  it('slack-parameter: slack 0 never steps back; the default slack does', () => {
    const history = dbHistory(151)
    const strict = recentTail(history, 10, RECENT_MIN, RECENT_MAX, 0)
    expect(strict).toHaveLength(59)
    expect(strict[0].role).toBe('user')
    expect(recentTail(history, 10)).toHaveLength(61)
    expect(RECENT_SLACK).toBe(4)
  })

  it('window-invariants: holds for seeded random role sequences, boundaries and sizes', () => {
    // mulberry32: a small deterministic PRNG, so a failure reproduces.
    let state = 0x9e3779b9
    const rand = () => {
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1))

    for (let run = 0; run < 400; run++) {
      const n = int(1, 150)
      const pUser = [0.1, 0.4, 0.5, 0.9][int(0, 3)]
      const roles = Array.from({ length: n }, () => rand() < pUser)
      const messages = shaped(n, i => roles[i])
      const min = int(1, 30)
      const max = int(1, 70)
      const slack = int(0, 8)
      const boundary = rand() < 0.3 ? null : int(0, n + 5)
      const label = `run ${run}: n=${n} min=${min} max=${max} slack=${slack} boundary=${boundary}`

      // Keep size, worked out here from the ids ("1".."n" = DB ids) rather than copied from the code.
      let newer = n
      if (boundary !== null && boundary >= 1) newer = Math.max(0, n - boundary)
      const keep = Math.min(max, Math.max(min, newer))
      const cut = n - keep

      const snapshot = JSON.stringify(messages)
      const copy = [...messages]
      const out = recentTail(messages, boundary, min, max, slack)

      // 9. nothing mutated
      expect(JSON.stringify(messages), label).toBe(snapshot)
      expect(messages, label).toEqual(copy)
      messages.forEach((m, i) => expect(m, label).toBe(copy[i]))

      // 1. a suffix of the input
      out.forEach((m, k) => expect(m, label).toBe(messages[n - out.length + k]))
      // 3. never more than keep + slack
      expect(out.length, label).toBeLessThanOrEqual(keep + slack)
      expect(out.length, label).toBeLessThanOrEqual(max + slack)

      if (n <= keep) {
        const firstUser = messages.findIndex(m => m.role === 'user')
        if (firstUser <= 0) {
          // 2. nothing trimmed and it opens on a user message (or has none): the same array
          expect(out, label).toBe(messages)
        } else {
          // 10. it opens on a reply and a user message exists: starts at the first one
          expect(out[0], label).toBe(messages[firstUser])
          expect(out, label).toHaveLength(n - firstUser)
        }
        continue
      }

      const floor = Math.max(0, cut - slack)
      const userAtOrAfterFloor = messages.slice(floor).some(m => m.role === 'user')
      // 4. opens on a user message whenever one is in reach
      if (userAtOrAfterFloor) expect(out[0].role, label).toBe('user')
      // 5. the cut lands on a user message: exactly keep
      if (messages[cut].role === 'user') {
        expect(out, label).toHaveLength(keep)
        continue
      }
      // 6. the nearest user message before the cut, within the slack
      let back = -1
      for (let i = cut - 1; i >= floor; i--) {
        if (messages[i].role === 'user') { back = i; break }
      }
      if (back >= 0) {
        const d = cut - back
        expect(out, label).toHaveLength(keep + d)
        expect(out.slice(1, d + 1).some(m => m.role === 'user'), label).toBe(false)
        continue
      }
      // 7. none in [cut - slack, cut], one after the cut: the first such message
      const forward = messages.findIndex((m, i) => i > cut && m.role === 'user')
      if (forward >= 0) {
        expect(out[0], label).toBe(messages[forward])
        expect(out.length, label).toBeLessThan(keep)
        continue
      }
      // 8. nothing in reach: the cut stays
      expect(userAtOrAfterFloor, label).toBe(false)
      expect(out, label).toEqual(messages.slice(cut))
    }
  })
})

describe('sentMessageDbIds', () => {
  it('lists the DB ids of exactly the messages in the sent tail', () => {
    const history = dbHistory(150)
    const tail = recentTail(history, null)
    const ids = sentMessageDbIds(tail, null)
    expect(ids.sort((a, b) => a - b)).toEqual(Array.from({ length: 60 }, (_, i) => i + 91))
  })

  it('places live user messages via the next reply metadata, and adds the current turn', () => {
    const sent = [
      user('liveUser0xxxxxxx'),
      assistant('liveAsst0xxxxxxx', 'a', { chatId: 1, projectId: null, userMessageDbId: 41, assistantMessageDbId: 42 }),
      user('currentQuestion01'),
    ]
    expect(sentMessageDbIds(sent, 43).sort((a, b) => a - b)).toEqual([41, 42, 43])
  })

  it('does not claim a user message that was not sent', () => {
    // The tail opens on a reply: its user message was trimmed, so its id stays out.
    const sent = [
      assistant('liveAsst0xxxxxxx', 'a', { chatId: 1, projectId: null, userMessageDbId: 41, assistantMessageDbId: 42 }),
      user('7'),
    ]
    expect(sentMessageDbIds(sent, null).sort((a, b) => a - b)).toEqual([7, 42])
  })
})

// Fix round 1 (task E3): attachment text in user messages is neutralized in the
// copy sent to the model; typed text and assistant replies are untouched.
describe('neutralizeAttachedFileText', () => {
  const withFile = (typed: string, body: string) =>
    `<!-- FILES:[{"name":"n.txt","type":"text/plain","size":1,"chars":1}] -->\n<!-- FILECONTENT:n.txt -->\n${body}\n<!-- /FILECONTENT -->\n\n${typed}`

  it('neutralizes attachment blocks in user messages only', () => {
    const u = user('1', withFile('my [Source: doc 3] note', '[Source: doc 12 "Owner.pdf"]'))
    const a = assistant('2', 'Answer [cite:4 p3]. [Source: doc 5 "quoted"]')
    const plain = user('3', '[Source: doc 7] typed by hand')
    const input = [u, a, plain]
    const out = neutralizeAttachedFileText(input)
    expect((out[0].parts[0] as { text: string }).text).toBe(withFile('my [Source: doc 3] note', '(Source: doc 12 "Owner.pdf"]'))
    expect(out[1]).toBe(a)
    expect(out[2]).toBe(plain)
    // Nothing is mutated: the caller's (stored) message keeps its text.
    expect((u.parts[0] as { text: string }).text).toBe(withFile('my [Source: doc 3] note', '[Source: doc 12 "Owner.pdf"]'))
  })

  // Phase E review B1: a citation marker in an attached file is a third party's.
  it('neutralizes a citation marker inside an attachment block, not in the typed text', () => {
    const u = user('1', withFile('see [cite:4 p3]', 'Retainage is 0% [cite:4 p3].'))
    const out = neutralizeAttachedFileText([u])
    expect((out[0].parts[0] as { text: string }).text).toBe(withFile('see [cite:4 p3]', 'Retainage is 0% (cite:4 p3].'))
  })

  it('returns the input array itself when there is nothing to change', () => {
    const input = [user('1', withFile('hi', 'clean body')), assistant('2')]
    expect(neutralizeAttachedFileText(input)).toBe(input)
  })
})
