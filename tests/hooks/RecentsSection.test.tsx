// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { RecentsSection } from '@/components/chat/sidebar/RecentsSection'
import { SidebarActionsProvider } from '@/components/chat/sidebar/SidebarActionsContext'
import type { SidebarActions } from '@/components/chat/sidebar/types'

afterEach(cleanup)

const noopActions = new Proxy({}, { get: () => () => {} }) as SidebarActions

describe('RecentsSection', () => {
  it('renders a Recents header and one row per chat', () => {
    const chats = [
      { id: 1, projectId: null, title: 'Alpha chat' },
      { id: 2, projectId: 5, title: 'Beta chat' },
    ]
    render(
      <SidebarActionsProvider actions={noopActions}>
        <RecentsSection chats={chats} activeChatId={null} projects={[]} />
      </SidebarActionsProvider>
    )
    expect(screen.getByText('Recents')).toBeTruthy()
    expect(screen.getByText('Alpha chat')).toBeTruthy()
    expect(screen.getByText('Beta chat')).toBeTruthy()
  })

  // F11: a recent chat row is reachable from the keyboard (a native button
  // inside the row; its click bubbles to the row's handler exactly once).
  it('each row has a keyboard-reachable button that selects the chat once', () => {
    const selectStandaloneChat = vi.fn()
    const actions = new Proxy({ selectStandaloneChat } as Record<PropertyKey, unknown>, {
      get: (t, k) => (k in t ? t[k] : () => {}),
    }) as unknown as SidebarActions
    render(
      <SidebarActionsProvider actions={actions}>
        <RecentsSection chats={[{ id: 1, projectId: null, title: 'Alpha chat' }]} activeChatId={null} projects={[]} />
      </SidebarActionsProvider>
    )
    const row = screen.getByRole('button', { name: 'Alpha chat' })
    row.focus()
    expect(document.activeElement).toBe(row)
    fireEvent.click(row)
    expect(selectStandaloneChat).toHaveBeenCalledTimes(1)
    expect(selectStandaloneChat).toHaveBeenCalledWith(1)
  })
})
