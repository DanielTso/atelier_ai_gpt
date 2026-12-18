'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { FileText, Plus, Upload, Loader2, Check, X, Pencil, Sparkles, Globe, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import type { DocumentSummary, MemorySuggestion } from '@/types'
import { getPendingSuggestions, acceptSuggestion, dismissSuggestion } from '@/app/actions'
import { useDocumentUpload } from '@/hooks/useDocumentUpload'
import { DocumentCard } from '@/components/chat/DocumentCard'
import { FilesRailSkeleton } from '@/components/chat/LoadingSkeletons'
import { DocumentPreviewDialog } from '@/components/ui/DocumentPreviewDialog'
import { AddFromWebDialog } from '@/components/ui/AddFromWebDialog'
import { CapacityBar } from '@/components/chat/CapacityBar'
import { useLocalStorage } from '@/hooks/useLocalStorage'
import type { ProjectDocuments } from '@/hooks/useProjectDocuments'
import { readError } from '@/lib/readError'
import { startDragResize } from '@/lib/dragResize'

// Resizable context rail: drag the left edge to resize, double-click to reset,
// collapse to a thin strip. Width + collapsed state persist in localStorage.
const DEFAULT_RAIL_WIDTH = 320
const MIN_RAIL_WIDTH = 280

interface ProjectContextRailProps {
  project: { id: number; name: string; memory?: string | null; instructions?: string | null }
  /** Persists an edit. A returned promise drives the inline Saved / Not saved status. */
  onSaveContext: (id: number, fields: { memory?: string; instructions?: string }) => void | Promise<unknown>
  /** The server changed this project's memory (an accepted suggestion). The parent
   *  must update its own project state: this rail remounts from it (U6). */
  onMemoryChanged?: (projectId: number, memory: string) => void
  /** The project's document list, shared with the documents dialog (U13). */
  docs: ProjectDocuments
  onAddFiles: () => void
  /** Source-scoping: EXCLUDED document ids for grounded retrieval. When provided,
   *  each ready document row gets an include/exclude checkbox. */
  excludedDocIds?: number[]
  onExcludedChange?: (ids: number[]) => void
}

type SaveStatus = 'idle' | 'saved' | 'error'

function useDebouncedSave(projectId: number, onSaveContext: ProjectContextRailProps['onSaveContext']) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [status, setStatus] = useState<SaveStatus>('idle')
  // Only the latest EDIT may set the status: the sequence advances when a save is
  // scheduled, so an older save resolving during the next debounce can't show
  // "Saved" for an edit that hasn't been sent yet (or over a newer failure).
  const seq = useRef(0)
  const save = useCallback((fields: { memory?: string; instructions?: string }) => {
    if (timer.current) clearTimeout(timer.current)
    setStatus('idle')
    const mine = ++seq.current
    timer.current = setTimeout(() => {
      Promise.resolve(onSaveContext(projectId, fields)).then(
        () => { if (seq.current === mine) setStatus('saved') },
        () => { if (seq.current === mine) setStatus('error') },
      )
    }, 600)
  }, [projectId, onSaveContext])
  const cancel = useCallback(() => { if (timer.current) clearTimeout(timer.current) }, [])
  return { save, cancel, status }
}

