// @vitest-environment jsdom
//
// Keyboard behaviour of the chat row menu (audit 2026-11-12: U15, F7).
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

vi.mock('@/app/actions', () => ({
  getChatCost: vi.fn(() => new Promise(() => {})),
}))

import { ChatContextMenu } from '@/components/chat/ChatContextMenu'

// Radix DropdownMenu needs these pointer APIs which jsdom does not implement.
beforeAll(() => {
  Element.prototype.hasPointerCapture = vi.fn()
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(cleanup)

function renderInRow(onRowKeyDown: () => void, onRename = vi.fn()) {
  render(
    <div onKeyDown={onRowKeyDown}>
      <ChatContextMenu
        chatId={4}
        currentProjectId={null}
        projects={[]}
        onMove={vi.fn()}
        onRename={onRename}
        onArchive={vi.fn()}
        onDelete={vi.fn()}
      />
    </div>
  )
  return { onRename }
}

function openMenu() {
  const trigger = screen.getByRole('button', { name: 'Chat options' })
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
  fireEvent.pointerUp(trigger)
}

describe('ChatContextMenu — keys stay inside the menu (U15)', () => {
  it('keys pressed on an open menu reach neither the row nor the page', async () => {
    const onRowKeyDown = vi.fn()
    const onWindowKeyDown = vi.fn()
    window.addEventListener('keydown', onWindowKeyDown)
    try {
      const { onRename } = renderInRow(onRowKeyDown)
      openMenu()
      const item = await screen.findByRole('menuitem', { name: 'Rename' })
      fireEvent.keyDown(item, { key: 'ArrowDown' })
      fireEvent.keyDown(item, { key: 'r' })
      fireEvent.keyDown(item, { key: 'Enter' })
      expect(onRowKeyDown).not.toHaveBeenCalled()
      expect(onWindowKeyDown).not.toHaveBeenCalled()
      // The menu still works: Enter selected the item.
      expect(onRename).toHaveBeenCalledWith(4)
    } finally {
      window.removeEventListener('keydown', onWindowKeyDown)
    }
  })

  it('Enter, Space and ArrowDown on the trigger open the menu without reaching the row', () => {
    const onRowKeyDown = vi.fn()
    renderInRow(onRowKeyDown)
    const trigger = screen.getByRole('button', { name: 'Chat options' })
    for (const key of ['Enter', ' ', 'ArrowDown']) fireEvent.keyDown(trigger, { key })
    expect(onRowKeyDown).not.toHaveBeenCalled()
  })

  it('other keys on the trigger still reach the page (Ctrl+K opens the palette)', () => {
    const onRowKeyDown = vi.fn()
    renderInRow(onRowKeyDown)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Chat options' }), { key: 'k', ctrlKey: true })
    expect(onRowKeyDown).toHaveBeenCalledTimes(1)
  })
})

describe('ChatContextMenu — keyboard visibility (F7)', () => {
  it('the hover-revealed trigger is focusable and is revealed by keyboard focus on it or its row', () => {
    renderInRow(vi.fn())
    const trigger = screen.getByRole('button', { name: 'Chat options' })
    trigger.focus()
    expect(document.activeElement).toBe(trigger)
    expect(trigger.className).toContain('opacity-0')
    expect(trigger.className).toContain('focus-visible:opacity-100')
    expect(trigger.className).toContain('group-has-focus-visible:opacity-100')
  })

  it('a keyboard-highlighted menu item is shown the way a hovered one is', async () => {
    renderInRow(vi.fn())
    openMenu()
    const item = await screen.findByRole('menuitem', { name: 'Rename' })
    expect(item.className).toContain('hover:bg-accent')
    expect(item.className).toContain('focus:bg-accent')
  })
})
