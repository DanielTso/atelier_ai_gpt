'use client'

import { memo, useState, useEffect, useRef, useCallback } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { DIALOG_OVERLAY_ANIM, DIALOG_CONTENT_ANIM } from '@/lib/motion'
import { X, FileText, Upload, Loader2, Globe } from 'lucide-react'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import type { DocumentSummary } from '@/types'
import { useDocumentUpload } from '@/hooks/useDocumentUpload'
import type { ProjectDocuments } from '@/hooks/useProjectDocuments'
import { readError } from '@/lib/readError'
import { DocumentCard } from '@/components/chat/DocumentCard'
import { DocumentPreviewDialog } from '@/components/ui/DocumentPreviewDialog'
import { AddFromWebDialog } from '@/components/ui/AddFromWebDialog'

interface ProjectDocumentsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: number
  projectName: string
  /** This project's document list, shared with the Files rail (U13). */
  docs: ProjectDocuments
}

export const ProjectDocumentsDialog = memo(function ProjectDocumentsDialog({
  open,
  onOpenChange,
  projectId,
  projectName,
  docs,
}: ProjectDocumentsDialogProps) {
  const documents = docs.documents
  const loading = docs.loading
  // The list is the page's (shared with the Files rail): refresh it on open, as
  // the dialog's own fetch used to — statuses change on the server.
  const { revalidate } = docs
  useEffect(() => { if (open) revalidate() }, [open, revalidate])
  const [previewDoc, setPreviewDoc] = useState<DocumentSummary | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [webOpen, setWebOpen] = useState(false)
  // The last card clicked wins, even if an earlier one's URLs are still re-signing.
  const openSeqRef = useRef(0)
  const openPreview = useCallback(async (doc: DocumentSummary) => {
    const mine = ++openSeqRef.current
    const fresh = await docs.freshDocument(doc)
    if (openSeqRef.current === mine) setPreviewDoc(fresh)
  }, [docs])

  const { upload, replace, uploading } = useDocumentUpload()
  // Every file picked or dropped, one after another (as the Files rail does),
  // then one reload — it used to take only the first.
  const handleUpload = async (files: File[]) => {
    if (files.length === 0) return
    for (const file of files) {
      try {
        await upload(file, projectId)
        toast.success(`Uploaded and indexed: ${file.name}`)
      } catch (e) {
        toast.error(e instanceof Error ? e.message : `Upload failed: ${file.name}`)
      }
    }
    await docs.reload()
  }
  const handleReplace = async (docId: number, file: File) => {
    try {
      await replace(file, docId)
      toast.success(`Updated: ${file.name}`)
      await docs.reload()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Replace failed')
    }
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    handleUpload(Array.from(e.target.files ?? []))
    // Reset so the same file can be uploaded again
    e.target.value = ''
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    handleUpload(Array.from(e.dataTransfer.files))
  }

  const handleDelete = async (docId: number, filename: string) => {
    try {
      const res = await fetch(`/api/documents?id=${docId}`, { method: 'DELETE' })
      if (!res.ok) {
        toast.error(await readError(res, `Failed to delete ${filename}`))
        return
      }
      docs.removeDocument(docId)
      toast.success(`Deleted: ${filename}`)
    } catch {
      toast.error(`Failed to delete ${filename}`)
    }
  }

  const totalChunks = documents.reduce((sum, d) => sum + (d.chunkCount ?? 0), 0)
  const readyDocs = documents.filter(d => d.status === 'ready').length

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={`fixed inset-0 bg-black/60 backdrop-blur-sm z-50 ${DIALOG_OVERLAY_ANIM}`} />
        <Dialog.Content className={`fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-lg glass-panel rounded-2xl p-6 z-50 shadow-xl max-h-[80vh] flex flex-col ${DIALOG_CONTENT_ANIM}`}>
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold flex items-center gap-2">
              <FileText className="h-5 w-5 text-primary" />
              Documents — {projectName}
            </Dialog.Title>
            <Dialog.Close aria-label="Close" className="p-1 rounded hover:bg-accent transition-colors">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            Upload, preview, replace and delete the documents this project&apos;s chats draw on.
          </Dialog.Description>

          {/* Upload zone — a div (it hosts the drop handlers and block content)
              given button semantics so the keyboard can open the picker too. */}
          <div
            role="button"
            tabIndex={uploading ? -1 : 0}
            aria-disabled={uploading || undefined}
            className={cn(
              "border-2 border-dashed rounded-xl p-6 mb-4 text-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              dragOver ? "border-primary bg-primary/5" : "border-border hover:border-border",
              uploading && "opacity-50 pointer-events-none"
            )}
            onClick={() => !uploading && fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
              e.preventDefault()
              if (!uploading) fileInputRef.current?.click()
            }}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              accept=".pdf,.docx,.xlsx,.txt,.md,.csv,.py,.js,.ts,.tsx,.jsx,.json,.html,.css,.java,.c,.cpp,.go,.rs,.rb,.php,.sh,.yaml,.yml,.xml,.sql,.png,.jpg,.jpeg,.webp"
              onChange={handleFileChange}
            />
            {uploading ? (
              <div className="flex flex-col items-center gap-2">
                <Loader2 className="h-8 w-8 text-primary animate-spin" />
                <p className="text-sm text-muted-foreground">Processing document...</p>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <Upload className="h-8 w-8 text-muted-foreground" />
                <p className="text-sm text-muted-foreground">
                  Drop a file here or click to upload
                </p>
                <p className="text-xs text-muted-foreground/60">
                  PDF, DOCX, images, text, and code files up to 200MB
                </p>
              </div>
            )}
          </div>

          <button
            onClick={() => setWebOpen(true)}
            className="mb-4 -mt-1 self-start flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            <Globe className="h-4 w-4" /> Add from web
          </button>

          {/* Document list */}
          <div className="flex-1 overflow-y-auto min-h-0 space-y-2">
            {loading ? (
              <div className="text-center py-8 text-muted-foreground text-sm">Loading...</div>
            ) : documents.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground text-sm">
                No documents yet. Upload files to enable document-based context.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {documents.map(doc => (
                  <DocumentCard
                    key={doc.id}
                    doc={doc}
                    onOpen={openPreview}
                    onDelete={(d) => handleDelete(d.id, d.filename)}
                    onReplace={(d, f) => handleReplace(d.id, f)}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Footer summary */}
          {documents.length > 0 && (
            <div className="pt-3 mt-3 border-t border-border text-xs text-muted-foreground text-center">
              {totalChunks} chunk{totalChunks !== 1 ? 's' : ''} indexed across {readyDocs} document{readyDocs !== 1 ? 's' : ''}
            </div>
          )}
          <DocumentPreviewDialog
            open={previewDoc !== null}
            onOpenChange={(o) => { if (!o) setPreviewDoc(null) }}
            document={previewDoc}
          />
          <AddFromWebDialog
            open={webOpen}
            onOpenChange={setWebOpen}
            projectId={projectId}
            onIngested={docs.reload}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
})
