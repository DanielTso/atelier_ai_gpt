// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'

// Toolbar children are out of scope here (PersonaSelector pulls in the persona store).
vi.mock('@/components/ui/PersonaSelector', () => ({ PersonaSelector: () => null }))
vi.mock('@/components/ui/EffortPill', () => ({ EffortPill: () => null }))
vi.mock('@/components/ui/ModelSelect', () => ({ ModelSelect: () => null }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { ChatInputArea } from '@/components/chat/ChatInputArea'

// /api/embed answers released by the test, by chat id.
let pending: Map<string, (count: number) => void>

beforeEach(() => {
  pending = new Map()
  vi.stubGlobal('fetch', vi.fn((url: string) => new Promise(resolve => {
    pending.set(url, count => resolve(new Response(JSON.stringify({ available: true, provider: 'gemini', embeddingCount: count }), { status: 200 })))
  })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Composer({ chatId }: { chatId: number }) {
  return (
    <ChatInputArea
      input="" onInputChange={() => {}} onFormSubmit={e => e.preventDefault()} onKeyDown={() => {}}
      isLoading={false} activeChatId={chatId} activeProjectId={null}
      systemPrompt={null} onSystemPromptChange={() => {}} onSystemPromptClick={() => {}}
      attachedFiles={[]} onFilesChange={() => {}} attachedImages={[]} onImagesChange={() => {}}
    />
  )
}

describe('ChatInputArea memory status (F20)', () => {
  it('never shows the previous chat\'s count after a switch', async () => {
    const { rerender } = render(<Composer chatId={1} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    rerender(<Composer chatId={2} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    await act(async () => { pending.get('/api/embed?chatId=2')!(22) })
    expect(screen.getByText('22 messages indexed')).toBeTruthy()
    // Chat 1's slow answer lands after the switch.
    await act(async () => { pending.get('/api/embed?chatId=1')!(11) })
    expect(screen.queryByText('11 messages indexed')).toBeNull()
    expect(screen.getByText('22 messages indexed')).toBeTruthy()
  })
})

describe('ChatInputArea message-index badge wording', () => {
  async function renderWithCount(count: number) {
    render(<Composer chatId={1} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    await act(async () => { pending.get('/api/embed?chatId=1')!(count) })
  }

  it('uses the singular for one message', async () => {
    await renderWithCount(1)
    expect(screen.getByText('1 message indexed')).toBeTruthy()
  })

  it('uses the plural for several messages and for none', async () => {
    await renderWithCount(0)
    expect(screen.getByText('0 messages indexed')).toBeTruthy()
  })

  it('explains in the tooltip that Gemini only indexes while the selected model replies', async () => {
    await renderWithCount(5)
    const badge = screen.getByText('5 messages indexed').closest('div')!
    expect(badge.getAttribute('title')).toBe(
      'Past messages are searchable for context. Indexed by Gemini; replies come from the selected model. 5 stored.',
    )
  })

  it('says message search is off, with a settings hint, when embeddings are unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      new Response(JSON.stringify({ available: false, provider: 'gemini', embeddingCount: 0 }), { status: 200 }),
    )))
    render(<Composer chatId={1} />)
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    const badge = screen.getByText('Message search off').closest('div')!
    expect(badge.getAttribute('title')).toBe('Past-message search is off. Add a Gemini API key in Settings.')
  })
})
