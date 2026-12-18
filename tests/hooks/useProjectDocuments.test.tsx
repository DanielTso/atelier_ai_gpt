// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, act, cleanup, waitFor } from '@testing-library/react'
import type { DocumentSummary } from '@/types'

const { mockRefresh } = vi.hoisted(() => ({ mockRefresh: vi.fn() }))
vi.mock('@/app/actions', () => ({ refreshSignedUrls: (...a: unknown[]) => mockRefresh(...a) }))

import { useProjectDocuments } from '@/hooks/useProjectDocuments'

const HOUR = 3_600_000
const T0 = new Date('2026-12-17T09:00:00Z').getTime()

const doc = (id: number, url: string | null = `signed:${id}`): DocumentSummary => ({
  id, filename: `d${id}.pdf`, mimeType: 'application/pdf', fileSize: 10, chunkCount: 1, status: 'ready',
  errorMessage: null, url, thumbnailUrl: url ? `${url}:thumb` : null, extractionMethod: 'text', failedPages: null, revision: 1, updatedAt: null,
})

let listCalls: Array<{ url: string; signal: AbortSignal | undefined }> = []
let respond: (url: string) => unknown

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 })
  listCalls = []
  respond = () => ({ documents: [doc(1), doc(2)], urlsExpireAt: Date.now() + HOUR, capacityBytes: 1000 })
  mockRefresh.mockReset()
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    listCalls.push({ url, signal: init?.signal ?? undefined })
    return { ok: true, json: async () => respond(url) }
  }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

async function loaded(projectId = 3) {
  const hook = renderHook(({ pid }) => useProjectDocuments(pid), { initialProps: { pid: projectId as number | null } })
  await waitFor(() => expect(hook.result.current.loading).toBe(false))
  return hook
}

describe('useProjectDocuments — the shared list (U13)', () => {
  it('loads the project\'s list once, with the server\'s capacity', async () => {
    const hook = await loaded()
    expect(hook.result.current.documents.map(d => d.id)).toEqual([1, 2])
    expect(hook.result.current.capacityBytes).toBe(1000)
    expect(listCalls.map(c => c.url)).toEqual(['/api/documents?projectId=3'])
  })

  it('a reload aborts the one in flight, and only the newest result is shown', async () => {
    const hook = await loaded()
    const releases: Array<() => void> = []
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => new Promise(resolve => {
      listCalls.push({ url, signal: init?.signal ?? undefined })
      const n = releases.length + 1
      releases.push(() => resolve({ ok: true, json: async () => ({ documents: [doc(10 * n)], urlsExpireAt: Date.now() + HOUR }) }))
    })))
    let first!: Promise<void>
    let second!: Promise<void>
    act(() => { first = hook.result.current.reload(); second = hook.result.current.reload() })
    expect(listCalls.at(-2)!.signal?.aborted).toBe(true)
    await act(async () => { releases[1](); await second })
    await act(async () => { releases[0](); await first })
    expect(hook.result.current.documents.map(d => d.id)).toEqual([20])
  })

  // Phase E review D4: a load in flight when a document is removed brought it back.
  it('a load that started before a document was removed does not bring it back; a later one is trusted', async () => {
    const hook = await loaded()
    let release!: () => void
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => new Promise(resolve => {
      listCalls.push({ url, signal: init?.signal ?? undefined })
      release = () => resolve({ ok: true, json: async () => ({ documents: [doc(1), doc(2)], urlsExpireAt: Date.now() + HOUR }) })
    })))
    let inFlight!: Promise<void>
    act(() => { inFlight = hook.result.current.reload() })
    act(() => { hook.result.current.removeDocument(2) })
    expect(hook.result.current.documents.map(d => d.id)).toEqual([1])
    await act(async () => { release(); await inFlight })
    expect(hook.result.current.documents.map(d => d.id)).toEqual([1])

    // A load that starts after the removal reflects the server as it is.
    let later!: Promise<void>
    act(() => { later = hook.result.current.reload() })
    await act(async () => { release(); await later })
    expect(hook.result.current.documents.map(d => d.id)).toEqual([1, 2])
  })

  // Statuses change on the server (indexing finishes) and nothing polls: a
  // surface that opens on an already-loaded list re-fetches it once.
  it('revalidate re-fetches a loaded list once, unless it has just landed', async () => {
    const hook = await loaded()
    act(() => { hook.result.current.revalidate() })
    expect(listCalls).toHaveLength(1) // loaded moments ago
    vi.setSystemTime(T0 + 6_000)
    respond = () => ({ documents: [{ ...doc(1), status: 'processing' }], urlsExpireAt: Date.now() + HOUR })
    await act(async () => { hook.result.current.revalidate() })
    await waitFor(() => expect(hook.result.current.documents.map(d => d.status)).toEqual(['processing']))
    expect(listCalls).toHaveLength(2)
  })

  it('revalidate does nothing while the list\'s first load is still running', async () => {
    respond = () => new Promise(() => {})
    const hook = renderHook(() => useProjectDocuments(3))
    act(() => { hook.result.current.revalidate() })
    expect(listCalls).toHaveLength(1)
  })

  it('never shows another project\'s list while the next one loads', async () => {
    const hook = await loaded(3)
    respond = () => new Promise(() => {}) // project 4's list never lands
    hook.rerender({ pid: 4 })
    expect(hook.result.current.documents).toEqual([])
    expect(hook.result.current.loading).toBe(true)
  })
})

