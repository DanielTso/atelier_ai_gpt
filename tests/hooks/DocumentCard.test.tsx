// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { DocumentCard } from '@/components/chat/DocumentCard'
import type { DocumentSummary } from '@/types'

const base: DocumentSummary = {
  id: 1, filename: 'GradingPlan.pdf', mimeType: 'application/pdf', fileSize: 1000,
  chunkCount: 42, status: 'ready', errorMessage: null, revision: 1, updatedAt: null,
  url: 'signed:orig', thumbnailUrl: 'signed:thumb', extractionMethod: 'vision', failedPages: null,
}

describe('DocumentCard', () => {
  it('renders the thumbnail image when thumbnailUrl is present', () => {
    render(<DocumentCard doc={base} onOpen={() => {}} onDelete={() => {}} />)
    const img = screen.getByRole('img', { name: /GradingPlan\.pdf/i }) as HTMLImageElement
    expect(img.src).toContain('signed:thumb')
  })

  it('shows the vision method chip and chunk count when ready', () => {
    render(<DocumentCard doc={base} onOpen={() => {}} onDelete={() => {}} />)
    expect(screen.getByText(/vision/i)).toBeTruthy()
    expect(screen.getByText(/42 chunks/i)).toBeTruthy()
  })

  it('falls back to a file-type tile when no thumbnail', () => {
    render(<DocumentCard doc={{ ...base, thumbnailUrl: null }} onOpen={() => {}} onDelete={() => {}} />)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('PDF')).toBeTruthy()
  })

  it('shows an uploading indicator for uploading status', () => {
    render(<DocumentCard doc={{ ...base, status: 'uploading', thumbnailUrl: null }} onOpen={() => {}} onDelete={() => {}} />)
    expect(screen.getByText(/uploading/i)).toBeTruthy()
  })

  it('calls onOpen when the card is clicked', () => {
    const onOpen = vi.fn()
    render(<DocumentCard doc={base} onOpen={onOpen} onDelete={() => {}} />)
    fireEvent.click(screen.getByText('GradingPlan.pdf'))
    expect(onOpen).toHaveBeenCalledWith(base)
  })

  it('renders an amber Partial badge with a page-count tooltip when extractionPartial', () => {
    render(<DocumentCard doc={{ ...base, extractionPartial: true, pagesExtracted: 60, pageCount: 80 }} onOpen={() => {}} onDelete={() => {}} />)
    const badge = screen.getByText(/partial/i)
    expect(badge).toBeTruthy()
    expect(badge.closest('[title]')?.getAttribute('title')).toBe('Extracted 60 of 80 pages')
  })

  // C2 review: a ready document whose embedding stopped early carries a note.
  it('shows a ready document\'s note as the Partial tooltip', () => {
    const note = 'Embedding stopped early: 12 of 40 chunks are searchable by keyword only until they are re-embedded.'
    render(<DocumentCard doc={{ ...base, extractionPartial: true, errorMessage: note }} onOpen={() => {}} onDelete={() => {}} />)
    expect(screen.getByText(/partial/i).closest('[title]')?.getAttribute('title')).toBe(note)
  })

  it('uses the generic Partial tooltip when page counts are unknown', () => {
    render(<DocumentCard doc={{ ...base, extractionPartial: true }} onOpen={() => {}} onDelete={() => {}} />)
    expect(screen.getByText(/partial/i).closest('[title]')?.getAttribute('title')).toMatch(/some content may be missing/i)
  })

  // C5 review: failedPages also holds pages skipped by the vision cap, which did
  // not "fail" — the tooltip is neutral.
  it('prefers the failed-pages tooltip when failedPages is populated', () => {
    render(<DocumentCard doc={{ ...base, extractionPartial: true, pagesExtracted: 60, pageCount: 80, failedPages: [12, 13, 14, 30] }} onOpen={() => {}} onDelete={() => {}} />)
    const badge = screen.getByText(/partial/i)
    expect(badge.closest('[title]')?.getAttribute('title')).toBe('No vision text for pages 12–14, 30')
  })

  // Phase E review C5: the embedding note used to replace the pages note.
  it('shows both a ready document\'s note and its failed pages in the tooltip', () => {
    const note = 'Embedding stopped early: 12 of 40 chunks are searchable by keyword only until they are re-embedded.'
    render(<DocumentCard doc={{ ...base, extractionPartial: true, errorMessage: note, failedPages: [3, 4] }} onOpen={() => {}} onDelete={() => {}} />)
    expect(screen.getByText(/partial/i).closest('[title]')?.getAttribute('title')).toBe(`${note}\nNo vision text for pages 3–4`)
  })

  it('shows no Partial badge when extractionPartial is falsy', () => {
    render(<DocumentCard doc={base} onOpen={() => {}} onDelete={() => {}} />)
    expect(screen.queryByText(/partial/i)).toBeNull()
  })

  // F11: the card was a click-only div. Its keyboard entry point is a native
  // button (Enter and Space click it; jsdom does not synthesise that, so the
  // click is fired directly) that does not contain the action buttons.
  it('opens from the keyboard through the filename button, once', () => {
    const onOpen = vi.fn()
    render(<DocumentCard doc={base} onOpen={onOpen} onDelete={() => {}} onReplace={() => {}} />)
    const open = screen.getByRole('button', { name: 'GradingPlan.pdf' })
    open.focus()
    expect(document.activeElement).toBe(open)
    fireEvent.click(open)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(open.querySelector('button')).toBeNull()
  })

  // F7: the hover-revealed actions are focusable and revealed by keyboard focus
  // on them or anywhere in the card.
  it('reveals the hover-only actions on keyboard focus', () => {
    const onDelete = vi.fn()
    const onOpen = vi.fn()
    render(<DocumentCard doc={base} onOpen={onOpen} onDelete={onDelete} onReplace={() => {}} />)
    const del = screen.getByRole('button', { name: 'Delete document' })
    del.focus()
    expect(document.activeElement).toBe(del)
    const actions = del.parentElement!
    expect(actions.className).toContain('opacity-0')
    expect(actions.className).toContain('group-has-focus-visible:opacity-100')
    fireEvent.click(del)
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })
})