// Always mounted, so screen readers announce the status as it changes.
function SaveStatusText({ status }: { status: SaveStatus }) {
  return (
    <span aria-live="polite" className={cn('text-xs', status === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
      {status === 'saved' ? 'Saved' : status === 'error' ? 'Not saved' : ''}
    </span>
  )
}

export function ProjectContextRail({ project, onSaveContext, onMemoryChanged, docs, onAddFiles, excludedDocIds, onExcludedChange }: ProjectContextRailProps) {
  const [memory, setMemory] = useState(project.memory ?? '')
  const [instructions, setInstructions] = useState(project.instructions ?? '')
  const documents = docs.documents
  // The list outlives the rail (page.tsx holds it): refresh it when the rail opens.
  const { revalidate } = docs
  useEffect(() => { revalidate() }, [revalidate])
  const [previewDoc, setPreviewDoc] = useState<DocumentSummary | null>(null)
  // The last card clicked wins, even if an earlier one's URLs are still re-signing.
  const openSeqRef = useRef(0)
  const openPreview = useCallback(async (doc: DocumentSummary) => {
    const mine = ++openSeqRef.current
    const fresh = await docs.freshDocument(doc)
    if (openSeqRef.current === mine) setPreviewDoc(fresh)
  }, [docs])
  const [dragOver, setDragOver] = useState(false)
  const [webOpen, setWebOpen] = useState(false)
  const [railWidth, setRailWidth] = useLocalStorage('project-rail-width', DEFAULT_RAIL_WIDTH, (v) => typeof v === 'number' && v >= 240 && v <= 1000)
  const [collapsed, setCollapsed] = useLocalStorage('project-rail-collapsed', false, (v) => typeof v === 'boolean')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { save: saveMemory, cancel: cancelMemorySave, status: memoryStatus } = useDebouncedSave(project.id, onSaveContext)
  const { save: saveInstructions, status: instructionsStatus } = useDebouncedSave(project.id, onSaveContext)

  // Note: the parent remounts this component via `key={project.id}`, so local
  // Memory/Instructions state initializes fresh per project — no reset effect needed.

  const [suggestions, setSuggestions] = useState<MemorySuggestion[]>([])
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editText, setEditText] = useState('')

  useEffect(() => {
    let cancelled = false
    getPendingSuggestions(project.id)
      .then(rows => { if (!cancelled) setSuggestions(rows.map(r => ({ id: r.id, text: r.text, createdAt: r.createdAt }))) })
      .catch(() => { /* silent */ })
    return () => { cancelled = true }
  }, [project.id])

  const handleAccept = async (id: number, text?: string) => {
    try {
      const res = await acceptSuggestion(id, text)
      if (res) {
        // Cancel any pending debounced textarea save so it can't replay stale
        // content over the server-appended value we just received.
        cancelMemorySave()
        setMemory(res.memory)
        onMemoryChanged?.(project.id, res.memory)
      }
      setSuggestions(prev => prev.filter(s => s.id !== id))
      setEditingId(null)
      toast.success('Added to memory')
    } catch { toast.error('Failed to accept') }
  }
  const handleDismiss = async (id: number) => {
    try {
      await dismissSuggestion(id)
      setSuggestions(prev => prev.filter(s => s.id !== id))
    } catch { toast.error('Failed to dismiss') }
  }

  const { upload, replace, uploading } = useDocumentUpload()
  // Upload one or more files sequentially (drag-drop can yield several), then refresh once.
  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return
    if (uploading) { toast.error('An upload is already running — add these files when it finishes'); return }
    for (const file of files) {
      try { await upload(file, project.id); toast.success(`Uploaded: ${file.name}`) }
      catch (e) { toast.error(e instanceof Error ? e.message : `Upload failed: ${file.name}`) }
    }
    await docs.reload()
  }
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length) handleFiles(files)
  }
  const handleReplace = async (docId: number, file: File) => {
    if (uploading) return
    try { await replace(file, docId); toast.success(`Updated: ${file.name}`); await docs.reload() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Replace failed') }
  }
  const handleDelete = async (docId: number, filename: string) => {
    try {
      const res = await fetch(`/api/documents?id=${docId}`, { method: 'DELETE' })
      if (!res.ok) { toast.error(await readError(res, `Failed to delete ${filename}`)); return }
      docs.removeDocument(docId)
      toast.success('Deleted')
    } catch { toast.error(`Failed to delete ${filename}`) }
  }
  const usedBytes = documents.reduce((sum, d) => sum + (d.fileSize ?? 0), 0)

  // Source scoping (grounded retrieval): a document whose id is in the excluded
  // list is unchecked (skipped by retrieval / manifest / read_document).
  const scoping = onExcludedChange != null
  const excluded = excludedDocIds ?? []
  const readyDocs = documents.filter(d => d.status === 'ready')
  const activeSources = readyDocs.filter(d => !excluded.includes(d.id)).length
  const anyExcluded = readyDocs.some(d => excluded.includes(d.id))
  const toggleDocScope = (docId: number) => {
    if (!onExcludedChange) return
    onExcludedChange(excluded.includes(docId) ? excluded.filter(id => id !== docId) : [...excluded, docId])
  }

  // Drag the left edge to resize; width is clamped (min..50vw, capped 640). The
  // rail follows the pointer locally and the width is persisted once, when the
  // drag ends — not on every pointermove (F13).
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = railWidth
    const maxW = Math.min(640, Math.round(window.innerWidth * 0.5))
    startDragResize({
      widthAt: (clientX) => Math.min(Math.max(startW - (clientX - startX), MIN_RAIL_WIDTH), maxW),
      onPreview: setDragWidth,
      onCommit: setRailWidth,
    })
  }

  if (collapsed) {
    return (
      <aside className="w-10 shrink-0 my-3 mr-3 flex flex-col items-center gap-2 rounded-xl border border-border/60 bg-card/40 py-3">
        <button
          onClick={() => setCollapsed(false)}
          title="Expand panel" aria-label="Expand project panel"
          className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
        >
          <PanelRightOpen className="h-4 w-4" />
        </button>
        <FileText className="h-4 w-4 text-muted-foreground/40" />
      </aside>
    )
  }

  return (
    <aside style={{ width: dragWidth ?? railWidth }} className="relative shrink-0 my-3 mr-3 overflow-hidden rounded-xl border border-border/60 bg-card/40">
      {/* Drag-to-resize handle on the left edge */}
      <div
        onPointerDown={startResize}
        onDoubleClick={() => setRailWidth(DEFAULT_RAIL_WIDTH)}
        title="Drag to resize · double-click to reset"
        className="absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize bg-transparent transition-colors hover:bg-primary/40"
      />
      <div className="h-full flex flex-col gap-4 overflow-y-auto p-4">
        <div className="flex justify-end -mb-2 -mt-1">
          <button
            onClick={() => setCollapsed(true)}
            title="Collapse panel" aria-label="Collapse project panel"
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
          >
            <PanelRightClose className="h-4 w-4" />
          </button>
        </div>
      {/* Memory */}
      <section>
        <div className="flex items-center justify-between">
          <label htmlFor="rail-memory" className="text-sm font-semibold text-foreground">Memory</label>
          <SaveStatusText status={memoryStatus} />
        </div>
        <textarea
          id="rail-memory" aria-label="Memory" value={memory}
          onChange={e => { setMemory(e.target.value); saveMemory({ memory: e.target.value }) }}
          placeholder="Purpose & context for this project…"
          className="mt-2 w-full min-h-20 resize-y rounded-lg border border-border bg-background p-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-ring"
        />
        {suggestions.length > 0 && (
          <div className="mt-2 space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5" /> Suggested memories ({suggestions.length})
            </p>
            {suggestions.map(s => (
              <div key={s.id} className="flex items-start gap-1.5 rounded-lg border border-border/60 bg-muted/30 p-2 text-xs">
                {editingId === s.id ? (
                  <input
                    aria-label="Edit suggestion" value={editText}
                    onChange={e => setEditText(e.target.value)}
                    className="flex-1 rounded border border-border bg-background px-1.5 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                  />
                ) : (
                  <span className="flex-1 text-foreground">{s.text}</span>
                )}
                <div className="flex items-center gap-0.5 shrink-0">
                  <button onClick={() => handleAccept(s.id, editingId === s.id ? editText : undefined)} title="Accept" className="p-1 rounded text-muted-foreground hover:text-success"><Check className="h-3.5 w-3.5" /></button>
                  {editingId !== s.id && (
                    <button onClick={() => { setEditingId(s.id); setEditText(s.text) }} title="Edit" className="p-1 rounded text-muted-foreground hover:text-primary"><Pencil className="h-3.5 w-3.5" /></button>
                  )}
                  <button onClick={() => handleDismiss(s.id)} title="Dismiss" className="p-1 rounded text-muted-foreground hover:text-destructive"><X className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Instructions */}
      <section>
        <div className="flex items-center justify-between">
          <label htmlFor="rail-instructions" className="text-sm font-semibold text-foreground">Instructions</label>
          <SaveStatusText status={instructionsStatus} />
        </div>
        <textarea
          id="rail-instructions" aria-label="Instructions" value={instructions}
          onChange={e => { setInstructions(e.target.value); saveInstructions({ instructions: e.target.value }) }}
          placeholder="How should Claude behave in this project?"
          className="mt-2 w-full min-h-20 resize-y rounded-lg border border-border bg-background p-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-ring"
        />
      </section>

      {/* Files */}
      <section
        className={cn('flex-1 relative rounded-lg transition-colors', dragOver && 'ring-2 ring-primary ring-offset-2 ring-offset-background')}
        onDragOver={(e) => { e.preventDefault(); if (!dragOver) setDragOver(true) }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false) }}
        onDrop={handleDrop}
      >
        {dragOver && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-primary/5">
            <p className="flex items-center gap-2 text-sm font-medium text-primary">
              <Upload className="h-4 w-4" /> Drop files to upload
            </p>
          </div>
        )}
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-semibold text-foreground flex items-center gap-2">
            <FileText className="h-4 w-4 text-muted-foreground" /> Files
          </h2>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setWebOpen(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            >
              <Globe className="h-3.5 w-3.5" /> Web
            </button>
            <button
              onClick={() => !uploading && fileInputRef.current?.click()} disabled={uploading}
              className={cn('flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs text-muted-foreground hover:text-foreground hover:bg-accent transition-colors', uploading && 'opacity-50 cursor-not-allowed')}
            >
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} File
            </button>
          </div>
        </div>
        <input
          ref={fileInputRef} type="file" multiple className="hidden"
          accept=".pdf,.docx,.xlsx,.txt,.md,.csv,.py,.js,.ts,.tsx,.jsx,.json,.html,.css,.java,.c,.cpp,.go,.rs,.rb,.php,.sh,.yaml,.yml,.xml,.sql,.png,.jpg,.jpeg,.webp"
          onChange={e => { handleFiles(Array.from(e.target.files ?? [])); e.target.value = '' }}
        />
        {scoping && anyExcluded && readyDocs.length > 0 && (
          <p className="mb-2 text-xs text-muted-foreground">{activeSources} of {readyDocs.length} sources active</p>
        )}
        {docs.capacityBytes != null && (
          <div className="mb-3"><CapacityBar usedBytes={usedBytes} capBytes={docs.capacityBytes} /></div>
        )}
        {docs.loading && documents.length === 0 ? (
          <FilesRailSkeleton />
        ) : documents.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-muted-foreground">
            <Upload className="h-8 w-8 mb-3 opacity-30" />
            <p className="text-sm">No files yet</p>
            <button onClick={onAddFiles} className="text-xs mt-1.5 text-primary/80 hover:text-primary transition-colors">Upload documents for RAG</button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            {documents.map(doc => (
              <div key={doc.id} className="relative">
                {scoping && doc.status === 'ready' && (
                  <label
                    className="absolute left-1.5 top-1.5 z-10 flex items-center rounded-md bg-card/90 p-0.5 shadow-sm"
                    title={excluded.includes(doc.id) ? 'Excluded from grounded answers' : 'Included in grounded answers'}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Include ${doc.filename} in grounded answers`}
                      checked={!excluded.includes(doc.id)}
                      onChange={() => toggleDocScope(doc.id)}
                      className="h-3.5 w-3.5 rounded border-border accent-primary"
                    />
                  </label>
                )}
                <DocumentCard doc={doc} onOpen={openPreview} onDelete={(d) => handleDelete(d.id, d.filename)} onReplace={(d, f) => handleReplace(d.id, f)} />
              </div>
            ))}
          </div>
        )}
      </section>

      <DocumentPreviewDialog open={previewDoc !== null} onOpenChange={(o) => { if (!o) setPreviewDoc(null) }} document={previewDoc} />
      <AddFromWebDialog open={webOpen} onOpenChange={setWebOpen} projectId={project.id} onIngested={docs.reload} />
      </div>
    </aside>
  )
}
