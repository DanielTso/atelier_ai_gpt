// @vitest-environment jsdom
//
// An attached image whose signed URL has expired fails to load; the list hands
// that URL to onImageError so the page can re-sign it (useAttachmentUrlRefresh).
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { MessagesList, type ChatMessage } from '@/components/chat/MessagesList'

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => cleanup())

describe('MessagesList image load errors', () => {
  it('reports the failing image URL', () => {
    const onImageError = vi.fn()
    const messages = [{
      id: '11', role: 'user', createdAt: new Date(),
      parts: [{ type: 'text', text: 'look' }, { type: 'file', mediaType: 'image/png', url: 'https://storage/signed-a' }],
    }] as unknown as ChatMessage[]
    render(<MessagesList messages={messages} isLoading={false} selectedModel="claude-sonnet-5" onImageError={onImageError} />)

    fireEvent.error(screen.getByAltText('Attached image'))

    expect(onImageError).toHaveBeenCalledExactlyOnceWith('https://storage/signed-a')
  })
})
