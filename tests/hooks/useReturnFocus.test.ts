// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useReturnFocus } from '@/hooks/useReturnFocus'

function button(label: string) {
  const el = document.createElement('button')
  el.textContent = label
  document.body.appendChild(el)
  return el
}

describe('useReturnFocus', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it('returns focus to the element that opened the dialog', () => {
    const opener = button('Open')
    const inside = button('Inside')
    const { result } = renderHook(() => useReturnFocus())
    opener.focus()
    result.current.onOpenAutoFocus()
    inside.focus()
    const close = new Event('close', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    expect(document.activeElement).toBe(opener)
    expect(close.defaultPrevented).toBe(true)
  })

  // Phase E review D1: under React StrictMode (development) Radix's focus scope
  // runs its effect twice on open, firing a close-autofocus for the first cycle
  // without a second open-autofocus. Clearing the opener there sent the REAL
  // close's focus to <body>.
  it('still returns focus on the real close after a StrictMode double effect cycle', () => {
    const opener = button('Open')
    const inside = button('Inside')
    const { result } = renderHook(() => useReturnFocus())
    opener.focus()
    result.current.onOpenAutoFocus()
    inside.focus()
    // StrictMode's simulated unmount of the first effect cycle.
    result.current.onCloseAutoFocus(new Event('close', { cancelable: true }))
    // The second cycle mounts with focus already inside the dialog: no open event.
    inside.focus()
    const close = new Event('close', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    expect(document.activeElement).toBe(opener)
    expect(close.defaultPrevented).toBe(true)
  })

  it('leaves focus to Radix when the opener is gone', () => {
    const opener = button('Open')
    const { result } = renderHook(() => useReturnFocus())
    opener.focus()
    result.current.onOpenAutoFocus()
    opener.remove()
    const close = new Event('close', { cancelable: true })
    result.current.onCloseAutoFocus(close)
    expect(close.defaultPrevented).toBe(false)
  })
})
