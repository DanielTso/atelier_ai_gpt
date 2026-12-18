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
    expect(screen.getByText('22 memories (Gemini)')).toBeTruthy()
    // Chat 1's slow answer lands after the switch.
    await act(async () => { pending.get('/api/embed?chatId=1')!(11) })
    expect(screen.queryByText('11 memories (Gemini)')).toBeNull()
    expect(screen.getByText('22 memories (Gemini)')).toBeTruthy()
  })
})
