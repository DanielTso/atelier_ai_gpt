// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import type { ArtifactSummary } from '@/types'
import { ArtifactPreview } from '@/components/chat/ArtifactPreview'

// The workspace imports server actions; mock them so jsdom doesn't pull in `db`.
const { mockGetVersions, mockRestore } = vi.hoisted(() => ({
  mockGetVersions: vi.fn(async () => [] as unknown[]),
  mockRestore: vi.fn(async () => ({ version: 1 })),
}))
const { mockToastError } = vi.hoisted(() => ({ mockToastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => mockToastError(...a), success: vi.fn() } }))
vi.mock('@/app/actions', () => ({
  getArtifactVersions: (...a: unknown[]) => mockGetVersions(...(a as [])),
  restoreArtifactVersion: (...a: unknown[]) => mockRestore(...(a as [])),
}))

import { ArtifactWorkspace } from '@/components/chat/ArtifactWorkspace'

afterEach(() => { cleanup(); vi.clearAllMocks() })

function artifact(over: Partial<ArtifactSummary> = {}): ArtifactSummary {
  return {
    id: 1, chatId: 1, type: 'docx', title: 'Spec', status: 'ready',
    downloadUrl: 'signed:doc.docx', createdAt: null, format: 'markdown', content: '# Hello', version: 1,
    ...over,
  }
}

describe('ArtifactPreview', () => {
  it('renders markdown source as HTML (approximate)', () => {
    render(<ArtifactPreview artifact={artifact({ content: '# Hello world' })} />)
    expect(screen.getByText('Hello world')).toBeTruthy()
    expect(screen.getByText(/Preview \(approximate\)/)).toBeTruthy()
  })

  it('renders sheets content as a table', () => {
    render(<ArtifactPreview artifact={artifact({ type: 'xlsx', format: 'sheets', content: '[{"name":"Sheet1","rows":[["A","B"],["1","2"]]}]' })} />)
    expect(screen.getByText('A')).toBeTruthy()
    expect(screen.getByText('2')).toBeTruthy()
  })

  // §2.5 low: malformed sheet JSON (a null sheet, a row that is not an array)
  // threw while rendering and took the page to the error screen.
  it('renders malformed sheets content without throwing', () => {
    const content = JSON.stringify([null, 'x', { name: 'S', rows: [['A', 'B'], 'not a row', null, [1, null]] }, { name: 'T', rows: 'nope' }])
    render(<ArtifactPreview artifact={artifact({ type: 'xlsx', format: 'sheets', content })} />)
    expect(screen.getByText('A')).toBeTruthy()
    expect(screen.getByText('1')).toBeTruthy()
    expect(screen.getByText('T')).toBeTruthy()
  })

  it('renders a pdf via the same-origin proxy iframe', () => {
    // PDFs embed through the same-origin proxy (/api/artifacts/:id/raw), not the
    // cross-origin signed URL — browsers block cross-origin PDFs in an iframe.
    const { container } = render(<ArtifactPreview artifact={artifact({ id: 7, type: 'pdf', downloadUrl: 'signed:plan.pdf' })} />)
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe('/api/artifacts/7/raw')
  })
})

