import { describe, it, expect } from 'vitest'
import { chatRequestSchema, embedRequestSchema, memorySuggestRequestSchema, summarizeRequestSchema, webIngestRequestSchema, webMapRequestSchema } from '@/lib/validation'

const baseBody = {
  messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
}

describe('chatRequestSchema — model id shape guard', () => {
  it('accepts a well-shaped unknown/legacy model id (shape validation is not the allow-list)', () => {
    // resolveRequestedModel() is the real gate (registry.byId) — this schema
    // only rejects garbage shapes, so a stale/unknown-but-well-formed id must
    // pass here and fall back further downstream, not 400 at the edge.
    const result = chatRequestSchema.safeParse({ ...baseBody, model: 'claude-mystery-9' })
    expect(result.success).toBe(true)
  })

  it('rejects an empty model string', () => {
    const result = chatRequestSchema.safeParse({ ...baseBody, model: '' })
    expect(result.success).toBe(false)
  })

  it('rejects a model string over 64 characters', () => {
    const result = chatRequestSchema.safeParse({ ...baseBody, model: 'a'.repeat(65) })
    expect(result.success).toBe(false)
  })

  it('accepts a model string at exactly 64 characters', () => {
    const result = chatRequestSchema.safeParse({ ...baseBody, model: 'a'.repeat(64) })
    expect(result.success).toBe(true)
  })

  it('rejects a bad-charset model id (space)', () => {
    const result = chatRequestSchema.safeParse({ ...baseBody, model: 'claude opus' })
    expect(result.success).toBe(false)
  })

  it('rejects a bad-charset model id (underscore)', () => {
    const result = chatRequestSchema.safeParse({ ...baseBody, model: 'claude_opus_4' })
    expect(result.success).toBe(false)
  })

  it('rejects a model id starting with a disallowed character (hyphen)', () => {
    const result = chatRequestSchema.safeParse({ ...baseBody, model: '-claude-opus' })
    expect(result.success).toBe(false)
  })
})

describe('chatRequestSchema — effort enum', () => {
  it('accepts xhigh', () => {
    const result = chatRequestSchema.safeParse({ ...baseBody, effort: 'xhigh' })
    expect(result.success).toBe(true)
  })

  it('still accepts the pre-existing levels', () => {
    for (const level of ['low', 'medium', 'high', 'max']) {
      const result = chatRequestSchema.safeParse({ ...baseBody, effort: level })
      expect(result.success).toBe(true)
    }
  })

  it('rejects an unknown effort level', () => {
    const result = chatRequestSchema.safeParse({ ...baseBody, effort: 'ultra' })
    expect(result.success).toBe(false)
  })
})

// Audit U3 follow-up: /api/embed and /api/memory/suggest take the project from
// the chat's DB row, so a body projectId is no longer part of either request. An
// older client that still sends one validates, and the field is dropped.
describe('embed and memory-suggest bodies carry no projectId', () => {
  const embedBody = { messageId: 1, chatId: 2, content: 'hello' }
  const suggestBody = { chatId: 2, messages: [{ role: 'user', content: 'hi' }] }

  it('accepts a body without projectId', () => {
    expect(embedRequestSchema.safeParse(embedBody).success).toBe(true)
    expect(memorySuggestRequestSchema.safeParse(suggestBody).success).toBe(true)
  })

  it('drops a projectId an older client still sends, whatever its value', () => {
    for (const projectId of [7, null, -1, 'abc']) {
      const embed = embedRequestSchema.safeParse({ ...embedBody, projectId })
      const suggest = memorySuggestRequestSchema.safeParse({ ...suggestBody, projectId })
      expect(embed.success && !('projectId' in embed.data)).toBe(true)
      expect(suggest.success && !('projectId' in suggest.data)).toBe(true)
    }
  })
})

// The routes pass chatId on to getChatWithContext, a server action that refuses a
// non-id with 'Invalid arguments'. A malformed chatId is a 400 at the route, not
// a 500 from inside the action.
describe('route chatIds are positive integers, like the action they reach', () => {
  const bodies = {
    chat: (chatId: unknown) => chatRequestSchema.safeParse({ ...baseBody, chatId }),
    summarize: (chatId: unknown) => summarizeRequestSchema.safeParse({ chatId, cutoffMessageId: 5 }),
    embed: (chatId: unknown) => embedRequestSchema.safeParse({ messageId: 1, chatId, content: 'hello' }),
  }

  it.each(Object.entries(bodies))('%s rejects a negative, zero or fractional chatId', (_name, parse) => {
    for (const chatId of [-1, 0, 1.5]) expect(parse(chatId).success).toBe(false)
  })

  it.each(Object.entries(bodies))('%s accepts a positive integer chatId', (_name, parse) => {
    expect(parse(42).success).toBe(true)
  })

  it('chat still accepts a null or absent chatId', () => {
    expect(bodies.chat(null).success).toBe(true)
    expect(chatRequestSchema.safeParse(baseBody).success).toBe(true)
  })
})

// Prior audit (security low): z.string().url() also accepted file:, javascript:,
// ftp: and data: URLs. The URL only ever goes to Tavily, but there is no reason
// to send it anything but a web page.
describe('web URL schemas accept http(s) only', () => {
  const schemas = [
    ['webIngestRequestSchema', (url: string) => webIngestRequestSchema.safeParse({ url, projectId: 1 })],
    ['webMapRequestSchema', (url: string) => webMapRequestSchema.safeParse({ url })],
  ] as const

  for (const [name, parse] of schemas) {
    it(`${name} accepts http and https`, () => {
      expect(parse('https://example.com/spec').success).toBe(true)
      expect(parse('http://example.com').success).toBe(true)
    })

    it(`${name} refuses other schemes`, () => {
      for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.com/a', 'data:text/html,hi']) {
        expect(parse(url).success).toBe(false)
      }
    })
  }
})
