'use client'
import { memo, useRef } from 'react'
import { Loader2, CheckCircle2, AlertCircle, Trash2, Sparkles, RefreshCw, AlertTriangle } from 'lucide-react'
import { cn, formatPageList } from '@/lib/utils'
import { formatFileSize, getFileTypeBadge } from '@/lib/fileUtils'
import type { DocumentSummary } from '@/types'

interface DocumentCardProps {
  doc: DocumentSummary
  onOpen: (doc: DocumentSummary) => void
  onDelete: (doc: DocumentSummary) => void
  onReplace?: (doc: DocumentSummary, file: File) => void
}

// The Partial badge's tooltip: a ready document's note (e.g. embedding stopped
// early) and the pages note each show when they apply, one per line.
function partialTooltip(doc: DocumentSummary): string {
  const note = doc.status === 'ready' && doc.errorMessage ? doc.errorMessage : null
  // failedPages holds pages vision did not read: failed AND skipped by the cap.
  const pages = doc.failedPages && doc.failedPages.length > 0
    ? `No vision text for pages ${formatPageList(doc.failedPages)}`
    : doc.pagesExtracted != null && doc.pageCount != null && doc.pagesExtracted < doc.pageCount
      ? `Extracted ${doc.pagesExtracted} of ${doc.pageCount} pages`
      : null
  const lines = [note, pages].filter((l): l is string => l !== null)
  return lines.length > 0 ? lines.join('\n') : 'Partial extraction — some content may be missing'
}

function shortDate(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export const DocumentCard = memo(function DocumentCard({ doc, onOpen, onDelete, onReplace }: DocumentCardProps) {
  const badge = getFileTypeBadge(doc.mimeType, doc.filename)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  return (
    <div
      onClick={() => onOpen(doc)}
      className="group relative text-left rounded-xl border border-border/30 overflow-hidden hover:bg-muted/30 hover:border-border/50 transition-colors cursor-pointer"
    >
      <div className="h-24 bg-muted/40 flex items-center justify-center overflow-hidden">
        {doc.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- signed Supabase URL, not a static asset
          <img src={doc.thumbnailUrl} alt={doc.filename} className="h-full w-full object-cover" />
        ) : (
          <span className={cn('text-xs font-semibold px-2 py-1 rounded-full', badge.className)}>{badge.label}</span>
        )}
        {doc.revision > 1 && (
          <span
            className="absolute top-1.5 left-1.5 text-[10px] font-medium px-1.5 py-0.5 rounded bg-primary/15 text-primary"
            title={doc.updatedAt ? `Updated ${shortDate(doc.updatedAt)}` : undefined}
          >
            Rev {doc.revision}
          </span>
        )}
      </div>

      <div className="p-2.5">
        {/* Keyboard entry point: its click (Enter/Space) bubbles to the card's
            onClick, so the card opens once however it is activated. */}
        <button
          type="button"
          className="block w-full cursor-pointer rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="block text-sm text-foreground truncate leading-tight">{doc.filename}</span>
        </button>
        <div className="flex items-center gap-2 mt-1 text-[11px] text-muted-foreground">
          {doc.status === 'uploading' && (
            <span className="flex items-center gap-1 text-warning"><Loader2 className="h-2.5 w-2.5 animate-spin" />Uploading</span>
          )}
          {doc.status === 'processing' && (
            <span className="flex items-center gap-1 text-warning"><Loader2 className="h-2.5 w-2.5 animate-spin" />Indexing</span>
          )}
          {doc.status === 'ready' && (
            <>
              <CheckCircle2 className="h-3 w-3 text-success" />
              {doc.chunkCount != null && <span>{doc.chunkCount} chunk{doc.chunkCount !== 1 ? 's' : ''}</span>}
            </>
          )}
          {doc.status === 'error' && (
            <span className="flex items-center gap-1 text-destructive"><AlertCircle className="h-3 w-3" />{doc.errorMessage || 'Failed'}</span>
          )}
          {doc.extractionMethod === 'vision' && (
            <span className="flex items-center gap-0.5 text-[10px] text-primary"><Sparkles className="h-2.5 w-2.5" />vision</span>
          )}
          {doc.extractionMethod === 'hybrid' && (
            <span className="flex items-center gap-0.5 text-[10px] text-primary"><Sparkles className="h-2.5 w-2.5" />hybrid</span>
          )}
          {doc.extractionPartial && (
            <span
              className="flex items-center gap-0.5 text-[10px] text-warning"
              title={partialTooltip(doc)}
            >
              <AlertTriangle className="h-2.5 w-2.5" />Partial
            </span>
          )}
          <span className="ml-auto">{formatFileSize(doc.fileSize)}</span>
        </div>
      </div>

      <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 transition-opacity">
        {onReplace && (
          <button
            onClick={(e) => { e.stopPropagation(); replaceInputRef.current?.click() }}
            className="p-1 rounded bg-background/70 text-muted-foreground hover:text-primary"
            title="Replace with a new revision"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          onClick={(e) => { e.stopPropagation(); onDelete(doc) }}
          className="p-1 rounded bg-background/70 text-muted-foreground hover:text-destructive"
          title="Delete document"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {onReplace && (
        <input
          ref={replaceInputRef}
          type="file"
          className="hidden"
          accept=".pdf,.docx,.xlsx,.txt,.md,.csv,.py,.js,.ts,.tsx,.jsx,.json,.html,.css,.java,.c,.cpp,.go,.rs,.rb,.php,.sh,.yaml,.yml,.xml,.sql,.png,.jpg,.jpeg,.webp"
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) onReplace(doc, f); e.target.value = '' }}
        />
      )}
    </div>
  )
})
