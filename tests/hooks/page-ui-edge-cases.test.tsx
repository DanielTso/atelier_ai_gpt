// @vitest-environment jsdom
//
// Page-level proofs for audit task E2 (front-end behaviour lows): the real
// <Home /> with only the server (actions + fetch) faked — same harness as
// page-message-actions.test.tsx.
// - U13: the documents dialog and the project Files rail show one list.
// - U19: a request that was sent but has not started streaming can be stopped.
// - U16: the host chat of a new blank artifact is known to the page.
// - "Also noted": Escape asks before clearing a draft; opening an archived chat
//   from the artifact gallery opens it under its own project.
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest'
import { render, screen, fireEvent, waitFor, act, cleanup, configure, within } from '@testing-library/react'

// The whole <Home /> page renders in these tests; under a full parallel run the default 1000 ms findBy/waitFor timeout can expire.
configure({ asyncUtilTimeout: 5000 })

// ---- server actions -------------------------------------------------------
const actionMocks: Record<string, ReturnType<typeof vi.fn>> = {}
const action = (name: string) => (actionMocks[name] ??= vi.fn(async () => undefined))

vi.mock('@/app/actions', () =>
  new Proxy({} as Record<string, unknown>, {
    has: (_t, key) => key !== 'then',
    get: (_t, key) => (typeof key === 'string' && key !== 'then' ? action(key) : undefined),
  }),
)

// Uploads are the upload hook's business (tested on its own): here an upload
// just makes the file part of the project's document list.
const uploads = vi.hoisted(() => ({ files: [] as string[] }))
vi.mock('@/hooks/useDocumentUpload', () => ({
  useDocumentUpload: () => ({
    upload: async (file: File) => { uploads.files.push(file.name) },
    replace: async () => {},
    uploading: false,
  }),
}))

import Home from '@/app/page'
import type { Model } from '@/types'

// ---- fetch ----------------------------------------------------------------
type ChatCall = {
  body: { chatId: number | null; messages: Array<{ id: string; role: string; parts: Array<{ type: string; text?: string }> }> }
  signal: AbortSignal | undefined
  send: (...chunks: Array<Record<string, unknown>>) => void
  close: () => void
}
let chatCalls: ChatCall[] = []
let otherCalls: string[] = []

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

const docRow = (id: number, filename: string) => ({
  id, filename, mimeType: 'application/pdf', fileSize: 100, chunkCount: 3, status: 'ready', errorMessage: null,
  url: `signed:${filename}`, thumbnailUrl: null, extractionMethod: 'text', pageCount: 2, failedPages: null, revision: 1, updatedAt: null,
})

