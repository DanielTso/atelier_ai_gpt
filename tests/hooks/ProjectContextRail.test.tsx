// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'

// The rail imports server actions for the suggestions strip; mock them so jsdom
// doesn't pull in the real `db`. Hoisted so the factory can reference the spies.
const { mockGetPending, mockAccept, mockDismiss, mockRefresh, mockChunks } = vi.hoisted(() => ({
  mockGetPending: vi.fn(async () => [] as { id: number; text: string; createdAt: null }[]),
  mockAccept: vi.fn(async () => ({ memory: 'Hub\nNew fact' })),
  mockDismiss: vi.fn(async () => undefined),
  mockRefresh: vi.fn(async () => [] as unknown[]),
  mockChunks: vi.fn(async () => [] as unknown[]),
}))
const { mockToastError, mockToastSuccess } = vi.hoisted(() => ({ mockToastError: vi.fn(), mockToastSuccess: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => mockToastError(...a), success: (...a: unknown[]) => mockToastSuccess(...a) } }))
vi.mock('@/app/actions', () => ({
  getPendingSuggestions: (...a: unknown[]) => mockGetPending(...(a as [])),
  acceptSuggestion: (...a: unknown[]) => mockAccept(...(a as [])),
  dismissSuggestion: (...a: unknown[]) => mockDismiss(...(a as [])),
  refreshSignedUrls: (...a: unknown[]) => mockRefresh(...(a as [])),
  getDocumentChunks: (...a: unknown[]) => mockChunks(...(a as [])),
}))

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ documents: [] }) })) as never)
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks() })

import { ProjectContextRail as Rail } from '@/components/chat/ProjectContextRail'
import { useProjectDocuments } from '@/hooks/useProjectDocuments'
import type { DocumentSummary } from '@/types'

// The rail reads the project's document list from the page's shared store
// (U13); here that store is the real hook over the mocked fetch.
function ProjectContextRail(props: Omit<React.ComponentProps<typeof Rail>, 'docs'>) {
  const docs = useProjectDocuments(props.project.id)
  return <Rail {...props} docs={docs} />
}

const readyDoc = (id: number, filename: string): DocumentSummary => ({
  id, filename, mimeType: 'application/pdf', fileSize: 100, chunkCount: 3,
  status: 'ready', errorMessage: null, url: null, thumbnailUrl: null,
  extractionMethod: 'text', pageCount: 4, failedPages: null, revision: 1, updatedAt: null,
})

function mockDocsFetch(docs: DocumentSummary[]) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ documents: docs }) })) as never)
}