describe('ArtifactWorkspace', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })) as never)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows the artifact + download, and closes', () => {
    const onClose = vi.fn()
    render(<ArtifactWorkspace artifact={artifact({ title: 'Quarterly Report', type: 'pptx', version: 2 })} onClose={onClose} onChanged={vi.fn()} />)
    expect(screen.getByText('Quarterly Report')).toBeTruthy()
    expect(screen.getByText(/PPTX · v2/)).toBeTruthy()
    fireEvent.click(screen.getByTitle('Close'))
    expect(onClose).toHaveBeenCalled()
  })

  it('edits source and saves a new version', async () => {
    const onChanged = vi.fn()
    render(<ArtifactWorkspace artifact={artifact()} onClose={vi.fn()} onChanged={onChanged} />)
    fireEvent.click(screen.getByText('Edit'))
    const textarea = screen.getByLabelText('Edit source') as HTMLTextAreaElement
    expect(textarea.value).toBe('# Hello')
    fireEvent.change(textarea, { target: { value: '# Hello v2' } })
    fireEvent.click(screen.getByText('Save version'))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/artifacts/1/edit', expect.objectContaining({ method: 'POST' })))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('regenerates via the instruction box', async () => {
    const onChanged = vi.fn()
    render(<ArtifactWorkspace artifact={artifact()} onClose={vi.fn()} onChanged={onChanged} />)
    fireEvent.change(screen.getByLabelText('Regenerate instruction'), { target: { value: 'make it shorter' } })
    fireEvent.click(screen.getByText('Revise'))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/artifacts/1/regenerate', expect.objectContaining({ method: 'POST' })))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  // IME: Enter that confirms a composition candidate must not send the instruction.
  it('Enter in the instruction box sends, but not while an IME composition is open', async () => {
    render(<ArtifactWorkspace artifact={artifact()} onClose={vi.fn()} onChanged={vi.fn()} />)
    const box = screen.getByLabelText('Regenerate instruction')
    fireEvent.change(box, { target: { value: 'make it shorter' } })
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(fetch).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/artifacts/1/regenerate', expect.objectContaining({ method: 'POST' })))
  })

  it("shows the server's reason when a regenerate is refused (e.g. cut off at the token cap)", async () => {
    const reason = 'The regenerated artifact was cut off because it is too long. Nothing was saved; try a smaller change.'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 422, json: async () => ({ error: reason }) })) as never)
    const onChanged = vi.fn()
    render(<ArtifactWorkspace artifact={artifact()} onClose={vi.fn()} onChanged={onChanged} />)
    fireEvent.change(screen.getByLabelText('Regenerate instruction'), { target: { value: 'rewrite everything' } })
    fireEvent.click(screen.getByText('Revise'))
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(reason))
    expect(onChanged).not.toHaveBeenCalled()
  })

  it("shows the server's reason when a saved edit is refused", async () => {
    const reason = 'Invalid content shape for a xlsx artifact.'
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 422, json: async () => ({ error: reason }) })) as never)
    const onChanged = vi.fn()
    render(<ArtifactWorkspace artifact={artifact()} onClose={vi.fn()} onChanged={onChanged} />)
    fireEvent.click(screen.getByText('Edit'))
    fireEvent.click(screen.getByText('Save version'))
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith(reason))
    expect(onChanged).not.toHaveBeenCalled()
  })

  // U16: a new artifact opens in Edit; after its first save the panel must stay
  // on Preview, not flip back to Edit each time the saved content arrives.
  it('opened in Edit, a saved version lands on Preview and stays there', async () => {
    const onChanged = vi.fn()
    const { rerender } = render(<ArtifactWorkspace artifact={artifact()} initialMode="edit" onClose={vi.fn()} onChanged={onChanged} />)
    fireEvent.change(screen.getByLabelText('Edit source'), { target: { value: '# Hello v2' } })
    fireEvent.click(screen.getByText('Save version'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    // The parent reloads the artifact: new content, new version.
    rerender(<ArtifactWorkspace artifact={artifact({ content: '# Hello v2', version: 2 })} initialMode="edit" onClose={vi.fn()} onChanged={onChanged} />)
    expect(screen.queryByLabelText('Edit source')).toBeNull()
    expect(screen.getByText('Hello v2')).toBeTruthy()
  })

  it('opening another artifact applies the open mode again', () => {
    const { rerender } = render(<ArtifactWorkspace artifact={artifact()} initialMode="edit" onClose={vi.fn()} onChanged={vi.fn()} />)
    fireEvent.click(screen.getByText('Preview'))
    rerender(<ArtifactWorkspace artifact={artifact({ id: 2, content: '# Other' })} initialMode="edit" onClose={vi.fn()} onChanged={vi.fn()} />)
    expect((screen.getByLabelText('Edit source') as HTMLTextAreaElement).value).toBe('# Other')
  })

  // §2.5 low: the version list was loaded once per visit to the tab, so a
  // version made while it is open (a revise, a restore) was missing from it.
  it('reloads the version list when the artifact\'s version changes while it is shown', async () => {
    mockGetVersions.mockResolvedValue([])
    const { rerender } = render(<ArtifactWorkspace artifact={artifact({ version: 1 })} onClose={vi.fn()} onChanged={vi.fn()} />)
    fireEvent.click(screen.getByText('Versions'))
    await waitFor(() => expect(mockGetVersions).toHaveBeenCalledTimes(1))
    rerender(<ArtifactWorkspace artifact={artifact({ version: 2, content: '# Revised' })} onClose={vi.fn()} onChanged={vi.fn()} />)
    await waitFor(() => expect(mockGetVersions).toHaveBeenCalledTimes(2))
  })

  // F13: every pointermove of a drag used to call onWidthChange, i.e. a
  // localStorage write + a same-tab broadcast per move. The panel follows the
  // pointer locally; the width is reported once the drag ends.
  describe('resizing', () => {
    const move = (clientX: number) => act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX })) })
    const handle = () => screen.getByTitle('Drag to resize')
    const panelWidth = (container: HTMLElement) => (container.querySelector('aside') as HTMLElement).style.width

    it('follows the pointer and reports the width once, when the drag ends', () => {
      const onWidthChange = vi.fn()
      const { container } = render(<ArtifactWorkspace artifact={artifact()} width={448} onWidthChange={onWidthChange} onClose={vi.fn()} onChanged={vi.fn()} />)
      fireEvent.pointerDown(handle(), { clientX: 500 })
      for (let x = 499; x >= 400; x--) move(x)
      expect(onWidthChange).not.toHaveBeenCalled()
      expect(panelWidth(container)).toBe('548px')
      act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
      expect(onWidthChange).toHaveBeenCalledExactlyOnceWith(548)
    })

    it('reports the width while a long drag runs, at most every 150 ms', () => {
      vi.useFakeTimers()
      try {
        const onWidthChange = vi.fn()
        render(<ArtifactWorkspace artifact={artifact()} width={448} onWidthChange={onWidthChange} onClose={vi.fn()} onChanged={vi.fn()} />)
        fireEvent.pointerDown(handle(), { clientX: 500 })
        for (let x = 499; x >= 450; x--) { move(x); vi.advanceTimersByTime(10) }
        // 500 ms of moves → a handful of reports, not 50.
        expect(onWidthChange.mock.calls.length).toBeGreaterThan(0)
        expect(onWidthChange.mock.calls.length).toBeLessThanOrEqual(4)
      } finally {
        vi.useRealTimers()
      }
    })

    // §2.5 low: only pointerup ended a drag, so a cancelled pointer (a touch
    // taken over by scrolling, a lost capture) left the drag listening forever.
    it('ends the drag on pointercancel', () => {
      const onWidthChange = vi.fn()
      const { container } = render(<ArtifactWorkspace artifact={artifact()} width={448} onWidthChange={onWidthChange} onClose={vi.fn()} onChanged={vi.fn()} />)
      fireEvent.pointerDown(handle(), { clientX: 500 })
      move(450)
      act(() => { window.dispatchEvent(new MouseEvent('pointercancel')) })
      expect(onWidthChange).toHaveBeenLastCalledWith(498)
      const calls = onWidthChange.mock.calls.length
      move(300)
      expect(onWidthChange).toHaveBeenCalledTimes(calls)
      expect(document.body.style.userSelect).toBe('')
      expect(panelWidth(container)).toBe('448px')
    })
  })

  it('lists versions and restores an older one', async () => {
    mockGetVersions.mockResolvedValueOnce([
      { id: 2, version: 2, type: 'docx', title: 'Spec', format: 'markdown', content: 'b', downloadUrl: 's2', createdAt: null },
      { id: 1, version: 1, type: 'docx', title: 'Spec', format: 'markdown', content: 'a', downloadUrl: 's1', createdAt: null },
    ])
    const onChanged = vi.fn()
    render(<ArtifactWorkspace artifact={artifact({ version: 2 })} onClose={vi.fn()} onChanged={onChanged} />)
    fireEvent.click(screen.getByText('Versions'))
    expect(await screen.findByText('v1')).toBeTruthy()
    fireEvent.click(screen.getByTitle('Restore this version'))
    await waitFor(() => expect(mockRestore).toHaveBeenCalledWith(1, 1))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })
})
