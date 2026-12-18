// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, waitFor } from '@testing-library/react'

vi.mock('@/app/actions', () => ({ getDocumentChunks: vi.fn(async () => [{ id: 1, chunkIndex: 0, content: 'EXTRACTED BODY TEXT' }]) }))

import { DocumentPreviewDialog } from '@/components/ui/DocumentPreviewDialog'
import { getDocumentChunks } from '@/app/actions'
import type { DocumentSummary } from '@/types'

// jsdom doesn't implement scrollIntoView — stub it so the chunk-target scroll
// behavior can be asserted without throwing.
const scrollIntoViewMock = vi.fn()
Element.prototype.scrollIntoView = scrollIntoViewMock

const pdf: DocumentSummary = {
  id: 1, filename: 'plan.pdf', mimeType: 'application/pdf', fileSize: 10, chunkCount: 1,
  status: 'ready', errorMessage: null, url: 'signed:plan', thumbnailUrl: 'signed:t', extractionMethod: 'vision',
  revision: 1, updatedAt: null, failedPages: null,
}

describe('DocumentPreviewDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDocumentChunks).mockResolvedValue([{ id: 1, chunkIndex: 0, content: 'EXTRACTED BODY TEXT' }])
  })

  // C2 review: a ready document whose embedding stopped early carries a note.
  it('shows a ready document\'s note in the partial banner', async () => {
    const note = 'Embedding stopped early: 12 of 40 chunks are searchable by keyword only until they are re-embedded.'
    render(<DocumentPreviewDialog open document={{ ...pdf, extractionPartial: true, errorMessage: note }} onOpenChange={() => {}} />)
    expect(await screen.findByText(note)).toBeTruthy()
  })

  // Phase E review C5: the note used to replace the pages note when both applied.
  it('shows both a ready document\'s note and its page count in the partial banner', async () => {
    const note = 'Embedding stopped early: 12 of 40 chunks are searchable by keyword only until they are re-embedded.'
    render(<DocumentPreviewDialog open document={{ ...pdf, extractionPartial: true, errorMessage: note, pagesExtracted: 60, pageCount: 80 }} onOpenChange={() => {}} />)
    expect(await screen.findByText(note)).toBeTruthy()
    expect(screen.getByText('Partial extraction — extracted 60 of 80 pages. Some content may be missing.')).toBeTruthy()
  })

  it('shows a Preview tab with the original for a PDF', async () => {
    render(<DocumentPreviewDialog open document={pdf} onOpenChange={() => {}} />)
    expect(await screen.findByRole('tab', { name: /preview/i })).toBeTruthy()
    expect(screen.getByTitle(/plan\.pdf/i)).toBeTruthy() // iframe titled with the filename
  })

  // E1a review: an upload that never reached /process stays 'uploading' with a
  // Storage path, and was still iframed from its signed URL.
  it.each(['uploading', 'processing', 'error'] as const)('does not preview the original of a %s document', async (status) => {
    render(<DocumentPreviewDialog open document={{ ...pdf, status }} onOpenChange={() => {}} />)
    expect(await screen.findByText(/EXTRACTED BODY TEXT/)).toBeTruthy()
    expect(document.querySelector('iframe')).toBeNull()
    expect(screen.queryByRole('tab', { name: /preview/i })).toBeNull()
  })

  // Phase E review A3: the link to the original showed for any status.
  it('links the original of a ready document', async () => {
    render(<DocumentPreviewDialog open document={pdf} onOpenChange={() => {}} />)
    expect((await screen.findByRole('link', { name: /open original/i })).getAttribute('href')).toBe('signed:plan')
  })

  it.each(['uploading', 'processing', 'error'] as const)('does not link the original of a %s document', async (status) => {
    render(<DocumentPreviewDialog open document={{ ...pdf, status }} onOpenChange={() => {}} />)
    expect(await screen.findByText(/EXTRACTED BODY TEXT/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: /open original/i })).toBeNull()
  })

  it('does not show the image of a document that is not ready', async () => {
    render(<DocumentPreviewDialog open document={{ ...pdf, status: 'uploading', mimeType: 'image/png', filename: 'site.png' }} onOpenChange={() => {}} />)
    expect(await screen.findByText(/EXTRACTED BODY TEXT/)).toBeTruthy()
    expect(document.querySelector('img')).toBeNull()
  })

  // F20: the chunk fetch was not cancellable — a slow answer for the document
  // shown before replaced the text of the one shown now.
  it('never shows a previous document\'s text after switching documents', async () => {
    let releaseFirst!: (rows: { id: number; chunkIndex: number; content: string }[]) => void
    vi.mocked(getDocumentChunks)
      .mockImplementationOnce(() => new Promise(r => { releaseFirst = r }))
      .mockResolvedValueOnce([{ id: 2, chunkIndex: 0, content: 'SECOND DOCUMENT TEXT' }])
    const txt = (id: number, filename: string): DocumentSummary => ({ ...pdf, id, filename, mimeType: 'text/plain' })
    const { rerender } = render(<DocumentPreviewDialog open document={txt(1, 'one.txt')} onOpenChange={() => {}} />)
    rerender(<DocumentPreviewDialog open document={txt(2, 'two.txt')} onOpenChange={() => {}} />)
    expect(await screen.findByText('SECOND DOCUMENT TEXT')).toBeTruthy()
    await act(async () => { releaseFirst([{ id: 1, chunkIndex: 0, content: 'FIRST DOCUMENT TEXT' }]) })
    expect(screen.queryByText('FIRST DOCUMENT TEXT')).toBeNull()
    expect(screen.getByText('SECOND DOCUMENT TEXT')).toBeTruthy()
  })

  it('does not fetch the text again when only the document\'s URLs change (a re-signed preview)', async () => {
    const { rerender } = render(<DocumentPreviewDialog open document={pdf} onOpenChange={() => {}} />)
    await screen.findByTitle(/plan\.pdf/i)
    rerender(<DocumentPreviewDialog open document={{ ...pdf, url: 'signed:fresh' }} onOpenChange={() => {}} />)
    expect(screen.getByTitle(/plan\.pdf/i).getAttribute('src')).toBe('signed:fresh')
    expect(getDocumentChunks).toHaveBeenCalledTimes(1)
  })

  it('hides the Preview tab for a non-visual document (text)', async () => {
    const txt = { ...pdf, filename: 'notes.txt', mimeType: 'text/plain', url: 'signed:n' }
    render(<DocumentPreviewDialog open document={txt} onOpenChange={() => {}} />)
    expect(await screen.findByText(/EXTRACTED BODY TEXT/)).toBeTruthy()
    expect(screen.queryByRole('tab', { name: /preview/i })).toBeNull()
  })

  it('has no target: defaults to the Preview tab with a plain iframe src', async () => {
    render(<DocumentPreviewDialog open document={pdf} onOpenChange={() => {}} />)
    const iframe = await screen.findByTitle(/plan\.pdf/i)
    expect(iframe.getAttribute('src')).toBe('signed:plan')
    expect(screen.getByRole('tab', { name: /preview/i }).getAttribute('aria-selected')).toBe('true')
  })

  it('page target: iframe src carries a #page= fragment', async () => {
    render(<DocumentPreviewDialog open document={pdf} onOpenChange={() => {}} target={{ page: 4 }} />)
    const iframe = await screen.findByTitle(/plan\.pdf/i)
    expect(iframe.getAttribute('src')).toBe('signed:plan#page=4')
  })

  it('page target: clamps to the document pageCount when known', async () => {
    const capped = { ...pdf, pageCount: 2 }
    render(<DocumentPreviewDialog open document={capped} onOpenChange={() => {}} target={{ page: 9 }} />)
    const iframe = await screen.findByTitle(/plan\.pdf/i)
    expect(iframe.getAttribute('src')).toBe('signed:plan#page=2')
  })

  it('chunk target: opens on the Extracted-text tab and scrolls to the matching chunk', async () => {
    vi.mocked(getDocumentChunks).mockResolvedValue([
      { id: 10, chunkIndex: 0, content: 'Alpha section text.' },
      { id: 11, chunkIndex: 1, content: 'Beta section with the answer.' },
    ])
    render(<DocumentPreviewDialog open document={pdf} onOpenChange={() => {}} target={{ chunkId: 11 }} />)

    expect(screen.getByRole('tab', { name: /extracted text/i }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByTitle(/plan\.pdf/i)).toBeNull() // preview iframe not rendered while on the text tab

    const target = await screen.findByText(/Beta section with the answer/)
    expect(target.getAttribute('data-chunk-id')).toBe('11')
    // The scroll runs in an effect after the chunks render: findByText can resolve
    // on the commit, before that effect has flushed.
    await waitFor(() => expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: 'start' }))
    expect(scrollIntoViewMock.mock.instances[0]).toBe(target)
  })

  it('chunk target: an unmatched chunk id opens the text tab at the top without erroring', async () => {
    vi.mocked(getDocumentChunks).mockResolvedValue([{ id: 20, chunkIndex: 0, content: 'Only chunk.' }])
    render(<DocumentPreviewDialog open document={pdf} onOpenChange={() => {}} target={{ chunkId: 999 }} />)

    expect(await screen.findByText(/Only chunk/)).toBeTruthy()
    expect(screen.getByRole('tab', { name: /extracted text/i }).getAttribute('aria-selected')).toBe('true')
    // Flush the scroll effect for the rendered chunks first: asserted before it
    // runs, "not called" would hold whatever the effect did.
    await act(async () => {})
    expect(scrollIntoViewMock).not.toHaveBeenCalled()
  })
})
