// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { UIMessage } from 'ai'

const mockRefresh = vi.fn()
vi.mock('@/app/actions', () => ({ refreshSignedUrls: (...args: unknown[]) => mockRefresh(...args) }))

import { useAttachmentUrlRefresh, rememberAttachmentUrls, clearRememberedAttachmentUrls } from '@/hooks/useAttachmentUrlRefresh'

const HOUR = 60 * 60 * 1000
const CHAT = 7

const imageMessage = (id: string, url: string): UIMessage => ({
  id, role: 'user', parts: [{ type: 'text', text: 'look' }, { type: 'file', mediaType: 'image/png', url }],
})

// A long-open tab: signed attachment URLs expire after 24 h. The hook re-signs
// them by attachment id (refreshSignedUrls) and swaps them into the chat's
// session, on an image load error or when they are close to expiring.
describe('useAttachmentUrlRefresh', () => {
  let session: UIMessage[]
  const updateChatMessages = vi.fn((chatId: number, fn: (prev: UIMessage[]) => UIMessage[]) => {
    if (chatId === CHAT) session = fn(session)
  })
  const isChatBusy = vi.fn(() => false)

  const render = () => renderHook(
    ({ messages }) => useAttachmentUrlRefresh({ chatId: CHAT, messages, isChatBusy, updateChatMessages }),
    { initialProps: { messages: session } },
  )

  beforeEach(() => {
    vi.useFakeTimers()
    clearRememberedAttachmentUrls()
    mockRefresh.mockReset()
    updateChatMessages.mockClear()
    isChatBusy.mockReset()
    isChatBusy.mockReturnValue(false)
    session = [imageMessage('1', 'https://s/old-a')]
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('re-signs a URL close to expiring and swaps it into the session', async () => {
    rememberAttachmentUrls(CHAT, [{ id: 11, url: 'https://s/old-a', expiresAt: Date.now() + 5 * 60 * 1000 }])
    mockRefresh.mockResolvedValue([{ id: 11, url: 'https://s/new-a', expiresAt: Date.now() + 24 * HOUR }])

    render()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })

    expect(mockRefresh).toHaveBeenCalledExactlyOnceWith({ kind: 'attachment', chatId: CHAT, ids: [11] })
    expect(session[0].parts[1]).toEqual({ type: 'file', mediaType: 'image/png', url: 'https://s/new-a' })
  })

  it('leaves URLs that are not close to expiring alone, then refreshes them once they are', async () => {
    rememberAttachmentUrls(CHAT, [{ id: 11, url: 'https://s/old-a', expiresAt: Date.now() + 2 * HOUR }])
    mockRefresh.mockResolvedValue([{ id: 11, url: 'https://s/new-a', expiresAt: Date.now() + 26 * HOUR }])

    render()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(mockRefresh).not.toHaveBeenCalled()

    // Two hours later the periodic check finds it inside the margin.
    await act(async () => { await vi.advanceTimersByTimeAsync(2 * HOUR) })
    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(session[0].parts[1]).toMatchObject({ url: 'https://s/new-a' })
  })

  it('re-signs on an image load error, but only once for a URL it just re-signed', async () => {
    rememberAttachmentUrls(CHAT, [{ id: 11, url: 'https://s/old-a', expiresAt: Date.now() + 20 * HOUR }])
    mockRefresh.mockResolvedValue([{ id: 11, url: 'https://s/new-a', expiresAt: Date.now() + 24 * HOUR }])

    const { result } = render()
    await act(async () => { result.current('https://s/old-a') })
    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(session[0].parts[1]).toMatchObject({ url: 'https://s/new-a' })

    // The fresh URL fails too (the object is gone): no refresh loop.
    await act(async () => { result.current('https://s/new-a') })
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it('ignores URLs it never signed (data URLs, generated tool images) and other chats\' attachments', async () => {
    rememberAttachmentUrls(CHAT + 1, [{ id: 99, url: 'https://s/other-chat', expiresAt: Date.now() - 1 }])
    rememberAttachmentUrls(CHAT, [{ id: 12, url: null, expiresAt: null }])
    session = [imageMessage('1', 'data:image/png;base64,QUJD'), imageMessage('2', 'https://s/other-chat')]

    const { result } = render()
    await act(async () => {
      result.current('data:image/png;base64,QUJD')
      result.current('https://s/unknown')
      result.current('https://s/other-chat')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(mockRefresh).not.toHaveBeenCalled()
  })

  it('does not touch a chat whose reply is streaming, and retries on the next check', async () => {
    rememberAttachmentUrls(CHAT, [{ id: 11, url: 'https://s/old-a', expiresAt: Date.now() + 60 * 1000 }])
    mockRefresh.mockResolvedValue([{ id: 11, url: 'https://s/new-a', expiresAt: Date.now() + 24 * HOUR }])
    isChatBusy.mockReturnValue(true)

    render()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(mockRefresh).not.toHaveBeenCalled()

    isChatBusy.mockReturnValue(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000) })
    expect(mockRefresh).toHaveBeenCalledTimes(1)
    expect(session[0].parts[1]).toMatchObject({ url: 'https://s/new-a' })
  })

  it('keeps the old URL when the refresh fails, and asks again on the next check', async () => {
    rememberAttachmentUrls(CHAT, [{ id: 11, url: 'https://s/old-a', expiresAt: Date.now() + 60 * 1000 }])
    mockRefresh.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([{ id: 11, url: 'https://s/new-a', expiresAt: Date.now() + 24 * HOUR }])

    render()
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(session[0].parts[1]).toMatchObject({ url: 'https://s/old-a' })

    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60 * 1000) })
    expect(mockRefresh).toHaveBeenCalledTimes(2)
    expect(session[0].parts[1]).toMatchObject({ url: 'https://s/new-a' })
  })
})
