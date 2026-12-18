'use client'

import { memo, useState, useEffect, useRef } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { DIALOG_OVERLAY_ANIM, DIALOG_CONTENT_ANIM } from '@/lib/motion'
import { X, FileText, Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatFileSize, getFileTypeBadge } from '@/lib/fileUtils'
import { getDocumentChunks } from '@/app/actions'
import { reconstructChunks } from '@/lib/reconstructChunks'
import type { DocumentSummary } from '@/types'

/** Deep-link target for a citation chip: a PDF page or an extracted-text chunk. */
interface PreviewTarget {
  page?: number
  chunkId?: number
}

interface DocumentPreviewDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  document: DocumentSummary | null
  target?: PreviewTarget
}

export const DocumentPreviewDialog = memo(function DocumentPreviewDialog({
  open,
  onOpenChange,
  document: doc,
  target,
}: DocumentPreviewDialogProps) {
  const [chunks, setChunks] = useState<{ id: number; text: string }[]>([])
  const [loadError, setLoadError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [highlightChunkId, setHighlightChunkId] = useState<number | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  // hasVisual must be computed before hooks — safe with optional chaining when doc is null.
  // Only a READY document's original is shown: an upload that never reached
  // /process stays 'uploading' with a Storage path (and a signed URL) but was
  // never checked or extracted, so it gets the text view like any other.
  const hasVisual = !!doc && doc.status === 'ready' && !!doc.url && (doc.mimeType.startsWith('image/') || doc.mimeType === 'application/pdf')

  const [tab, setTab] = useState<'preview' | 'text'>('preview')

  // Keyed by the document's id, not the object: a re-signed URL (U18) is a new
  // object for the same text. A result for a document no longer shown — or after
  // the dialog closed — is ignored (F20).
  const docId = doc?.id ?? null
  useEffect(() => {
    if (!open || docId == null) return
    let cancelled = false
    setLoading(true)
    setChunks([])
    setLoadError(false)
    getDocumentChunks(docId).then(rows => {
      // Chunks have overlap — trim it off using only the non-overlapping portion
      // of each chunk (except the first, taken in full), keeping each chunk's id
      // attached so the Extracted-text tab can scroll a citation to the right spot.
      if (!cancelled) setChunks(reconstructChunks(rows))
    }).catch(() => {
      if (!cancelled) setLoadError(true)
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [open, docId])

  // A chunk-target citation always opens on the Extracted-text tab, even for a
  // visual (PDF/image) document that would otherwise default to Preview
  // (valid draft-state pattern, see ChatHeader.tsx precedent).
  useEffect(() => {
    if (!open) return
    if (target?.chunkId != null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setTab('text')
    }
  }, [open, target?.chunkId])

  // Reset the tab when the dialog closes so a later target-less open lands on
  // Preview — otherwise a prior chunk-target open leaves 'text' selected and a
  // fresh PDF open would skip its Preview tab.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!open) setTab('preview')
  }, [open])

  // Once the targeted chunk is on the page, scroll it into view and flash a
  // highlight. A missing/unmatched chunk id silently no-ops (tab still opens,
  // just at the top) — this never surfaces as an error.
  useEffect(() => {
    if (!open || target?.chunkId == null) return
    const el = contentRef.current?.querySelector<HTMLElement>(`[data-chunk-id="${target.chunkId}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'start' })
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHighlightChunkId(target.chunkId)
    const timer = setTimeout(() => setHighlightChunkId(null), 1500)
    return () => clearTimeout(timer)
  }, [open, target?.chunkId, chunks])

  if (!doc) return null

  const badge = getFileTypeBadge(doc.mimeType, doc.filename)
  // Clamp rather than reset via an effect (avoids setState-in-effect): a doc with
  // no visual original always shows the text tab regardless of the last selection.
  const activeTab: 'preview' | 'text' = hasVisual ? tab : 'text'

  // Page-target: append a '#page=N' fragment to the signed PDF URL, clamped to
  // the doc's known pageCount (CitationChip already clamps at render time — this
  // is a defensive second clamp for any other caller). Recomputed every render
  // off props/state only, so a target change while open flows straight into a
  // fresh iframe src (the `key` below forces the remount some PDF viewers need).
  const pageFragment = doc.mimeType === 'application/pdf' && target?.page != null
    ? `#page=${doc.pageCount != null ? Math.min(target.page, doc.pageCount) : target.page}`
    : ''
  const previewUrl = doc.url ? `${doc.url}${pageFragment}` : null
  const readyNote = doc.status === 'ready' && doc.errorMessage ? doc.errorMessage : null
  const pagesShort = doc.pagesExtracted != null && doc.pageCount != null && doc.pagesExtracted < doc.pageCount

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={`fixed inset-0 bg-black/60 backdrop-blur-sm z-50 ${DIALOG_OVERLAY_ANIM}`} />
        <Dialog.Content className={`fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-2xl glass-panel rounded-2xl p-6 z-50 shadow-xl max-h-[80vh] flex flex-col ${DIALOG_CONTENT_ANIM}`}>
          {/* Header */}
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold flex items-center gap-2 min-w-0">
              <FileText className="h-5 w-5 text-primary shrink-0" />
              <span className="truncate">{doc.filename}</span>
              <span className={cn("text-[10px] px-1.5 py-0.5 rounded-full shrink-0", badge.className)}>
                {badge.label}
              </span>
            </Dialog.Title>
            <Dialog.Close aria-label="Close" className="p-1 rounded hover:bg-accent transition-colors shrink-0 ml-2">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            The document and the text extracted from it for search.
          </Dialog.Description>

          {/* Meta */}
          <div className="flex items-center gap-4 text-xs text-muted-foreground mb-4">
            <span>{formatFileSize(doc.fileSize)}</span>
            {doc.chunkCount != null && (
              <span>{doc.chunkCount} chunk{doc.chunkCount !== 1 ? 's' : ''}</span>
            )}
          </div>

          {doc.extractionPartial && (
            // A ready document's note (e.g. embedding stopped early) and the pages
            // note each show when they apply.
            <div className="mb-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning space-y-1">
              {readyNote && <p>{readyNote}</p>}
              {pagesShort
                ? <p>{`Partial extraction — extracted ${doc.pagesExtracted} of ${doc.pageCount} pages. Some content may be missing.`}</p>
                : !readyNote && <p>Partial extraction — some content may be missing.</p>}
            </div>
          )}

          {/* Tab strip */}
          <div className="flex items-center gap-2 mb-3 text-sm">
            <div role="tablist" className="flex items-center gap-1">
              {hasVisual && (
                <button role="tab" aria-selected={activeTab === 'preview'} onClick={() => setTab('preview')}
                  className={cn('px-3 py-1.5 rounded-lg', activeTab === 'preview' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50')}>Preview</button>
              )}
              <button role="tab" aria-selected={activeTab === 'text'} onClick={() => setTab('text')}
                className={cn('px-3 py-1.5 rounded-lg', activeTab === 'text' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50')}>Extracted text</button>
            </div>
            {/* Like the preview: only a READY document's original was checked. */}
            {doc.status === 'ready' && doc.url && <a href={doc.url} target="_blank" rel="noreferrer" className="ml-auto px-3 py-1.5 text-xs text-primary hover:underline">Open original ↗</a>}
          </div>

          {/* Content panel */}
          <div ref={contentRef} className="flex-1 overflow-y-auto min-h-0 rounded-lg bg-muted border border-border">
            {hasVisual && activeTab === 'preview' ? (
              doc.mimeType.startsWith('image/')
                // eslint-disable-next-line @next/next/no-img-element -- signed Supabase URL, not a static asset
                ? <img src={doc.url!} alt={doc.filename} className="w-full h-full object-contain" />
                : <iframe key={previewUrl} src={previewUrl!} title={doc.filename} className="w-full h-full min-h-[60vh]" />
            ) : (
              <div className="p-4">
                {loading
                  ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                  : loadError
                    ? <p className="text-sm text-muted-foreground">Failed to load document content.</p>
                    : (
                      <pre className="text-sm text-foreground/90 whitespace-pre-wrap break-words font-mono leading-relaxed">
                        {chunks.map(c => (
                          <span
                            key={c.id}
                            data-chunk-id={c.id}
                            className={cn(highlightChunkId === c.id && 'bg-warm-sand rounded-sm transition-colors duration-500')}
                          >
                            {c.text}
                          </span>
                        ))}
                      </pre>
                    )}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
})
