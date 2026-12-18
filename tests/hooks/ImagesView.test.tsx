// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react'

// --- Mocks (must be before any imports that use them) ---

vi.mock('@/lib/download', () => ({
  downloadFile: vi.fn(async () => {}),
  imageExt: vi.fn((mediaType: string | null | undefined) => {
    const sub = (mediaType ?? '').split('/')[1]?.toLowerCase()
    if (!sub) return 'png'
    return sub === 'jpeg' ? 'jpg' : sub
  }),
}))

vi.mock('@/app/actions', () => ({
  getGeneratedImages: vi.fn(async () => ([
    {
      id: 1,
      projectId: null,
      prompt: 'A red sunset over mountains',
      aspectRatio: '1:1',
      mediaType: 'image/webp',
      url: 'https://example.com/img1.webp',
      fileSize: 12345,
      createdAt: new Date('2026-06-28'),
    },
    {
      id: 2,
      projectId: 3,
      prompt: 'Blueprint of a steel frame building',
      aspectRatio: '16:9',
      mediaType: 'image/webp',
      url: 'https://example.com/img2.webp',
      fileSize: 67890,
      createdAt: new Date('2026-06-27'),
    },
  ])),
  deleteGeneratedImage: vi.fn(async () => {}),
}))

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() } }))

afterEach(cleanup)

import { ImagesView } from '@/components/chat/ImagesView'
import { getGeneratedImages } from '@/app/actions'
import { downloadFile } from '@/lib/download'

const PROJECTS = [
  { id: 3, name: 'Drover_HUB' },
  { id: 4, name: 'CapRock_HUB' },
]

