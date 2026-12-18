// @vitest-environment jsdom
//
// Page-level proof of audit U1 / Review Focus 1: the real <Home /> wired to the
// real chat sessions, post-turn pipeline and AI SDK client — only the server
// (actions + fetch) is faked. "Leave a chat mid-stream, then send from Home":
// the reply keeps streaming, is never shown on or posted from the next chat, and
// its post-turn steps run for the chat it was sent from.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react'

// ---- server actions -------------------------------------------------------
// Every action resolves to a harmless default unless given a behavior below.
const actionMocks: Record<string, ReturnType<typeof vi.fn>> = {}
const action = (name: string) => (actionMocks[name] ??= vi.fn(async () => undefined))

vi.mock('@/app/actions', () =>
  new Proxy({} as Record<string, unknown>, {
    has: (_t, key) => key !== 'then',
    get: (_t, key) => (typeof key === 'string' && key !== 'then' ? action(key) : undefined),
  }),
)

import { toast } from 'sonner'
import Home from '@/app/page'
import type { Model } from '@/types'

// ---- fetch ----------------------------------------------------------------
type ChatCall = {
  body: { chatId: number | null; messages: Array<{ role: string; parts: Array<{ type: string; text?: string }> }> }
  signal: AbortSignal | undefined
  send: (...chunks: Array<Record<string, unknown>>) => void
  close: () => void
}
let chatCalls: ChatCall[] = []
let otherCalls: Array<{ url: string; body: Record<string, unknown> | null }> = []

const MODEL: Model = {
  name: 'Claude Opus 4.8',
  model: 'claude-opus-4-8',
  provider: 'anthropic',
  family: 'opus',
  capabilities: {
    supportsEffort: true,
    effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    supportsThinking: true,
    supportsImageInput: true,
    supportsStructuredOutputs: true,
  },
  pricing: { inputPerMTok: 15, outputPerMTok: 75, estimated: false },
}

