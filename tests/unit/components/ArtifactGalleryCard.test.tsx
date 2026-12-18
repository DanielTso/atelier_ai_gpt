// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ArtifactGalleryCard } from '@/components/chat/ArtifactGalleryCard'
import type { ArtifactSummary } from '@/types'

// Polyfill IntersectionObserver for jsdom
beforeEach(() => {
  if (typeof global.IntersectionObserver === 'undefined') {
    class MockIntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    global.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver
  }
})

const art: ArtifactSummary = {
  id: 7, chatId: 3, type: 'pdf', title: 'Quarterly Report', status: 'ready',
  downloadUrl: 'https://signed/x.pdf', createdAt: new Date(), editedAt: new Date(),
  chatTitle: 'Finance chat', projectName: null, format: 'markdown', content: '# Q', version: 2,
}

describe('ArtifactGalleryCard', () => {
  it('shows title, type label and source chip', () => {
    render(<ArtifactGalleryCard artifact={art} onOpen={() => {}} />)
    expect(screen.getByText('Quarterly Report')).toBeTruthy()
    expect(screen.getByText('PDF')).toBeTruthy()
    expect(screen.getByText('Finance chat')).toBeTruthy()
  })

  it('calls onOpen when the card body is clicked', () => {
    const onOpen = vi.fn()
    render(<ArtifactGalleryCard artifact={art} onOpen={onOpen} />)
    fireEvent.click(screen.getByText('Quarterly Report'))
    expect(onOpen).toHaveBeenCalledWith(7)
  })

  // F11: a native button is the card's keyboard entry point (Enter and Space
  // click it); its click bubbles to the card's handler exactly once.
  it('opens from the keyboard through the title button, once', () => {
    const onOpen = vi.fn()
    render(<ArtifactGalleryCard artifact={art} onOpen={onOpen} />)
    const open = screen.getByRole('button', { name: 'Quarterly Report' })
    open.focus()
    expect(document.activeElement).toBe(open)
    fireEvent.click(open)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(open.querySelector('button, a')).toBeNull()
  })

  // F7: the hover-only Download link is revealed by keyboard focus.
  it('reveals the hover-only download link on keyboard focus', () => {
    render(<ArtifactGalleryCard artifact={art} onOpen={() => {}} />)
    const link = screen.getByRole('link', { name: /download/i })
    link.focus()
    expect(document.activeElement).toBe(link)
    expect(link.className).toContain('opacity-0')
    expect(link.className).toContain('focus-visible:opacity-100')
    expect(link.className).toContain('group-has-focus-visible:opacity-100')
  })

  it('source chip click opens the chat and does not open the artifact', () => {
    const onOpen = vi.fn(); const onOpenChat = vi.fn()
    render(<ArtifactGalleryCard artifact={art} onOpen={onOpen} onOpenChat={onOpenChat} />)
    fireEvent.click(screen.getByText('Finance chat'))
    expect(onOpenChat).toHaveBeenCalledWith(3)
    expect(onOpen).not.toHaveBeenCalled()
  })
})
