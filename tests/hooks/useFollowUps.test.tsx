// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'
import type { UIMessage } from 'ai'
import { useFollowUps } from '@/hooks/useFollowUps'

const user = (id: string, text: string): UIMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] })
const reply = (id: string, text: string, extra: UIMessage['parts'] = []): UIMessage =>
  ({ id, role: 'assistant', parts: [{ type: 'text', text }, ...extra] })

type Props = { messages: UIMessage[]; status: string; activeChatId: number | null }

// One /api/suggest-followups response per call, released by the test.
let pending: Array<(suggestions: string[]) => void> = []

beforeEach(() => {
  pending = []
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => {
    pending.push(suggestions => resolve({ ok: true, json: async () => ({ suggestions }) }))
  })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function finishTurn(messages: UIMessage[], chatId = 1) {
  const hook = renderHook((p: Props) => useFollowUps(p), {
    initialProps: { messages: messages.slice(0, -1), status: 'streaming', activeChatId: chatId },
  })
  hook.rerender({ messages, status: 'streaming', activeChatId: chatId })
  hook.rerender({ messages, status: 'ready', activeChatId: chatId })
  return hook
}

describe('useFollowUps (U20)', () => {
  it('shows the chips for a finished reply', async () => {
    const messages = [user('u1', 'Q'), reply('a1', 'Answer')]
    const hook = finishTurn(messages)
    await waitFor(() => expect(pending).toHaveLength(1))
    await act(async () => { pending[0](['More?']) })
    expect(hook.result.current.followUps).toEqual(['More?'])
  })

  it('keeps the chips when the finished turn\'s messages are updated after it ends (an image URL swap)', async () => {
    const messages = [user('u1', 'Draw a crane'), reply('a1', 'Here it is', [{ type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,AA' }])]
    const hook = finishTurn(messages)
    await waitFor(() => expect(pending).toHaveLength(1))
    // The turn pipeline swaps the image's data URL for its Storage URL: a new
    // messages array, same reply.
    const swapped = [messages[0], reply('a1', 'Here it is', [{ type: 'file', mediaType: 'image/png', url: 'https://storage/x.png' }])]
    hook.rerender({ messages: swapped, status: 'ready', activeChatId: 1 })
    await act(async () => { pending[0](['Make it bigger']) })
    expect(hook.result.current.followUps).toEqual(['Make it bigger'])
  })

  it('never shows one reply\'s chips under another reply (a regenerate)', async () => {
    const messages = [user('u1', 'Q'), reply('a1', 'First answer')]
    const hook = finishTurn(messages)
    await waitFor(() => expect(pending).toHaveLength(1))
    // The reply is replaced before its chips arrive.
    hook.rerender({ messages: [messages[0], reply('a2', 'Second answer')], status: 'ready', activeChatId: 1 })
    await act(async () => { pending[0](['About the first answer']) })
    expect(hook.result.current.followUps).toEqual([])
  })

  // Phase E review D2: an older reply's request that resolves after a newer one's
  // overwrote the newer chips.
  it('keeps the newest reply\'s chips when an older request resolves after it', async () => {
    const first = [user('u1', 'Q'), reply('a1', 'First answer')]
    const hook = finishTurn(first)
    await waitFor(() => expect(pending).toHaveLength(1))
    const second = [...first, user('u2', 'Q2'), reply('a2', 'Second answer')]
    hook.rerender({ messages: second.slice(0, -1), status: 'streaming', activeChatId: 1 })
    hook.rerender({ messages: second, status: 'streaming', activeChatId: 1 })
    hook.rerender({ messages: second, status: 'ready', activeChatId: 1 })
    await waitFor(() => expect(pending).toHaveLength(2))
    await act(async () => { pending[1](['About the second answer']) })
    await act(async () => { pending[0](['About the first answer']) })
    expect(hook.result.current.followUps).toEqual(['About the second answer'])
  })

  it('never shows one chat\'s chips in another chat', async () => {
    const messages = [user('u1', 'Q'), reply('a1', 'Answer')]
    const hook = finishTurn(messages)
    await waitFor(() => expect(pending).toHaveLength(1))
    hook.rerender({ messages: [user('u9', 'Other'), reply('a9', 'Other answer')], status: 'ready', activeChatId: 2 })
    await act(async () => { pending[0](['For chat 1']) })
    expect(hook.result.current.followUps).toEqual([])
  })
})
