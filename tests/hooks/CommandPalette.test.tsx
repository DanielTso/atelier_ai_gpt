// @vitest-environment jsdom
//
// The command palette as a dialog (audit 2026-11-12: F10): a named dialog,
// Escape closes it, focus is held inside while open and returns to the opener.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { CommandPalette } from '@/components/ui/CommandPalette'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Harness({ onNewChat = vi.fn() }: { onNewChat?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open palette</button>
      <button type="button">Elsewhere</button>
      <CommandPalette
        open={open}
        onOpenChange={setOpen}
        onNewChat={onNewChat}
        onToggleTheme={vi.fn()}
        models={[]}
        selectedModel=""
        onModelChange={vi.fn()}
        projects={[]}
        standaloneChats={[{ id: 1, projectId: null, title: 'Steel RFI' }]}
        chats={[]}
        onSelectProject={vi.fn()}
        onSelectChat={vi.fn()}
        onSelectStandaloneChat={vi.fn()}
      />
    </>
  )
}

async function openFromButton() {
  const opener = screen.getByRole('button', { name: 'Open palette' })
  opener.focus()
  await act(async () => { fireEvent.click(opener) })
  return opener
}

describe('CommandPalette (F10)', () => {
  it('is a dialog named "Command palette", with a description', async () => {
    render(<Harness />)
    await openFromButton()
    const dialog = screen.getByRole('dialog', { name: 'Command palette' })
    const describedBy = dialog.getAttribute('aria-describedby')
    expect(describedBy && document.getElementById(describedBy)?.textContent).toBeTruthy()
    // The end-to-end specs locate the palette by its input placeholder.
    expect(screen.getByPlaceholderText('Type a command or search...')).toBeTruthy()
  })

  it('moves focus into the search input when it opens', async () => {
    render(<Harness />)
    await openFromButton()
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Type a command or search...'))
  })

  it('Escape closes it and returns focus to the opener', async () => {
    render(<Harness />)
    const opener = await openFromButton()
    await act(async () => {
      fireEvent.keyDown(screen.getByPlaceholderText('Type a command or search...'), { key: 'Escape' })
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    // Radix returns focus on the next tick.
    await waitFor(() => expect(document.activeElement).toBe(opener))
  })

  it('holds focus inside while open', async () => {
    render(<Harness />)
    await openFromButton()
    const dialog = screen.getByRole('dialog', { name: 'Command palette' })
    await act(async () => { screen.getByText('Elsewhere').focus() })
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('picking a command still runs it and closes the palette', async () => {
    const onNewChat = vi.fn()
    render(<Harness onNewChat={onNewChat} />)
    await openFromButton()
    await act(async () => { fireEvent.click(screen.getByText('New Chat')) })
    expect(onNewChat).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
