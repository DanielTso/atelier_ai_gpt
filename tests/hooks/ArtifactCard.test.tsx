// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ArtifactCard } from '@/components/chat/ArtifactCard'
import type { ArtifactSummary } from '@/types'

const a: ArtifactSummary = { id: 1, chatId: 3, type: 'xlsx', title: 'Site Schedule', status: 'ready', downloadUrl: 'signed:x', createdAt: null }

describe('ArtifactCard', () => {
  it('shows the title, type label, and a download link', () => {
    render(<ArtifactCard artifact={a} />)
    expect(screen.getByText('Site Schedule')).toBeTruthy()
    expect(screen.getByText(/XLSX/i)).toBeTruthy()
    const link = screen.getByRole('link', { name: /download/i }) as HTMLAnchorElement
    expect(link.href).toContain('signed:x')
  })

  it('renders without a link when downloadUrl is null', () => {
    render(<ArtifactCard artifact={{ ...a, downloadUrl: null }} />)
    expect(screen.queryByRole('link', { name: /download/i })).toBeNull()
  })

  // F11: an openable card is reachable from the keyboard through a native
  // button (Enter and Space click it), whose click opens the artifact once.
  it('opens from the keyboard through the title button, once', () => {
    const onOpen = vi.fn()
    render(<ArtifactCard artifact={a} onOpen={onOpen} />)
    const open = screen.getByRole('button', { name: 'Site Schedule' })
    open.focus()
    expect(document.activeElement).toBe(open)
    fireEvent.click(open)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledWith(1)
  })

  it('offers no button when the card cannot be opened', () => {
    render(<ArtifactCard artifact={a} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
