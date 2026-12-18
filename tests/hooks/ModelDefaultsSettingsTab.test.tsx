// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import type { Model } from '@/types'

vi.mock('@/app/actions', () => ({
  getSetting: vi.fn(),
  setSettings: vi.fn(),
}))
const { toastError, toastSuccess } = vi.hoisted(() => ({ toastError: vi.fn(), toastSuccess: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: (...a: unknown[]) => toastSuccess(...a) } }))

import { getSetting, setSettings } from '@/app/actions'
import { ModelDefaultsSettingsTab } from '@/components/settings/ModelDefaultsSettingsTab'

const mockGetSetting = getSetting as ReturnType<typeof vi.fn>
const mockSetSettings = setSettings as ReturnType<typeof vi.fn>

describe('ModelDefaultsSettingsTab — save feedback (U17)', () => {
  beforeEach(() => {
    localStorage.clear()
    mockGetSetting.mockReset().mockResolvedValue(null)
    mockSetSettings.mockReset().mockResolvedValue(undefined)
    toastError.mockReset()
    toastSuccess.mockReset()
  })

  it('confirms a successful save and tells the page', async () => {
    const onSettingsChanged = vi.fn()
    render(<ModelDefaultsSettingsTab models={[]} onSettingsChanged={onSettingsChanged} />)
    fireEvent.click(await screen.findByRole('button', { name: /save defaults/i }))
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Defaults saved'))
    expect(onSettingsChanged).toHaveBeenCalled()
  })

  it('says so when the save fails, and does not report a change', async () => {
    mockSetSettings.mockRejectedValueOnce(new Error('db down'))
    const onSettingsChanged = vi.fn()
    render(<ModelDefaultsSettingsTab models={[]} onSettingsChanged={onSettingsChanged} />)
    fireEvent.click(await screen.findByRole('button', { name: /save defaults/i }))
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Couldn't save the defaults"))
    expect(onSettingsChanged).not.toHaveBeenCalled()
  })

})

// §2.5 low: "Use first available" (an empty pick) skipped the write, so a stale
// or retired default model survived every save. Fix round 1: a model list that
// is still loading, failed to load, or has no models of the saved one's provider
// (no Anthropic key) does not make a saved default stale.
const model = (id: string, name: string) => ({ model: id, name, provider: id.startsWith('claude') ? 'anthropic' : 'google' }) as unknown as Model
const OPUS = model('claude-opus-4-8', 'Claude Opus 4.8')
const SONNET = model('claude-sonnet-5', 'Claude Sonnet 5')
const IMAGE = model('gemini-3.1-flash-image', 'Nano Banana 2')

function modelWrites(): Array<{ key: string; value: string }> {
  const entries = (mockSetSettings.mock.calls.at(-1)?.[0] ?? []) as Array<{ key: string; value: string }>
  return entries.filter(e => e.key === 'default-model')
}
const select = () => screen.getByRole('combobox') as HTMLSelectElement

describe('ModelDefaultsSettingsTab — the saved default model', () => {
  beforeEach(() => {
    cleanup()
    mockGetSetting.mockReset().mockImplementation(async (key: string) => (key === 'default-model' ? 'claude-opus-4-8' : null))
    mockSetSettings.mockReset().mockResolvedValue(undefined)
  })

  it('keeps a saved default while the model list is empty (loading or failed), and shows it, not "Use first available"', async () => {
    render(<ModelDefaultsSettingsTab models={[]} />)
    await screen.findByRole('button', { name: /save defaults/i })
    expect(select().value).toBe('claude-opus-4-8')
    expect(select().selectedOptions[0].textContent).toMatch(/claude-opus-4-8/)
    fireEvent.change(screen.getByPlaceholderText(/You are a helpful assistant/), { target: { value: 'Be terse.' } })
    fireEvent.click(screen.getByRole('button', { name: /save defaults/i }))
    await waitFor(() => expect(mockSetSettings).toHaveBeenCalled())
    // Left as saved: no default-model write at all (Phase E review D6 — every() on
    // an empty list passed whatever was written).
    expect(modelWrites()).toEqual([])
    expect(mockSetSettings.mock.calls[0][0]).toContainEqual({ key: 'default-system-prompt', value: 'Be terse.' })
  })

  it('keeps a saved Claude default when the list has no Claude models (no Anthropic key yet)', async () => {
    render(<ModelDefaultsSettingsTab models={[IMAGE]} />)
    fireEvent.click(await screen.findByRole('button', { name: /save defaults/i }))
    await waitFor(() => expect(mockSetSettings).toHaveBeenCalled())
    // Left as saved: no default-model write at all (Phase E review D6 — every() on
    // an empty list passed whatever was written).
    expect(modelWrites()).toEqual([])
  })

  it('clears a stale default that the loaded list of its provider no longer has', async () => {
    mockGetSetting.mockImplementation(async (key: string) => (key === 'default-model' ? 'claude-retired-1' : null))
    render(<ModelDefaultsSettingsTab models={[OPUS, IMAGE]} />)
    fireEvent.click(await screen.findByRole('button', { name: /save defaults/i }))
    await waitFor(() => expect(mockSetSettings).toHaveBeenCalled())
    expect(modelWrites()).toEqual([{ key: 'default-model', value: '' }])
  })

  it('clears the default when the user picks "Use first available"', async () => {
    render(<ModelDefaultsSettingsTab models={[OPUS, SONNET]} />)
    await screen.findByRole('button', { name: /save defaults/i })
    expect(select().value).toBe('claude-opus-4-8')
    fireEvent.change(select(), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /save defaults/i }))
    await waitFor(() => expect(mockSetSettings).toHaveBeenCalled())
    expect(modelWrites()).toEqual([{ key: 'default-model', value: '' }])
  })

  it('shows the saved model once the list arrives, and saves it unchanged', async () => {
    const { rerender } = render(<ModelDefaultsSettingsTab models={[]} />)
    await screen.findByRole('button', { name: /save defaults/i })
    rerender(<ModelDefaultsSettingsTab models={[OPUS, SONNET]} />)
    await waitFor(() => expect(select().value).toBe('claude-opus-4-8'))
    expect(select().selectedOptions[0].textContent).toBe('Claude Opus 4.8')
    fireEvent.click(screen.getByRole('button', { name: /save defaults/i }))
    await waitFor(() => expect(mockSetSettings).toHaveBeenCalled())
    // Left as saved: no default-model write at all (Phase E review D6 — every() on
    // an empty list passed whatever was written).
    expect(modelWrites()).toEqual([])
  })

  it('still renders the form when loading the saved defaults fails', async () => {
    mockGetSetting.mockRejectedValue(new Error('db down'))
    render(<ModelDefaultsSettingsTab models={[]} />)
    expect(await screen.findByRole('button', { name: /save defaults/i })).toBeTruthy()
  })

  it('writes no default model when the saved one could not be read', async () => {
    mockGetSetting.mockRejectedValue(new Error('db down'))
    render(<ModelDefaultsSettingsTab models={[OPUS]} />)
    fireEvent.click(await screen.findByRole('button', { name: /save defaults/i }))
    await waitFor(() => expect(mockSetSettings).toHaveBeenCalled())
    expect(modelWrites()).toEqual([])
  })
})
