'use client'

import { memo, useRef, useCallback } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { DIALOG_OVERLAY_ANIM, DIALOG_CONTENT_ANIM } from '@/lib/motion'
import { FolderPlus, X } from 'lucide-react'

interface CreateProjectDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (name: string) => void
}

export const CreateProjectDialog = memo(function CreateProjectDialog({
  open,
  onOpenChange,
  onCreate,
}: CreateProjectDialogProps) {
  const inputRef = useRef<HTMLInputElement>(null)

  const handleSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault()
    const name = inputRef.current?.value.trim()
    if (name) {
      onCreate(name)
      onOpenChange(false)
    }
  }, [onCreate, onOpenChange])

  const handleOpenAutoFocus = useCallback((e: Event) => {
    e.preventDefault()
    setTimeout(() => {
      inputRef.current?.focus()
    }, 0)
  }, [])

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={`fixed inset-0 bg-black/50 backdrop-blur-sm z-50 ${DIALOG_OVERLAY_ANIM}`} />
        <Dialog.Content
          className={`fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 glass-panel rounded-xl p-6 w-full max-w-md shadow-2xl z-50 focus:outline-none ${DIALOG_CONTENT_ANIM}`}
          onOpenAutoFocus={handleOpenAutoFocus}
        >
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-full bg-primary/20">
                <FolderPlus className="h-4 w-4 text-primary" />
              </div>
              <Dialog.Title className="text-lg font-semibold">
                New Project
              </Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button aria-label="Close" className="p-1 rounded hover:bg-accent transition-colors">
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            Name the new project.
          </Dialog.Description>

          <form onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="w-full px-3 py-2 bg-background border border-border rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary/50 transition-all"
              placeholder="Project name..."
            />

            <div className="flex justify-end gap-3 mt-4">
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="px-4 py-2 text-sm rounded-lg hover:bg-accent transition-colors"
                >
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="submit"
                className="px-4 py-2 text-sm rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground transition-colors"
              >
                Create
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
})
