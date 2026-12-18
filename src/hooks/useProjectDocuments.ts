'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DocumentSummary } from '@/types'
import { refreshSignedUrls } from '@/app/actions'
import { signedUrlNeedsRefresh } from '@/lib/signedUrls'

// GET /api/documents signs with DOCUMENT_URL_TTL_SECONDS (src/lib/storage.ts, server-only).
const DOCUMENT_URL_LIFETIME_MS = 60 * 60 * 1000

// A list younger than this is not re-fetched when a surface showing it opens.
const REVALIDATE_AFTER_MS = 5000

// One project's document list, held where every surface that shows it meets
// (page.tsx): the project Files rail, the documents dialog and the chat's
// citation chips read the same list, so an upload, a delete or a replace made in
// one shows in the others without a second fetch (audit U13).

export interface ProjectDocuments {
  /** The project this list belongs to (null: no project, always empty). */
  projectId: number | null
  documents: DocumentSummary[]
  /** True until the first load for this project has finished (success or failure). */
  loading: boolean
  /** The soft per-project storage cap, from the server; null until the list has loaded. */
  capacityBytes: number | null
  /** Re-fetch the list. A newer reload supersedes (and aborts) an older one. */
  reload: () => Promise<void>
  /** Re-fetch a list already loaded, when a surface showing it opens; no-op while a load runs. */
  revalidate: () => void
  /** Drop a deleted document from the list. */
  removeDocument: (id: number) => void
  /** The document as it should be opened now (see U18 below). */
  freshDocument: (doc: DocumentSummary) => Promise<DocumentSummary>
}

interface ListState {
  projectId: number | null
  documents: DocumentSummary[]
  loaded: boolean
  capacityBytes: number | null
}

const EMPTY: ListState = { projectId: null, documents: [], loaded: false, capacityBytes: null }

interface LoadResult {
  pid: number
  /** The load's sequence number (loadRef), to tell loads started before a removal. */
  seq: number
  documents: DocumentSummary[] | null
  capacityBytes: number | null
  urlsExpireAt: number
}

/**
 * @param onListChange called with the project's documents whenever this hook
 *   changes the list (a load landed, a document was removed) — page.tsx keeps the
 *   Projects view's file counts in step with it.
 */
