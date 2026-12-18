// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'

vi.mock('@/app/actions', () => ({
  getAllArtifacts: vi.fn(async () => ([
    { id: 1, chatId: 2, type: 'xlsx', title: 'Schedule', status: 'ready', downloadUrl: 'http://x/s.xlsx', createdAt: null, chatTitle: 'Planning', projectName: null },
  ])),
  createBlankArtifact: vi.fn(async () => ({ artifactId: 2 })),
}))

vi.mock('@/components/chat/ArtifactThumbnail', () => ({
  ArtifactThumbnail: () => <div data-testid="artifact-thumbnail" />,
}))

vi.mock('@/components/chat/ArtifactWorkspace', () => ({
  ArtifactWorkspace: () => <div data-testid="artifact-workspace" />,
}))

afterEach(cleanup)
import { ArtifactsView } from '@/components/chat/ArtifactsView'
import { createBlankArtifact } from '@/app/actions'

describe('ArtifactsView', () => {
  it('renders a gallery card for each fetched artifact', async () => {
    render(<ArtifactsView />)
    // The card (ArtifactGalleryCard) really mounted: title, its thumbnail, and the
    // xlsx -> "Spreadsheet" type label from ARTIFACT_TYPE_LABELS all appear.
    await waitFor(() => expect(screen.getByText('Schedule')).toBeTruthy())
    expect(screen.getByTestId('artifact-thumbnail')).toBeTruthy()
    expect(screen.getByText('Spreadsheet')).toBeTruthy()
  })

  // §2.5 low: the gallery dropdowns closed only on mouse-leave. Escape closes
  // them and hands focus back to the trigger.
  it.each([
    ['Filter by', 'Spreadsheet'],
    ['New artifact', 'Slides'],
  ])('Escape closes the %s dropdown and returns focus to its trigger', async (triggerName, optionName) => {
    render(<ArtifactsView />)
    await waitFor(() => expect(screen.getByText('Schedule')).toBeTruthy())
    const trigger = screen.getByRole('button', { name: new RegExp(triggerName) })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const option = screen.getByRole('button', { name: optionName })
    option.focus()
    fireEvent.keyDown(option, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: optionName })).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
  })

  // U16: createBlankArtifact also creates a host quick chat; the page must learn
  // about it (Recents, the chat header, the stale-id check) without a reload.
  it('reports the host chat of a new blank artifact', async () => {
    const chat = { id: 42, projectId: null, title: 'Untitled HTML artifact', archived: false }
    vi.mocked(createBlankArtifact).mockResolvedValueOnce({ artifactId: 2, chatId: 42, chat } as never)
    const onChatCreated = vi.fn()
    render(<ArtifactsView onChatCreated={onChatCreated} />)
    await waitFor(() => expect(screen.getByText('Schedule')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /New artifact/ }))
    fireEvent.click(screen.getByRole('button', { name: 'HTML' }))
    await waitFor(() => expect(onChatCreated).toHaveBeenCalledWith(chat))
  })

  it('filters the grid by the search query', async () => {
    render(<ArtifactsView />)
    await waitFor(() => expect(screen.getByText('Schedule')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText('Search artifacts...'), { target: { value: 'nonmatching' } })
    expect(screen.queryByText('Schedule')).toBeNull()
    expect(screen.getByText('No artifacts match your search.')).toBeTruthy()
  })
})