function installFetch() {
  const encoder = new TextEncoder()
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/chat') {
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
      chatCalls.push({
        body: JSON.parse(String(init?.body)),
        signal: init?.signal ?? undefined,
        send: (...chunks) => { for (const c of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`)) },
        close: () => controller.close(),
      })
      return new Response(stream, { status: 200 })
    }
    otherCalls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null })
    if (url.startsWith('/api/models')) {
      return json({ models: [MODEL] })
    }
    if (url.startsWith('/api/artifacts')) return json({ artifacts: [] })
    if (url.startsWith('/api/suggest-followups')) return json({ suggestions: [] })
    return json({})
  }))
}

const turnMeta = (chatId: number, assistantMessageDbId: number | null = null) => ({
  chatId, projectId: null, userMessageDbId: chatId * 100, assistantMessageDbId,
})
const delta = (text: string) => ({ type: 'text-delta', id: 't1', delta: text })
const texts = (call: ChatCall) => call.body.messages.map(m => `${m.role}:${m.parts.filter(p => p.type === 'text').map(p => p.text).join('')}`)

async function sendFromComposer(text: string) {
  const textarea = await screen.findByPlaceholderText(/type a message/i)
  fireEvent.change(textarea, { target: { value: text } })
  const before = chatCalls.length
  await act(async () => { fireEvent.keyDown(textarea, { key: 'Enter' }) })
  await waitFor(() => expect(chatCalls.length).toBe(before + 1))
  return chatCalls[before]
}

beforeEach(() => {
  chatCalls = []
  otherCalls = []
  for (const key of Object.keys(actionMocks)) delete actionMocks[key]
  installFetch()
  // jsdom gaps the page's components touch.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Element.prototype.scrollIntoView ??= () => {}
  window.history.replaceState(null, '', '/')
  localStorage.clear()

  // List loaders return arrays; chats are created with increasing ids.
  for (const name of ['getProjects', 'getAllProjectChats', 'getStandaloneChats', 'getArchivedChats', 'getChatMessages', 'getChatAttachments', 'getProjectChatPreviews']) {
    action(name).mockResolvedValue([])
  }
  action('getProjectFileCounts').mockResolvedValue({})
  action('getSetting').mockResolvedValue(null)
  action('getMessageCount').mockResolvedValue(2)
  action('getChatWithContext').mockResolvedValue({ systemPrompt: null })
  let nextChatId = 1
  action('createStandaloneChat').mockImplementation(async (title: string) => [{ id: nextChatId++, projectId: null, title }])
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Home — a reply left streaming when the user moves on', () => {
  it('stays out of the next chat, is never stopped, and runs its post-turn steps for its own chat', async () => {
    render(<Home />)

    // Chat A (created on first send → id 1). Hold its reply open mid-stream.
    const callA = await sendFromComposer('Question A')
    expect(callA.body.chatId).toBe(1)
    expect(texts(callA)).toEqual(['user:Question A'])
    act(() => callA.send(
      { type: 'start', messageMetadata: turnMeta(1) },
      { type: 'start-step' },
      { type: 'text-start', id: 't1' },
      delta('Answer A so far'),
    ))
    expect(await screen.findByText('Answer A so far')).toBeTruthy()
    // The user's message is embedded as soon as the server reports its row —
    // long before the reply ends.
    await waitFor(() => expect(otherCalls.filter(c => c.url === '/api/embed').map(c => c.body)).toEqual([
      { messageId: 100, chatId: 1, content: 'Question A' },
    ]))

    // Leave mid-stream: sidebar "New chat" → Home. (Exact name: a Recents row
    // titled "New Chat" is a button too.)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New chat' })) })
    await waitFor(() => expect(screen.queryByText('Answer A so far')).toBeNull())
    expect(callA.signal?.aborted).toBe(false)

    // A keeps streaming while the user is on Home.
    act(() => callA.send(delta(', still going')))

    // First message from Home → a new chat (id 2), whose request and transcript
    // contain nothing of chat A.
    const callB = await sendFromComposer('Question B')
    expect(callB.body.chatId).toBe(2)
    expect(texts(callB)).toEqual(['user:Question B'])
    expect(JSON.stringify(callB.body)).not.toContain('Answer A')
    expect(await screen.findByText('Question B')).toBeTruthy()
    expect(screen.queryByText(/Answer A so far/)).toBeNull()

    // A finishes in the background. The client saves no text (the server did);
    // its post-turn steps address chat 1 and the row ids the server reported.
    act(() => {
      callA.send(
        { type: 'text-end', id: 't1' },
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop', messageMetadata: turnMeta(1, 101) },
      )
      callA.close()
    })
    await waitFor(() => expect(action('incrementUsageMessageCount')).toHaveBeenCalledWith(1))
    await waitFor(() => {
      const embeds = otherCalls.filter(c => c.url === '/api/embed').map(c => c.body)
      expect(embeds).toEqual([
        { messageId: 100, chatId: 1, content: 'Question A' },
        { messageId: 101, chatId: 1, content: 'Answer A so far, still going' },
      ])
    })
    // None of the writes the server owns (chat-turn rows, the summary, embedding
    // rows, memory suggestions) is reached through a server action any more. Read
    // from actionMocks so a name nothing asked for is not created by the check.
    for (const routeOnly of ['saveMessage', 'updateChatSummary', 'saveMessageEmbedding', 'createMemorySuggestions']) {
      expect(actionMocks[routeOnly]?.mock.calls ?? [], routeOnly).toEqual([])
    }
    expect(callA.signal?.aborted).toBe(false)

    // …and chat B's screen still shows only chat B.
    expect(screen.queryByText(/Answer A so far/)).toBeNull()
    expect(screen.getByText('Question B')).toBeTruthy()
  })

  it('shows the live reply again when the user comes back to the chat, instead of the DB snapshot', async () => {
    render(<Home />)

    const callA = await sendFromComposer('Question A')
    act(() => callA.send(
      { type: 'start', messageMetadata: turnMeta(1) },
      { type: 'start-step' },
      { type: 'text-start', id: 't1' },
      delta('Answer A so far'),
    ))
    expect(await screen.findByText('Answer A so far')).toBeTruthy()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New chat' })) })
    await waitFor(() => expect(screen.queryByText('Answer A so far')).toBeNull())
    act(() => callA.send(delta(', still going')))

    // Reopen chat A from the sidebar while its turn is in flight. The DB has the
    // user's message but no reply yet — loading that snapshot over the live
    // session would erase the streaming answer.
    action('getChatMessages').mockResolvedValue([{ id: 100, chatId: 1, role: 'user', content: 'Question A', createdAt: new Date() }])
    const loadsBefore = action('getChatMessages').mock.calls.length
    await act(async () => { fireEvent.click(screen.getByText('New Chat')) })
    expect(await screen.findByText('Answer A so far, still going')).toBeTruthy()
    await waitFor(() => expect(action('getChatMessages').mock.calls.length).toBeGreaterThan(loadsBefore))
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(screen.getByText('Answer A so far, still going')).toBeTruthy()

    // It is still the live stream: later chunks keep arriving on screen.
    act(() => {
      callA.send(
        delta('. Done.'),
        { type: 'text-end', id: 't1' },
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop', messageMetadata: turnMeta(1, 101) },
      )
      callA.close()
    })
    expect(await screen.findByText('Answer A so far, still going. Done.')).toBeTruthy()
    expect(chatCalls).toHaveLength(1)
    expect(callA.signal?.aborted).toBe(false)
  })

  it('does not title a still-"New Chat" chat from its partial checkpoint when it is reopened mid-reply', async () => {
    render(<Home />)

    const callA = await sendFromComposer('Question A')
    act(() => callA.send(
      { type: 'start', messageMetadata: turnMeta(1) },
      { type: 'start-step' },
      { type: 'text-start', id: 't1' },
      delta('Answer A so far'),
    ))
    expect(await screen.findByText('Answer A so far')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New chat' })) })
    await waitFor(() => expect(screen.queryByText('Answer A so far')).toBeNull())

    // The DB already holds the reply's streaming checkpoint: a full exchange, but
    // a partial one.
    action('getChatMessages').mockResolvedValue([
      { id: 100, chatId: 1, role: 'user', content: 'Question A', createdAt: new Date() },
      { id: 101, chatId: 1, role: 'assistant', content: 'Answer A so', createdAt: new Date() },
    ])
    const loadsBefore = action('getChatMessages').mock.calls.length
    await act(async () => { fireEvent.click(screen.getByText('New Chat')) })
    expect(await screen.findByText('Answer A so far')).toBeTruthy()
    await waitFor(() => expect(action('getChatMessages').mock.calls.length).toBeGreaterThan(loadsBefore))
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    const titleCalls = () => otherCalls.filter(c => c.url === '/api/generate-title')
    expect(titleCalls()).toEqual([])
    expect(action('updateChatTitle')).not.toHaveBeenCalled()

    // The turn-finish pipeline titles it once the reply has ended.
    action('getChatMessages').mockResolvedValue([
      { id: 100, chatId: 1, role: 'user', content: 'Question A', createdAt: new Date() },
      { id: 101, chatId: 1, role: 'assistant', content: 'Answer A so far. Done.', createdAt: new Date() },
    ])
    act(() => {
      callA.send(
        delta('. Done.'),
        { type: 'text-end', id: 't1' },
        { type: 'finish-step' },
        { type: 'finish', finishReason: 'stop', messageMetadata: turnMeta(1, 101) },
      )
      callA.close()
    })
    await waitFor(() => expect(titleCalls()).toHaveLength(1))
    expect(titleCalls()[0].body?.messages).toEqual([
      { role: 'user', content: 'Question A' },
      { role: 'assistant', content: 'Answer A so far. Done.' },
    ])
  })
})

// Review finding 1 (Phase R): a message sent while an existing chat's history is
// still loading must not go out with a truncated transcript — /api/chat builds
// the model's context from the posted messages only.
describe('Home — a send while the chat history is loading', () => {
  const OLD_CHAT = { id: 7, projectId: null, title: 'Old chat' }
  const HISTORY = [
    { id: 701, chatId: 7, role: 'user', content: 'Earlier question', createdAt: new Date() },
    { id: 702, chatId: 7, role: 'assistant', content: 'Earlier answer', createdAt: new Date() },
  ]
  const REFUSED = "Couldn't load this chat's history — your message was not sent"
  let toastError: ReturnType<typeof vi.spyOn>
  let consoleError: ReturnType<typeof vi.spyOn> | null = null

  beforeEach(() => {
    action('getStandaloneChats').mockResolvedValue([OLD_CHAT])
    toastError = vi.spyOn(toast, 'error')
  })

  afterEach(() => {
    toastError.mockRestore()
    consoleError?.mockRestore()
    consoleError = null
  })

  async function typeDraft(text: string) {
    const textarea = await screen.findByPlaceholderText(/type a message/i)
    fireEvent.change(textarea, { target: { value: text } })
  }

  // Opens the chat and waits for the chat view's composer to replace Home's (the
  // exiting view keeps its last props until its exit animation ends).
  async function openOldChat() {
    const entry = await screen.findByText('Old chat')
    const homeComposer = await screen.findByPlaceholderText(/type a message/i)
    await act(async () => { fireEvent.click(entry) })
    await waitFor(() => expect(screen.getByPlaceholderText(/type a message/i)).not.toBe(homeComposer))
  }

  async function pressEnter() {
    const textarea = await screen.findByPlaceholderText(/type a message/i)
    await act(async () => { fireEvent.keyDown(textarea, { key: 'Enter' }) })
  }

  const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })

  it('send-waits-for-history: holds the send until the history lands, then posts history + the new message', async () => {
    let resolveHistory!: (rows: typeof HISTORY) => void
    action('getChatMessages').mockImplementation(() => new Promise(resolve => { resolveHistory = resolve }))
    render(<Home />)

    await typeDraft('New question')
    await openOldChat()
    await waitFor(() => expect(action('getChatMessages')).toHaveBeenCalledWith(7))
    await pressEnter()
    await settle()
    expect(chatCalls).toHaveLength(0)
    // The draft stays in the composer while the send waits.
    expect((screen.getByPlaceholderText(/type a message/i) as HTMLTextAreaElement).value).toBe('New question')

    await act(async () => { resolveHistory(HISTORY) })
    await waitFor(() => expect(chatCalls).toHaveLength(1))
    expect(chatCalls[0].body.chatId).toBe(7)
    expect(texts(chatCalls[0])).toEqual(['user:Earlier question', 'assistant:Earlier answer', 'user:New question'])
    await settle()
    expect(chatCalls).toHaveLength(1)
    expect(toastError).not.toHaveBeenCalled()
  })

  it('send-refused-after-failed-load: keeps the draft, sends nothing and says so', async () => {
    // The page logs each failed history load; keep the output clean.
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    action('getChatMessages').mockRejectedValue(new Error('db down'))
    render(<Home />)

    await openOldChat()
    expect(await screen.findByText('Failed to load messages.')).toBeTruthy()
    const loadsBefore = action('getChatMessages').mock.calls.length
    await typeDraft('New question')
    await pressEnter()

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(REFUSED))
    // The failed load was retried once before giving up.
    expect(action('getChatMessages').mock.calls.length).toBe(loadsBefore + 1)
    await settle()
    expect(chatCalls).toHaveLength(0)
    expect((screen.getByPlaceholderText(/type a message/i) as HTMLTextAreaElement).value).toBe('New question')
  })

  it('send-after-load-unchanged: once the history has loaded, a send posts history + the new message', async () => {
    action('getChatMessages').mockResolvedValue(HISTORY)
    render(<Home />)

    await openOldChat()
    expect(await screen.findByText('Earlier answer')).toBeTruthy()
    const call = await sendFromComposer('New question')
    expect(call.body.chatId).toBe(7)
    expect(texts(call)).toEqual(['user:Earlier question', 'assistant:Earlier answer', 'user:New question'])
    await settle()
    expect(chatCalls).toHaveLength(1)
    expect(toastError).not.toHaveBeenCalled()
  })
})