function installFetch() {
  const encoder = new TextEncoder()
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/api/chat') {
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
      // Like a real fetch: aborting the request (Stop) errors the response body.
      init?.signal?.addEventListener('abort', () => {
        try { controller.error(new DOMException('The operation was aborted.', 'AbortError')) } catch { /* already closed */ }
      })
      chatCalls.push({
        body: JSON.parse(String(init?.body)),
        signal: init?.signal ?? undefined,
        send: (...chunks) => { for (const c of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`)) },
        close: () => controller.close(),
      })
      return new Response(stream, { status: 200 })
    }
    otherCalls.push(url)
    if (url.startsWith('/api/models')) return json({ models: [MODEL] })
    if (url.startsWith('/api/artifacts')) return json({ artifacts: [] })
    if (url.startsWith('/api/documents')) {
      return json({ documents: uploads.files.map((f, i) => docRow(i + 1, f)), capacityBytes: 1000, urlsExpireAt: Date.now() + 3_600_000 })
    }
    if (url.startsWith('/api/suggest-followups')) return json({ suggestions: [] })
    return json({})
  }))
}

const PROJECT = { id: 7, name: 'Tower', memory: '', instructions: '' }
const documentListLoads = () => otherCalls.filter(u => u.startsWith('/api/documents?')).length

beforeAll(() => {
  // Radix DropdownMenu needs these pointer APIs which jsdom does not implement.
  Element.prototype.hasPointerCapture = vi.fn()
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
})

beforeEach(() => {
  chatCalls = []
  otherCalls = []
  uploads.files = []
  for (const key of Object.keys(actionMocks)) delete actionMocks[key]
  installFetch()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Element.prototype.scrollIntoView ??= () => {}
  window.history.replaceState(null, '', '/')
  localStorage.clear()

  for (const name of ['getProjects', 'getAllProjectChats', 'getStandaloneChats', 'getArchivedChats', 'getChatMessages', 'getChatAttachments', 'getProjectChatPreviews', 'getPendingSuggestions', 'getProjectPersonaStats', 'getAllArtifacts']) {
    action(name).mockResolvedValue([])
  }
  action('getProjectFileCounts').mockResolvedValue({})
  action('getProjectDefaults').mockResolvedValue({ defaultPersonaId: null, defaultModel: null })
  action('getSetting').mockResolvedValue(null)
  action('getMessageCount').mockResolvedValue(2)
  action('getChatWithContext').mockResolvedValue({ systemPrompt: null })
  action('getApiKeyStatus').mockResolvedValue({ gemini: false, anthropic: false, tavily: false })
  let nextChatId = 1
  action('createStandaloneChat').mockImplementation(async (title: string) => [{ id: nextChatId++, projectId: null, title }])
  action('createChat').mockImplementation(async (projectId: number, title: string) => [{ id: nextChatId++, projectId, title }])
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const composer = () => screen.findByPlaceholderText(/type a message/i) as Promise<HTMLTextAreaElement>

describe('Home — one document list for the dialog and the rail (U13)', () => {
  it('a file uploaded in the documents dialog shows in the Files rail, with one list load per change', async () => {
    action('getProjects').mockResolvedValue([PROJECT])
    window.history.replaceState(null, '', '/?project=7')
    render(<Home />)
    expect(await screen.findByText('No files yet')).toBeTruthy()
    await waitFor(() => expect(documentListLoads()).toBe(1))

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Upload documents for RAG' })) })
    const dialog = await screen.findByRole('dialog')
    // Opening the dialog shows the list the page already holds (just loaded, so
    // not even refreshed): no second load.
    expect(documentListLoads()).toBe(1)

    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['%PDF-'], 'plan.pdf', { type: 'application/pdf' })] } })
    })

    // The dialog's card and the rail's card: one list, rendered twice.
    await waitFor(() => expect(screen.getAllByText('plan.pdf')).toHaveLength(2))
    expect(within(dialog).getByText('plan.pdf')).toBeTruthy()
    expect(screen.queryByText('No files yet')).toBeNull()
    expect(documentListLoads()).toBe(2)
  })
})

describe('Home — stopping a request before it streams (U19)', () => {
  it('offers Stop while the request is pending, and a stopped send leaves the composer usable', async () => {
    render(<Home />)
    const textarea = await composer()
    fireEvent.change(textarea, { target: { value: 'Pending question' } })
    await act(async () => { fireEvent.keyDown(textarea, { key: 'Enter' }) })
    await waitFor(() => expect(chatCalls).toHaveLength(1))

    // Nothing has streamed yet (no start chunk): the request is still 'submitted'.
    const stop = await screen.findByRole('button', { name: 'Stop response' })
    await act(async () => { fireEvent.click(stop) })

    expect(chatCalls[0].signal?.aborted).toBe(true)
    // The user's message stays; the composer is usable at once.
    expect(await screen.findByText('Pending question')).toBeTruthy()
    const after = await composer()
    await waitFor(() => expect(after.disabled).toBe(false))
    expect(screen.getByRole('button', { name: 'Send message' })).toBeTruthy()

    fireEvent.change(after, { target: { value: 'Second question' } })
    await act(async () => { fireEvent.keyDown(after, { key: 'Enter' }) })
    await waitFor(() => expect(chatCalls).toHaveLength(2))
    expect(chatCalls[1].body.chatId).toBe(1)
    expect(chatCalls[1].body.messages.map(m => m.role)).toEqual(['user', 'user'])
  })

  it('a double click on Send does not stop the request it just sent', async () => {
    render(<Home />)
    const textarea = await composer()
    fireEvent.change(textarea, { target: { value: 'Quick question' } })
    const send = screen.getByRole('button', { name: 'Send message' })
    await act(async () => { fireEvent.click(send) })
    await waitFor(() => expect(chatCalls).toHaveLength(1))
    // The second click of a double click lands on the same spot right away.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /send message|stop response/i })) })
    expect(chatCalls[0].signal?.aborted).toBe(false)
  })
})

describe('Home — Escape in the composer (also noted)', () => {
  it('asks before clearing a draft, and keeps it when the user says no', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    render(<Home />)
    const textarea = await composer()
    fireEvent.change(textarea, { target: { value: 'A long draft' } })
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(confirm).toHaveBeenCalledOnce()
    expect(textarea.value).toBe('A long draft')

    confirm.mockReturnValue(true)
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(textarea.value).toBe('')
  })

  it('does not ask when the composer is empty', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    render(<Home />)
    const textarea = await composer()
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(confirm).not.toHaveBeenCalled()
  })

  // Phase E review D3: Escape cancels an IME composition; it must not also offer
  // to throw the draft away.
  it('ignores an Escape that ends an IME composition', async () => {
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    render(<Home />)
    const textarea = await composer()
    fireEvent.change(textarea, { target: { value: 'にほんご' } })
    fireEvent.keyDown(textarea, { key: 'Escape', isComposing: true })
    expect(confirm).not.toHaveBeenCalled()
    expect(textarea.value).toBe('にほんご')
  })

  it('ignores an Escape that ends an IME composition in the project landing composer too', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    action('getProjects').mockResolvedValue([PROJECT])
    window.history.replaceState(null, '', '/?project=7')
    render(<Home />)
    expect(await screen.findByRole('heading', { name: 'Tower' })).toBeTruthy()
    const textarea = await composer()
    fireEvent.change(textarea, { target: { value: 'にほんご' } })
    fireEvent.keyDown(textarea, { key: 'Escape', isComposing: true })
    expect(confirm).not.toHaveBeenCalled()
    expect(textarea.value).toBe('にほんご')
    // The same composer's plain Escape still asks (this is the landing's handler).
    fireEvent.keyDown(textarea, { key: 'Escape' })
    expect(confirm).toHaveBeenCalledOnce()
  })
})

describe('Home — opening chats from the artifact gallery', () => {
  const artifact = (id: number, chatId: number, title: string) => ({
    id, chatId, type: 'html', title, status: 'ready', downloadUrl: null, createdAt: null,
    format: 'html', content: '<p>x</p>', version: 1, chatTitle: 'Source', projectName: null,
  })

  it('opens an archived quick chat under its own project, not the project left open before (also noted)', async () => {
    action('getProjects').mockResolvedValue([PROJECT])
    action('getArchivedChats').mockResolvedValue([{ id: 9, projectId: null, title: 'Old notes', archived: true }])
    action('getAllArtifacts').mockResolvedValue([artifact(3, 9, 'Site page')])
    window.history.replaceState(null, '', '/?project=7')
    render(<Home />)
    expect(await screen.findByText('No files yet')).toBeTruthy()

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Artifacts' })) })
    await screen.findByText('Site page')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Source' })) })

    await waitFor(() => expect(action('getChatWithContext')).toHaveBeenCalledWith(9))
    expect(await screen.findByText('Old notes')).toBeTruthy()
    // The composer's memory status asks about the chat's own scope (a quick chat).
    await waitFor(() => expect(otherCalls).toContain('/api/embed?chatId=9'))
    expect(otherCalls).not.toContain('/api/embed?projectId=7')
  })

  it('a new blank artifact\'s host chat is known to the page, so its chat opens with its title (U16)', async () => {
    action('getStandaloneChats').mockResolvedValue([{ id: 5, projectId: null, title: 'Existing' }])
    let created = false
    action('getAllArtifacts').mockImplementation(async () => (created ? [artifact(3, 42, 'Untitled HTML artifact')] : []))
    action('createBlankArtifact').mockImplementation(async () => {
      created = true
      return { artifactId: 3, chatId: 42, chat: { id: 42, projectId: null, title: 'Untitled HTML artifact', archived: false } }
    })
    render(<Home />)
    const sidebar = () => document.querySelector('aside') as HTMLElement
    await waitFor(() => expect(within(sidebar()).getByText('Existing')).toBeTruthy())
    await act(async () => { fireEvent.click(within(sidebar()).getByRole('button', { name: 'Artifacts' })) })
    await screen.findByPlaceholderText('Search artifacts...')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /New artifact/ })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'HTML' })) })
    await waitFor(() => expect(action('createBlankArtifact')).toHaveBeenCalled())

    // The host chat is listed (Recents) without a reload. (The new artifact opens
    // in the wide panel, which collapses the sidebar in a narrow window: close it.)
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Close artifact' })) })
    await waitFor(() => expect(within(sidebar()).getByText('Untitled HTML artifact')).toBeTruthy())
    // ...so opening it from the card keeps it open: the stale-id check knows it.
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Source' })) })
    await waitFor(() => expect(action('getChatWithContext')).toHaveBeenCalledWith(42))
    await new Promise(r => setTimeout(r, 100))
    expect(await composer()).toBeTruthy()
    expect(screen.queryByText('Select a Chat')).toBeNull()
    expect(window.location.search).toContain('chat=42')
  })
})
