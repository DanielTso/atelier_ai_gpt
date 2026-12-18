import { useCallback, useRef } from 'react'

/**
 * Focus return for a Radix dialog that is opened without a `Dialog.Trigger`
 * (a keyboard shortcut, a card, a thumbnail). Radix hands focus back on close
 * only to its own trigger, so such a dialog otherwise drops focus to <body>.
 *
 * Pass both handlers to `Dialog.Content`: the element that had focus when the
 * dialog opened gets it back when the dialog closes, if it is still on the
 * page. Radix's own first-field focus on open is left alone.
 */
export function useReturnFocus() {
  const openerRef = useRef<HTMLElement | null>(null)

  const onOpenAutoFocus = useCallback(() => {
    const active = document.activeElement
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
  }, [])

  const onCloseAutoFocus = useCallback((event: Event) => {
    const opener = openerRef.current
    openerRef.current = null
    if (opener?.isConnected) {
      event.preventDefault()
      opener.focus()
    }
  }, [])

  return { onOpenAutoFocus, onCloseAutoFocus }
}
