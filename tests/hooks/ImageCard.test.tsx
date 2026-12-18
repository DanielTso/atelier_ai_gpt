// @vitest-environment jsdom
//
// Keyboard access to a generated-image card (audit 2026-11-12: F11, F7).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/lib/download', () => ({ downloadFile: vi.fn(), imageExt: () => 'webp' }))

import { ImageCard } from '@/components/chat/ImageCard'
import type { GeneratedImageSummary } from '@/types'

afterEach(cleanup)

const image = {
  id: 3, prompt: 'A red sunset over mountains', url: 'https://example.com/a.webp', mediaType: 'image/webp',
} as GeneratedImageSummary

describe('ImageCard', () => {
  it('opens from the keyboard through the prompt button, once', () => {
    const onOpen = vi.fn()
    render(<ImageCard image={image} onOpen={onOpen} onDelete={() => {}} />)
    const open = screen.getByRole('button', { name: 'A red sunset over mountains' })
    open.focus()
    expect(document.activeElement).toBe(open)
    fireEvent.click(open)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledWith(image)
    expect(open.querySelector('button')).toBeNull()
  })

  it('has nothing to open without an image url', () => {
    const onOpen = vi.fn()
    render(<ImageCard image={{ ...image, url: null }} onOpen={onOpen} onDelete={() => {}} />)
    const open = screen.getByRole('button', { name: 'A red sunset over mountains' }) as HTMLButtonElement
    expect(open.disabled).toBe(true)
    fireEvent.click(open)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('reveals the hover-only actions on keyboard focus', () => {
    render(<ImageCard image={image} onOpen={() => {}} onDelete={() => {}} />)
    const del = screen.getByRole('button', { name: 'Delete image' })
    del.focus()
    expect(document.activeElement).toBe(del)
    expect(del.parentElement!.className).toContain('group-has-focus-visible:opacity-100')
  })
})
