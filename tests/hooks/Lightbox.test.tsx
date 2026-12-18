// @vitest-environment jsdom
//
// Lightbox focus and scroll lock (audit 2026-11-12, §2.5 low): focus moves
// into the lightbox and stays there, Escape closes it and focus returns to the
// thumbnail that opened it, and the page behind does not scroll.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { Lightbox } from '@/components/ui/Lightbox'

afterEach(cleanup)

function Harness({ onDownload }: { onDownload?: () => void }) {
  const [url, setUrl] = useState<string | null>(null)
  return (
    <>
      <button type="button" onClick={() => setUrl('https://example.com/a.webp')}>Open image</button>
      <button type="button">Elsewhere</button>
      <Lightbox url={url} onClose={() => setUrl(null)} onDownload={onDownload} />
    </>
  )
}

async function openFromThumbnail() {
  const opener = screen.getByRole('button', { name: 'Open image' })
  opener.focus()
  await act(async () => { fireEvent.click(opener) })
  return opener
}

describe('Lightbox', () => {
  it('is a dialog named "Image preview" with a description', async () => {
    render(<Harness />)
    await openFromThumbnail()
    const dialog = screen.getByRole('dialog', { name: 'Image preview' })
    const describedBy = dialog.getAttribute('aria-describedby')
    expect(describedBy && document.getElementById(describedBy)?.textContent).toBeTruthy()
  })

  it('moves focus into the lightbox and keeps it there', async () => {
    render(<Harness onDownload={vi.fn()} />)
    await openFromThumbnail()
    const dialog = screen.getByRole('dialog', { name: 'Image preview' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    await act(async () => { screen.getByText('Elsewhere').focus() })
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('locks page scroll while open', async () => {
    render(<Harness />)
    expect(document.body.hasAttribute('data-scroll-locked')).toBe(false)
    await openFromThumbnail()
    expect(document.body.hasAttribute('data-scroll-locked')).toBe(true)
  })

  it('Escape closes it and focus returns to the thumbnail', async () => {
    render(<Harness />)
    const opener = await openFromThumbnail()
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(opener))
    await waitFor(() => expect(document.body.hasAttribute('data-scroll-locked')).toBe(false))
  })

  it('a click outside the image closes it; a click on the image does not', async () => {
    render(<Harness />)
    await openFromThumbnail()
    await act(async () => { fireEvent.click(screen.getByAltText('Full size preview')) })
    expect(screen.getByRole('dialog', { name: 'Image preview' })).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('dialog', { name: 'Image preview' })) })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('the download button downloads without closing', async () => {
    const onDownload = vi.fn()
    render(<Harness onDownload={onDownload} />)
    await openFromThumbnail()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Download image' })) })
    expect(onDownload).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: 'Image preview' })).toBeTruthy()
  })
})