describe('ProjectContextRail', () => {
  it('renders Memory, Instructions, and Files sections', async () => {
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: 'Hub', instructions: 'Terse' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    expect(screen.getByText('Memory')).toBeTruthy()
    expect(screen.getByText('Instructions')).toBeTruthy()
    expect(screen.getByText('Files')).toBeTruthy()
    expect((screen.getByLabelText('Memory') as HTMLTextAreaElement).value).toBe('Hub')
  })

  it('debounce-saves edited memory', async () => {
    vi.useFakeTimers()
    const onSaveContext = vi.fn()
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={onSaveContext} onAddFiles={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Memory'), { target: { value: 'New context' } })
    vi.advanceTimersByTime(700)
    vi.useRealTimers()
    await waitFor(() => expect(onSaveContext).toHaveBeenCalledWith(1, { memory: 'New context' }))
  })

  it('renders the suggestions strip with pending facts', async () => {
    mockGetPending.mockResolvedValueOnce([{ id: 7, text: 'PE is Jane Doe', createdAt: null }])
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: 'Hub', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    expect(await screen.findByText('PE is Jane Doe')).toBeTruthy()
    expect(screen.getByText(/Suggested memories \(1\)/)).toBeTruthy()
  })

  it('accepts a suggestion and updates the Memory textarea', async () => {
    mockGetPending.mockResolvedValueOnce([{ id: 7, text: 'PE is Jane Doe', createdAt: null }])
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: 'Hub', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    fireEvent.click(await screen.findByTitle('Accept'))
    await waitFor(() => expect(mockAccept).toHaveBeenCalledWith(7, undefined))
    await waitFor(() => expect((screen.getByLabelText('Memory') as HTMLTextAreaElement).value).toBe('Hub\nNew fact'))
  })

  it('reports an accepted suggestion to the parent so its project state matches (U6)', async () => {
    mockGetPending.mockResolvedValueOnce([{ id: 7, text: 'PE is Jane Doe', createdAt: null }])
    const onMemoryChanged = vi.fn()
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: 'Hub', instructions: '' }} onSaveContext={vi.fn()} onMemoryChanged={onMemoryChanged} onAddFiles={vi.fn()} />)
    fireEvent.click(await screen.findByTitle('Accept'))
    await waitFor(() => expect(onMemoryChanged).toHaveBeenCalledWith(1, 'Hub\nNew fact'))
  })

  it('shows Saved after a debounced save lands, and a failure when it does not', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let fail = false
    const onSaveContext = vi.fn(async () => { if (fail) throw new Error('db down') })
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={onSaveContext} onAddFiles={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Memory'), { target: { value: 'A' } })
    vi.advanceTimersByTime(700)
    expect(await screen.findByText('Saved')).toBeTruthy()
    fail = true
    fireEvent.change(screen.getByLabelText('Memory'), { target: { value: 'AB' } })
    vi.advanceTimersByTime(700)
    expect(await screen.findByText('Not saved')).toBeTruthy()
    vi.useRealTimers()
  })

  it('an older save landing during the next debounce does not show Saved for the unsent edit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const resolvers: Array<() => void> = []
    const onSaveContext = vi.fn(() => new Promise<void>(r => { resolvers.push(r) }))
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={onSaveContext} onAddFiles={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Memory'), { target: { value: 'A' } })
    vi.advanceTimersByTime(700)
    await waitFor(() => expect(onSaveContext).toHaveBeenCalledTimes(1))
    // A second edit is typed (its save is only scheduled) when the first lands.
    fireEvent.change(screen.getByLabelText('Memory'), { target: { value: 'AB' } })
    await act(async () => { resolvers[0]() })
    expect(screen.queryByText('Saved')).toBeNull()
    vi.advanceTimersByTime(700)
    await waitFor(() => expect(onSaveContext).toHaveBeenCalledTimes(2))
    await act(async () => { resolvers[1]() })
    expect(await screen.findByText('Saved')).toBeTruthy()
    vi.useRealTimers()
  })

  it('announces only the save status, not the whole label row', async () => {
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    const live = document.querySelectorAll('[aria-live]')
    expect(live).toHaveLength(2)
    for (const el of live) expect(el.querySelector('label')).toBeNull()
  })

  it('toasts the server reason when a document delete fails (U12)', async () => {
    const doc = readyDoc(4, 'plan.pdf')
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'DELETE'
      ? new Response(JSON.stringify({ error: 'Document is still processing' }), { status: 409 })
      : new Response(JSON.stringify({ documents: [doc] }), { status: 200 })) as never)
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    await screen.findByText('plan.pdf')
    fireEvent.click(screen.getByTitle('Delete document'))
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('Document is still processing'))
    expect(screen.getByText('plan.pdf')).toBeTruthy()
  })

  it('toasts, not a JSON parse error, when the delete hits an HTML error page', async () => {
    const doc = readyDoc(4, 'plan.pdf')
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'DELETE'
      ? new Response('<html>Bad gateway</html>', { status: 502 })
      : new Response(JSON.stringify({ documents: [doc] }), { status: 200 })) as never)
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    await screen.findByText('plan.pdf')
    fireEvent.click(screen.getByTitle('Delete document'))
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('Failed to delete plan.pdf'))
  })

  // U18: the list's signed URLs live 1 h. Opening a card more than 50 minutes
  // after the list loaded previews a freshly signed URL, not the expiring one.
  it('previews a re-signed URL when the list was signed more than 50 minutes ago', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T09:00:00Z') })
    const doc = { ...readyDoc(4, 'plan.pdf'), url: 'signed:old' }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ documents: [doc], urlsExpireAt: Date.now() + 3_600_000 }), { status: 200 })) as never)
    mockRefresh.mockResolvedValue([{ id: 4, url: 'signed:fresh', thumbnailUrl: null, expiresAt: Date.now() + 2 * 3_600_000 }])
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    await screen.findByText('plan.pdf')
    vi.setSystemTime(new Date('2026-12-17T09:51:00Z'))
    await act(async () => { fireEvent.click(screen.getByText('plan.pdf')) })
    const iframe = await screen.findByTitle('plan.pdf')
    expect(iframe.getAttribute('src')).toBe('signed:fresh')
    expect(mockRefresh).toHaveBeenCalledWith({ kind: 'document', projectId: 1, ids: [4] })
  })

  // F13: a drag wrote the width to localStorage on every pointermove.
  it('saves the rail width once per drag, when it ends', async () => {
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    await screen.findByText('No files yet')
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    try {
      fireEvent.pointerDown(screen.getByTitle(/Drag to resize/), { clientX: 800 })
      for (let x = 799; x >= 760; x--) act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: x })) })
      const widthWrites = () => setItem.mock.calls.filter(([key]) => key === 'project-rail-width')
      expect(widthWrites()).toHaveLength(0)
      expect((document.querySelector('aside') as HTMLElement).style.width).toBe('360px')
      act(() => { window.dispatchEvent(new MouseEvent('pointerup')) })
      expect(widthWrites()).toEqual([['project-rail-width', '360']])
    } finally {
      setItem.mockRestore()
    }
  })

  // The list is shared and outlives the rail (page.tsx holds it). Statuses change
  // on the server and nothing polls, so the rail refreshes it when it opens on a
  // list already loaded — as it did when it fetched its own list on mount.
  it('refreshes an already-loaded list when it opens again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T09:00:00Z') })
    let status: DocumentSummary['status'] = 'processing'
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ documents: [{ ...readyDoc(4, 'plan.pdf'), status }] }), { status: 200 })) as never)
    function Page({ showRail }: { showRail: boolean }) {
      const docs = useProjectDocuments(1)
      return showRail ? <Rail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} docs={docs} onSaveContext={vi.fn()} onAddFiles={vi.fn()} /> : null
    }
    const { rerender } = render(<Page showRail />)
    expect(await screen.findByText('Indexing')).toBeTruthy()
    expect(fetch).toHaveBeenCalledTimes(1)
    status = 'ready'
    rerender(<Page showRail={false} />)
    // Reopened at once, the list is fresh: shown as is.
    rerender(<Page showRail />)
    expect(fetch).toHaveBeenCalledTimes(1)
    rerender(<Page showRail={false} />)
    vi.setSystemTime(new Date('2026-12-17T09:01:00Z'))
    rerender(<Page showRail />)
    expect(await screen.findByText('3 chunks')).toBeTruthy()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('dismisses a suggestion', async () => {
    mockGetPending.mockResolvedValueOnce([{ id: 9, text: 'transient', createdAt: null }])
    render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
    fireEvent.click(await screen.findByTitle('Dismiss'))
    await waitFor(() => expect(mockDismiss).toHaveBeenCalledWith(9))
    await waitFor(() => expect(screen.queryByText('transient')).toBeNull())
  })

  describe('source scoping', () => {
    it('shows no scoping checkboxes without an onExcludedChange handler', async () => {
      mockDocsFetch([readyDoc(1, 'plan.pdf')])
      render(<ProjectContextRail project={{ id: 1, name: 'Drover', memory: '', instructions: '' }} onSaveContext={vi.fn()} onAddFiles={vi.fn()} />)
      await screen.findByText('plan.pdf')
      expect(screen.queryByLabelText(/Include plan\.pdf/)).toBeNull()
    })

    it('unchecking a source adds its id to the excluded list', async () => {
      mockDocsFetch([readyDoc(1, 'plan.pdf'), readyDoc(2, 'spec.pdf')])
      const onExcludedChange = vi.fn()
      render(
        <ProjectContextRail
          project={{ id: 1, name: 'Drover', memory: '', instructions: '' }}
          onSaveContext={vi.fn()} onAddFiles={vi.fn()}
          excludedDocIds={[]} onExcludedChange={onExcludedChange}
        />,
      )
      const cb = await screen.findByLabelText('Include spec.pdf in grounded answers')
      expect((cb as HTMLInputElement).checked).toBe(true)
      fireEvent.click(cb)
      expect(onExcludedChange).toHaveBeenCalledWith([2])
    })

    it('re-checking an excluded source removes its id', async () => {
      mockDocsFetch([readyDoc(1, 'plan.pdf'), readyDoc(2, 'spec.pdf')])
      const onExcludedChange = vi.fn()
      render(
        <ProjectContextRail
          project={{ id: 1, name: 'Drover', memory: '', instructions: '' }}
          onSaveContext={vi.fn()} onAddFiles={vi.fn()}
          excludedDocIds={[2]} onExcludedChange={onExcludedChange}
        />,
      )
      const cb = await screen.findByLabelText('Include spec.pdf in grounded answers')
      expect((cb as HTMLInputElement).checked).toBe(false)
      fireEvent.click(cb)
      expect(onExcludedChange).toHaveBeenCalledWith([])
    })

    it('shows an "N of M sources active" header when any source is excluded', async () => {
      mockDocsFetch([readyDoc(1, 'plan.pdf'), readyDoc(2, 'spec.pdf')])
      render(
        <ProjectContextRail
          project={{ id: 1, name: 'Drover', memory: '', instructions: '' }}
          onSaveContext={vi.fn()} onAddFiles={vi.fn()}
          excludedDocIds={[2]} onExcludedChange={vi.fn()}
        />,
      )
      expect(await screen.findByText('1 of 2 sources active')).toBeTruthy()
    })
  })
})
