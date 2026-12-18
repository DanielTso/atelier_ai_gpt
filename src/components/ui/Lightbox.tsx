'use client'

import * as Dialog from '@radix-ui/react-dialog'
import { motion, AnimatePresence } from 'framer-motion'
import { Download } from 'lucide-react'
import { useReturnFocus } from '@/hooks/useReturnFocus'

interface LightboxProps {
  url: string | null
  onClose: () => void
  onDownload?: () => void
}

export function Lightbox({ url, onClose, onDownload }: LightboxProps) {
  // A Radix dialog, like the app's others: Escape closes it, focus moves in and
  // is held there, the page behind is scroll-locked and hidden from assistive
  // technology, and focus returns to the thumbnail that opened it. forceMount
  // hands mounting to AnimatePresence so the fade-out still plays.
  const returnFocus = useReturnFocus()

  return (
    <Dialog.Root open={Boolean(url)} onOpenChange={(open) => { if (!open) onClose() }}>
      <AnimatePresence>
        {url && (
          <Dialog.Portal forceMount key="lightbox">
            <Dialog.Overlay forceMount asChild>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm"
              />
            </Dialog.Overlay>
            <Dialog.Content forceMount asChild {...returnFocus}>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 z-[100] flex items-center justify-center cursor-zoom-out focus:outline-none"
                onClick={onClose}
              >
                <Dialog.Title className="sr-only">Image preview</Dialog.Title>
                <Dialog.Description className="sr-only">
                  The image at full size. Press Escape or click outside the image to close.
                </Dialog.Description>
                {onDownload && (
                  <button
                    type="button"
                    onClick={e => { e.stopPropagation(); onDownload() }}
                    className="absolute top-4 right-4 bg-background/80 hover:bg-background rounded-lg p-2 text-foreground transition-colors"
                    aria-label="Download image"
                  >
                    <Download className="h-5 w-5" />
                  </button>
                )}
                {/* eslint-disable-next-line @next/next/no-img-element -- signed Supabase URL */}
                <img
                  src={url}
                  alt="Full size preview"
                  className="max-w-[90vw] max-h-[90vh] object-contain rounded-lg shadow-2xl"
                  onClick={e => e.stopPropagation()}
                />
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}