describe('ImagesView', () => {
  beforeEach(() => {
    vi.mocked(getGeneratedImages).mockClear()
    // Reset to a fresh resolved value
    vi.mocked(getGeneratedImages).mockResolvedValue([
      {
        id: 1, projectId: null, prompt: 'A red sunset over mountains',
        aspectRatio: '1:1', mediaType: 'image/webp',
        url: 'https://example.com/img1.webp', fileSize: 12345, createdAt: new Date('2026-06-28'),
      },
      {
        id: 2, projectId: 3, prompt: 'Blueprint of a steel frame building',
        aspectRatio: '16:9', mediaType: 'image/webp',
        url: 'https://example.com/img2.webp', fileSize: 67890, createdAt: new Date('2026-06-27'),
      },
    ])
  })

  it('renders seeded images in the gallery', async () => {
    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())
    expect(screen.getByText('Blueprint of a steel frame building')).toBeTruthy()
  })

  it('posts to /api/images/generate and prepends the returned image', async () => {
    const newImage = {
      id: 99, projectId: null, prompt: 'New generated image',
      aspectRatio: '1:1', mediaType: 'image/webp',
      url: 'https://example.com/new.webp', fileSize: 1000, createdAt: new Date(),
    }
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ image: newImage }),
    } as Response))

    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())

    const textarea = screen.getByPlaceholderText('Describe your image')
    fireEvent.change(textarea, { target: { value: 'New generated image' } })
    const generateButton = screen.getByRole('button', { name: /generate/i })
    await act(async () => { fireEvent.click(generateButton) })

    await waitFor(() => expect(screen.getByText('New generated image')).toBeTruthy())
    expect(global.fetch).toHaveBeenCalledWith('/api/images/generate', expect.objectContaining({
      method: 'POST',
    }))
  })

  // IME: Ctrl/Cmd+Enter that confirms a composition candidate must not generate.
  it('Ctrl+Enter in the prompt generates, but not while an IME composition is open', async () => {
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ image: {
        id: 98, projectId: null, prompt: 'x', aspectRatio: '1:1', mediaType: 'image/webp',
        url: 'https://example.com/x.webp', fileSize: 1, createdAt: new Date(),
      } }),
    } as Response))
    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())
    const textarea = screen.getByPlaceholderText('Describe your image')
    fireEvent.change(textarea, { target: { value: 'ゆうひ' } })
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, isComposing: true, keyCode: 229 })
    expect(global.fetch).not.toHaveBeenCalled()
    await act(async () => { fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true }) })
    expect(global.fetch).toHaveBeenCalledWith('/api/images/generate', expect.objectContaining({ method: 'POST' }))
  })

  it('shows the no-key hint on 503 from generate', async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    } as Response))

    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())

    fireEvent.change(screen.getByPlaceholderText('Describe your image'), { target: { value: 'test' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /generate/i })) })

    await waitFor(() => expect(screen.getByText(/No Gemini API key configured/i)).toBeTruthy())
  })

  it('download button is a <button> (not <a download>) and calls downloadFile', async () => {
    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())

    // Download buttons are rendered by ImageCard (aria-label="Download image")
    const downloadButtons = screen.getAllByRole('button', { name: /download image/i })
    expect(downloadButtons.length).toBeGreaterThan(0)

    // Ensure none are anchor elements
    downloadButtons.forEach(btn => {
      expect(btn.tagName).toBe('BUTTON')
    })

    // Click the first download button and verify downloadFile was called
    const mockedDownload = vi.mocked(downloadFile)
    mockedDownload.mockClear()
    await act(async () => { fireEvent.click(downloadButtons[0]!) })
    expect(mockedDownload).toHaveBeenCalledTimes(1)
    expect(mockedDownload.mock.calls[0]![0]).toBe('https://example.com/img1.webp')
    expect(mockedDownload.mock.calls[0]![1]).toMatch(/^atelier-image-1\.webp$/)
  })

  // F17: a project filter with no images used to hide the filter row itself,
  // leaving no way back to "All".
  it('keeps the filter row when a filter has no images, so "All" is still reachable', async () => {
    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())
    vi.mocked(getGeneratedImages).mockResolvedValueOnce([])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CapRock_HUB' })) })
    await waitFor(() => expect(vi.mocked(getGeneratedImages).mock.calls.at(-1)![0]).toBe(4))
    expect(await screen.findByText('No images here yet.')).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'All' })) })
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())
  })

  // Also noted: a new image was prepended whatever the active filter.
  it('does not prepend a new image that the active filter excludes', async () => {
    const standaloneImage = {
      id: 99, projectId: null, prompt: 'Standalone sketch', aspectRatio: '1:1', mediaType: 'image/webp',
      url: 'https://example.com/new.webp', fileSize: 1000, createdAt: new Date(),
    }
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ image: standaloneImage }) } as Response))
    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())
    vi.mocked(getGeneratedImages).mockResolvedValueOnce([
      { id: 2, projectId: 3, prompt: 'Blueprint of a steel frame building', aspectRatio: '16:9', mediaType: 'image/webp', url: 'https://example.com/img2.webp', fileSize: 67890, createdAt: new Date('2026-06-27') },
    ])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Drover_HUB' })) })
    await waitFor(() => expect(screen.queryByText('A red sunset over mountains')).toBeNull())

    fireEvent.change(screen.getByPlaceholderText('Describe your image'), { target: { value: 'Standalone sketch' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /generate/i })) })
    await waitFor(() => expect(global.fetch).toHaveBeenCalled())
    expect(screen.queryByText('Standalone sketch')).toBeNull()
    expect(screen.getByText('Blueprint of a steel frame building')).toBeTruthy()
  })

  // Also noted: every 503 read as "no Gemini key", including "storage not configured".
  it('tells a missing storage configuration apart from a missing Gemini key', async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'Image storage is not configured.', reason: 'storage-not-configured' }),
    } as Response))
    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText('Describe your image'), { target: { value: 'test' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /generate/i })) })
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Image storage is not configured.'))
    expect(screen.queryByText(/No Gemini API key configured/i)).toBeNull()
  })

  it('re-calls getGeneratedImages with the right arg when filter changes', async () => {
    render(<ImagesView projects={PROJECTS} />)
    await waitFor(() => expect(screen.getByText('A red sunset over mountains')).toBeTruthy())

    const callsBefore = vi.mocked(getGeneratedImages).mock.calls.length

    // Filter to standalone (null)
    fireEvent.click(screen.getByRole('button', { name: 'Standalone' }))
    await waitFor(() => expect(vi.mocked(getGeneratedImages).mock.calls.length).toBeGreaterThan(callsBefore))
    const standaloneCall = vi.mocked(getGeneratedImages).mock.calls.at(-1)!
    expect(standaloneCall[0]).toBeNull()

    // Filter to a specific project (id=3)
    fireEvent.click(screen.getByRole('button', { name: 'Drover_HUB' }))
    await waitFor(() => expect(vi.mocked(getGeneratedImages).mock.calls.length).toBeGreaterThan(callsBefore + 1))
    const projectCall = vi.mocked(getGeneratedImages).mock.calls.at(-1)!
    expect(projectCall[0]).toBe(3)

    // Filter to All (undefined)
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    await waitFor(() => expect(vi.mocked(getGeneratedImages).mock.calls.length).toBeGreaterThan(callsBefore + 2))
    const allCall = vi.mocked(getGeneratedImages).mock.calls.at(-1)!
    expect(allCall[0]).toBeUndefined()
  })
})
