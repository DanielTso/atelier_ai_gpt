// Drag-to-resize for a panel edge (the artifact workspace, the project rail).
// The panel follows the pointer through `onPreview` (local state, no storage);
// the persisted width — a localStorage write plus a same-tab broadcast to every
// other reader of the key — is committed when the drag ends, and at most every
// `commitEveryMs` while it runs if a caller needs the width live (audit F13).
// A drag ends on pointerup AND pointercancel (a touch taken over by scrolling, a
// lost pointer): without the latter it kept resizing on later moves.

export function startDragResize({ widthAt, onPreview, onCommit, commitEveryMs, onEnd }: {
  /** The (clamped) width for a pointer at `clientX`. */
  widthAt: (clientX: number) => number
  /** The width to show while dragging; null once the drag has ended. */
  onPreview: (width: number | null) => void
  /** Persist a width. */
  onCommit: (width: number) => void
  /** Also commit while dragging, at most this often. Omit: only at the end. */
  commitEveryMs?: number
  onEnd?: () => void
}): void {
  let last: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const onMove = (ev: PointerEvent) => {
    last = widthAt(ev.clientX)
    onPreview(last)
    if (commitEveryMs != null && timer == null) {
      timer = setTimeout(() => {
        timer = null
        if (last != null) onCommit(last)
      }, commitEveryMs)
    }
  }
  const end = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    if (timer != null) clearTimeout(timer)
    timer = null
    if (last != null) onCommit(last)
    onPreview(null)
    onEnd?.()
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}
