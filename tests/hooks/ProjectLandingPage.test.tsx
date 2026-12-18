// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ProjectLandingPage } from '@/components/chat/ProjectLandingPage'

// The context rail fetches suggestions/documents — out of scope for these tests.
vi.mock('@/components/chat/ProjectContextRail', () => ({
  ProjectContextRail: () => null,
}))

// Radix DropdownMenu needs these pointer APIs which jsdom does not implement.
beforeAll(() => {
  Element.prototype.hasPointerCapture = vi.fn()
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
})

beforeEach(() => window.localStorage.clear())
afterEach(cleanup)

const PROJECT = { id: 3, name: 'Drover_HUB', memory: null, instructions: null }
const PROJECTS = [
  { id: 3, name: 'Drover_HUB' },
  { id: 4, name: 'CapRock_HUB' },
]
const PREVIEWS = [
  { id: 12, title: 'Storm sheets', preview: 'list every storm sheet', createdAt: new Date('2026-07-10') },
  { id: 13, title: 'RFI log', preview: null, createdAt: new Date('2026-07-11') },
]

function renderPage(overrides: Partial<React.ComponentProps<typeof ProjectLandingPage>> = {}) {
  const chatActions = {
    moveChat: vi.fn(),
    renameChat: vi.fn(),
    archiveChat: vi.fn(),
    deleteChat: vi.fn(),
  }
  const props = {
    project: PROJECT,
    projects: PROJECTS,
    chatPreviews: PREVIEWS,
    loading: false,
    composer: <div data-testid="composer" />,
    onSelectChat: vi.fn(),
    // The rail (mocked above) is the only reader of the document list.
    docs: {} as React.ComponentProps<typeof ProjectLandingPage>['docs'],
    onAddFiles: vi.fn(),
    onSaveContext: vi.fn(),
    onDeleteProject: vi.fn(),
    onBack: vi.fn(),
    onRename: vi.fn(),
    chatActions,
    ...overrides,
  }
  render(<ProjectLandingPage {...props} />)
  return { ...props, chatActions }
}

function openChatMenu(index: number) {
  const triggers = screen.getAllByRole('button', { name: 'Chat options' })
  fireEvent.pointerDown(triggers[index], { button: 0, ctrlKey: false })
  fireEvent.pointerUp(triggers[index])
}

describe('ProjectLandingPage header menu', () => {
  it('opens the project settings from the header menu', () => {
    const onOpenProjectSettings = vi.fn()
    renderPage({ onOpenProjectSettings })
    const trigger = screen.getByRole('button', { name: 'Project options for Drover_HUB' })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    fireEvent.pointerUp(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Project settings' }))
    expect(onOpenProjectSettings).toHaveBeenCalledWith(3)
  })
})

describe('ProjectLandingPage chat rows', () => {
  it('renders a context-menu trigger per chat row', () => {
    renderPage()
    expect(screen.getAllByRole('button', { name: 'Chat options' })).toHaveLength(2)
  })

  it('opens a chat when the row body is clicked', () => {
    const { onSelectChat, chatActions } = renderPage()
    fireEvent.click(screen.getByText('Storm sheets'))
    expect(onSelectChat).toHaveBeenCalledWith(12)
    expect(chatActions.renameChat).not.toHaveBeenCalled()
    expect(chatActions.deleteChat).not.toHaveBeenCalled()
  })

  // F11: the row's keyboard entry point is a native button (Enter and Space
  // click it; jsdom has no key-to-click synthesis, so the click is fired
  // directly) that sits beside the menu trigger instead of containing it.
  it('opens a chat from the keyboard through the row title button, once', () => {
    const { onSelectChat } = renderPage()
    const title = screen.getByRole('button', { name: 'RFI log' })
    expect(title.tagName).toBe('BUTTON')
    title.focus()
    expect(document.activeElement).toBe(title)
    fireEvent.click(title)
    expect(onSelectChat).toHaveBeenCalledTimes(1)
    expect(onSelectChat).toHaveBeenCalledWith(13)
  })

  it('nests no interactive element inside another', () => {
    renderPage()
    expect(document.querySelector('[role="button"] button')).toBeNull()
    expect(document.querySelector('button button')).toBeNull()
  })

  // U15: keys that open the row's chat menu used to bubble to the row's
  // Enter/Space handler and open the chat as well.
  it('Enter on the chat menu trigger opens the menu, not the chat', async () => {
    const { onSelectChat } = renderPage()
    const trigger = screen.getAllByRole('button', { name: 'Chat options' })[0]
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Rename' }), { key: 'ArrowDown' })
    expect(onSelectChat).not.toHaveBeenCalled()
  })

  it('does not open the chat when the menu trigger is clicked', () => {
    const { onSelectChat } = renderPage()
    const triggers = screen.getAllByRole('button', { name: 'Chat options' })
    fireEvent.click(triggers[0])
    expect(onSelectChat).not.toHaveBeenCalled()
  })

  it('fires renameChat from the menu', () => {
    const { chatActions, onSelectChat } = renderPage()
    openChatMenu(0)
    fireEvent.click(screen.getByText('Rename'))
    expect(chatActions.renameChat).toHaveBeenCalledWith(12)
    expect(onSelectChat).not.toHaveBeenCalled()
  })

  it('fires deleteChat from the menu', () => {
    const { chatActions } = renderPage()
    openChatMenu(1)
    fireEvent.click(screen.getByText('Delete'))
    expect(chatActions.deleteChat).toHaveBeenCalledWith(13)
  })

  it('fires archiveChat from the menu', () => {
    const { chatActions } = renderPage()
    openChatMenu(0)
    fireEvent.click(screen.getByText('Archive'))
    expect(chatActions.archiveChat).toHaveBeenCalledWith(12)
  })
})