export function useProjectDocuments(
  projectId: number | null,
  onListChange?: (projectId: number, documents: DocumentSummary[]) => void,
): ProjectDocuments {
  const [state, setState] = useState<ListState>(EMPTY)
  // Latest values for the callbacks below (all called after a commit).
  const stateRef = useRef(state)
  const projectIdRef = useRef(projectId)
  const onListChangeRef = useRef(onListChange)
  useLayoutEffect(() => {
    stateRef.current = state
    projectIdRef.current = projectId
    onListChangeRef.current = onListChange
  })
  // When each listed document's signed URLs expire (epoch ms), for U18.
  const expiresAtRef = useRef(new Map<number, number>())
  // When the shown list last landed (epoch ms), for revalidate.
  const loadedAtRef = useRef(0)
  // The load in flight: a newer one (or a project change) aborts it and makes
  // its result stale, so two loads can never race to set the list.
  const loadRef = useRef<{ seq: number; abort: AbortController | null }>({ seq: 0, abort: null })
  // Documents removed here, each with the last load sequence number started before
  // its removal: a load that started by then may still list it (Phase E review D4),
  // so its result leaves it out; a load started after the removal is trusted.
  const removedRef = useRef(new Map<number, number>())

  // Fetch the list; resolves to null when a newer load (or a project change)
  // has superseded this one, which must then not touch the state.
  const fetchList = useCallback(async (pid: number): Promise<LoadResult | null> => {
    const mine = ++loadRef.current.seq
    loadRef.current.abort?.abort()
    const abort = new AbortController()
    loadRef.current.abort = abort
    let data: { documents?: DocumentSummary[]; capacityBytes?: number; urlsExpireAt?: number } | null = null
    // If the server does not say when its URLs expire, count the lifetime from
    // before the request (on the safe side).
    const fallbackExpiry = Date.now() + DOCUMENT_URL_LIFETIME_MS
    try {
      const res = await fetch(`/api/documents?projectId=${pid}`, { signal: abort.signal })
      data = res.ok ? await res.json() : null
    } catch {
      data = null // offline, aborted or not JSON: keep what is shown
    }
    if (loadRef.current.seq !== mine) return null
    loadRef.current.abort = null
    return {
      pid,
      seq: mine,
      documents: Array.isArray(data?.documents) ? data.documents : null,
      capacityBytes: typeof data?.capacityBytes === 'number' ? data.capacityBytes : null,
      urlsExpireAt: typeof data?.urlsExpireAt === 'number' ? data.urlsExpireAt : fallbackExpiry,
    }
  }, [])

  // Show a load's result. A failed load keeps the list already shown for the
  // project (and marks it loaded, so nothing spins forever).
  const applyList = useCallback((result: LoadResult | null) => {
    if (!result) return
    const { pid, seq, capacityBytes, urlsExpireAt } = result
    const removed = removedRef.current
    const documents = result.documents?.filter(d => !(removed.has(d.id) && seq <= removed.get(d.id)!)) ?? null
    if (result.documents) {
      // Removals older than this load are in the server's answer from now on.
      for (const [id, startedBefore] of removed) if (startedBefore < seq) removed.delete(id)
    }
    if (documents) {
      if (stateRef.current.projectId !== pid) expiresAtRef.current.clear()
      for (const d of documents) expiresAtRef.current.set(d.id, urlsExpireAt)
      loadedAtRef.current = Date.now()
    }
    setState(prev => {
      const same = prev.projectId === pid
      return {
        projectId: pid,
        documents: documents ?? (same ? prev.documents : []),
        loaded: true,
        capacityBytes: capacityBytes ?? (same ? prev.capacityBytes : null),
      }
    })
    if (documents) onListChangeRef.current?.(pid, documents)
  }, [])

  useEffect(() => {
    if (projectId == null) return
    fetchList(projectId).then(applyList)
    const current = loadRef.current
    return () => {
      // A project change or unmount: the load in flight is no longer wanted.
      current.seq++
      current.abort?.abort()
      current.abort = null
    }
  }, [projectId, fetchList, applyList])

  const reload = useCallback(async () => {
    const pid = projectIdRef.current
    if (pid != null) applyList(await fetchList(pid))
  }, [fetchList, applyList])

  // A surface showing the list has just opened (the rail mounted, the dialog
  // opened). Statuses change on the server (indexing finishes, the reaper marks
  // a stuck row) and nothing polls, so refresh a list that is already loaded —
  // unless it landed moments ago (opening the landing right after the list
  // loaded). A no-op while a load is in flight, the first one included, so
  // opening a surface never starts a second fetch alongside the first.
  const revalidate = useCallback(() => {
    const pid = projectIdRef.current
    const { projectId: shown, loaded } = stateRef.current
    if (pid == null || shown !== pid || !loaded || loadRef.current.abort != null) return
    if (Date.now() - loadedAtRef.current < REVALIDATE_AFTER_MS) return
    fetchList(pid).then(applyList)
  }, [fetchList, applyList])

  const removeDocument = useCallback((id: number) => {
    const { projectId: pid, documents } = stateRef.current
    if (pid == null || !documents.some(d => d.id === id)) return
    removedRef.current.set(id, loadRef.current.seq)
    setState(prev => ({ ...prev, documents: prev.documents.filter(d => d.id !== id) }))
    onListChangeRef.current?.(pid, documents.filter(d => d.id !== id))
  }, [])

  // U18: the list's signed URLs live 1 h (DOCUMENT_URL_TTL_SECONDS) and a tab can
  // stay open far longer. Opening a document whose URLs are within the refresh
  // margin of expiring (older than 50 minutes) re-signs them first, by document id
  // and project — never by a Storage path — through refreshSignedUrls. A document
  // that does not come back (or a failed call) keeps the URLs it has.
  const freshDocument = useCallback(async (doc: DocumentSummary): Promise<DocumentSummary> => {
    const pid = stateRef.current.projectId
    const expiresAt = expiresAtRef.current.get(doc.id)
    if (pid == null || !doc.url || expiresAt == null || !signedUrlNeedsRefresh(expiresAt)) return doc
    let row: Awaited<ReturnType<typeof refreshSignedUrls>>[number] | undefined
    try {
      row = (await refreshSignedUrls({ kind: 'document', projectId: pid, ids: [doc.id] })).find(r => r.id === doc.id)
    } catch {
      return doc
    }
    if (!row) return doc
    const fresh = { ...doc, url: row.url, thumbnailUrl: row.thumbnailUrl ?? null }
    expiresAtRef.current.set(doc.id, row.expiresAt)
    setState(prev => (prev.projectId === pid
      ? { ...prev, documents: prev.documents.map(d => (d.id === doc.id ? { ...d, url: fresh.url, thumbnailUrl: fresh.thumbnailUrl } : d)) }
      : prev))
    return fresh
  }, [])

  // Another project's list is never shown while this one loads.
  const current = state.projectId === projectId && projectId != null
  const documents = current ? state.documents : NO_DOCUMENTS
  const loading = projectId != null && (!current || !state.loaded)
  const capacityBytes = current ? state.capacityBytes : null
  return useMemo(
    () => ({ projectId, documents, loading, capacityBytes, reload, revalidate, removeDocument, freshDocument }),
    [projectId, documents, loading, capacityBytes, reload, revalidate, removeDocument, freshDocument],
  )
}

const NO_DOCUMENTS: DocumentSummary[] = []