describe('useProjectDocuments — re-signing on open (U18)', () => {
  it('opens a document as listed while its URLs are younger than 50 minutes', async () => {
    const hook = await loaded()
    vi.setSystemTime(T0 + 49 * 60_000)
    const opened = await hook.result.current.freshDocument(hook.result.current.documents[0])
    expect(opened.url).toBe('signed:1')
    expect(mockRefresh).not.toHaveBeenCalled()
  })

  it('re-signs a document by id once its URLs are older than 50 minutes, and keeps the new ones', async () => {
    const hook = await loaded()
    vi.setSystemTime(T0 + 51 * 60_000)
    mockRefresh.mockResolvedValue([{ id: 1, url: 'fresh:1', thumbnailUrl: 'fresh:1:thumb', expiresAt: Date.now() + HOUR }])
    let opened!: DocumentSummary
    await act(async () => { opened = await hook.result.current.freshDocument(hook.result.current.documents[0]) })
    expect(mockRefresh).toHaveBeenCalledExactlyOnceWith({ kind: 'document', projectId: 3, ids: [1] })
    expect(opened).toMatchObject({ id: 1, url: 'fresh:1', thumbnailUrl: 'fresh:1:thumb' })
    // The list (the card's thumbnail) has the fresh URLs too, and a second open
    // within the new lifetime asks for nothing.
    expect(hook.result.current.documents[0]).toMatchObject({ url: 'fresh:1', thumbnailUrl: 'fresh:1:thumb' })
    await act(async () => { await hook.result.current.freshDocument(hook.result.current.documents[0]) })
    expect(mockRefresh).toHaveBeenCalledOnce()
  })

  it('keeps the URL it has when the document does not come back, or the refresh fails', async () => {
    const hook = await loaded()
    vi.setSystemTime(T0 + 55 * 60_000)
    mockRefresh.mockResolvedValueOnce([])
    let opened!: DocumentSummary
    await act(async () => { opened = await hook.result.current.freshDocument(hook.result.current.documents[1]) })
    expect(opened.url).toBe('signed:2')
    mockRefresh.mockRejectedValueOnce(new Error('offline'))
    await act(async () => { opened = await hook.result.current.freshDocument(hook.result.current.documents[1]) })
    expect(opened.url).toBe('signed:2')
    expect(hook.result.current.documents[1].url).toBe('signed:2')
  })

  it('asks for nothing for a document with no stored original', async () => {
    respond = () => ({ documents: [doc(5, null)], urlsExpireAt: Date.now() + HOUR })
    const hook = await loaded()
    vi.setSystemTime(T0 + 2 * HOUR)
    await act(async () => { await hook.result.current.freshDocument(hook.result.current.documents[0]) })
    expect(mockRefresh).not.toHaveBeenCalled()
  })
})
