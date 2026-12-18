// @vitest-environment jsdom
import { StrictMode, useEffect, type ReactNode } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, renderHook, act } from '@testing-library/react'
import { useLocalStorage } from '@/hooks/useLocalStorage'

describe('useLocalStorage', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('returns initial value when nothing is stored', () => {
    const { result } = renderHook(() => useLocalStorage('key', 'initial'))
    expect(result.current[0]).toBe('initial')
  })

  it('reads stored value from localStorage', () => {
    window.localStorage.setItem('key', JSON.stringify('stored'))
    const { result } = renderHook(() => useLocalStorage('key', 'initial'))
    expect(result.current[0]).toBe('stored')
  })

  it('updates value', () => {
    const { result } = renderHook(() => useLocalStorage('key', 'initial'))
    act(() => {
      result.current[1]('updated')
    })
    expect(result.current[0]).toBe('updated')
  })

  it('supports updater function', () => {
    const { result } = renderHook(() => useLocalStorage('count', 0))
    act(() => {
      result.current[1]((prev) => prev + 1)
    })
    expect(result.current[0]).toBe(1)
  })

  it('handles complex objects', () => {
    const initial = { name: 'test', items: [1, 2, 3] }
    const { result } = renderHook(() => useLocalStorage('obj', initial))
    expect(result.current[0]).toEqual(initial)

    act(() => {
      result.current[1]({ name: 'updated', items: [4, 5] })
    })
    expect(result.current[0]).toEqual({ name: 'updated', items: [4, 5] })
  })

  it('falls back to initial value on malformed JSON', () => {
    window.localStorage.setItem('bad', 'not-valid-json{{{')
    const { result } = renderHook(() => useLocalStorage('bad', 'fallback'))
    expect(result.current[0]).toBe('fallback')
  })

  it('falls back to initial value when a stored value fails the validator', () => {
    // Valid JSON, wrong shape (a legacy/hand-edited entry) → must not be adopted.
    window.localStorage.setItem('shape', JSON.stringify('not-an-object'))
    const isObj = (v: unknown) => typeof v === 'object' && v !== null
    const { result } = renderHook(() => useLocalStorage('shape', { ok: true }, isObj))
    expect(result.current[0]).toEqual({ ok: true })
  })

  it('adopts a stored value that passes the validator', () => {
    window.localStorage.setItem('shape', JSON.stringify({ ok: false }))
    const isObj = (v: unknown) => typeof v === 'object' && v !== null
    const { result } = renderHook(() => useLocalStorage('shape', { ok: true }, isObj))
    expect(result.current[0]).toEqual({ ok: false })
  })

  it('syncs a set() to OTHER instances of the same key in the same tab', async () => {
    // Two mounted instances sharing one key (e.g. usePersonas' custom-personas in the
    // Settings tab AND the composer's PersonaSelector). Before the in-tab sync fix the
    // second instance stayed stale until reload — the `storage` event only fires in
    // OTHER tabs.
    const a = renderHook(() => useLocalStorage('shared', 'v0'))
    const b = renderHook(() => useLocalStorage('shared', 'v0'))

    await act(async () => {
      a.result.current[1]('v1')
    })

    expect(a.result.current[0]).toBe('v1')
    expect(b.result.current[0]).toBe('v1')
    expect(window.localStorage.getItem('shared')).toBe(JSON.stringify('v1'))
  })

  it('re-hydrates when the key changes to one with a stored value', () => {
    window.localStorage.setItem('k-b', JSON.stringify('bee'))
    const { result, rerender } = renderHook(
      ({ k }: { k: string }) => useLocalStorage(k, 'init'),
      { initialProps: { k: 'k-a' } },
    )
    expect(result.current[0]).toBe('init')
    rerender({ k: 'k-b' })
    expect(result.current[0]).toBe('bee')
  })

  it('resets to the initial value on a key change to an empty bucket (no carry-over, no phantom write)', () => {
    const { result, rerender } = renderHook(
      ({ k }: { k: string }) => useLocalStorage(k, 'init'),
      { initialProps: { k: 'k-a' } },
    )
    act(() => result.current[1]('touched'))
    expect(window.localStorage.getItem('k-a')).toBe(JSON.stringify('touched'))
    // 'k-b' has no entry: the previous key's value must NOT leak in, and the
    // reset must not be persisted as a phantom entry under the new key.
    rerender({ k: 'k-b' })
    expect(result.current[0]).toBe('init')
    expect(window.localStorage.getItem('k-b')).toBeNull()
  })

  it('in-tab sync respects the validator and does not echo-loop on objects', async () => {
    const isObj = (v: unknown) => typeof v === 'object' && v !== null
    const a = renderHook(() => useLocalStorage<{ n: number }>('obj-shared', { n: 0 }, isObj))
    const b = renderHook(() => useLocalStorage<{ n: number }>('obj-shared', { n: 0 }, isObj))

    await act(async () => {
      a.result.current[1]({ n: 1 })
    })
    // Both instances converge on the new object; a further tick must not thrash state.
    expect(a.result.current[0]).toEqual({ n: 1 })
    expect(b.result.current[0]).toEqual({ n: 1 })
    const settled = b.result.current[0]
    await act(async () => { await new Promise(r => setTimeout(r, 10)) })
    expect(b.result.current[0]).toBe(settled)
  })

  // A value is persisted only when set() was called: adopting from storage (mount, key
  // change, `storage` event, in-tab sync) never writes back and never re-broadcasts.
  describe('writes only what set() was called with', () => {
    const syncEvents = (spy: ReturnType<typeof vi.spyOn>) =>
      spy.mock.calls.filter(([e]: unknown[]) => (e as Event).type === 'local-storage')
    let setItemSpy: ReturnType<typeof vi.spyOn>
    let dispatchSpy: ReturnType<typeof vi.spyOn>

    // Seed first, THEN spy, so the seeding write is not counted.
    const spyOnWrites = () => {
      setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
      dispatchSpy = vi.spyOn(window, 'dispatchEvent')
    }
    const storageEvent = (key: string, newValue: string) =>
      act(() => {
        window.dispatchEvent(new StorageEvent('storage', { key, newValue }))
      })

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('mounting over a stored value performs no write and no broadcast', () => {
      window.localStorage.setItem('port', JSON.stringify(700))
      spyOnWrites()
      const { result } = renderHook(() => useLocalStorage('port', 448))
      expect(result.current[0]).toBe(700)
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(syncEvents(dispatchSpy)).toHaveLength(0)
    })

    it('mounting over a stored object performs no write and no broadcast', () => {
      window.localStorage.setItem('o', JSON.stringify({ n: 700 }))
      spyOnWrites()
      const { result } = renderHook(() => useLocalStorage('o', { n: 448 }))
      expect(result.current[0]).toEqual({ n: 700 })
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(syncEvents(dispatchSpy)).toHaveLength(0)
    })

    it('mounting over an empty bucket performs no write', () => {
      spyOnWrites()
      renderHook(() => useLocalStorage('empty', 448))
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(window.localStorage.getItem('empty')).toBeNull()
    })

    it('two instances of one key mounted together over a stored value perform no write', () => {
      window.localStorage.setItem('twin', JSON.stringify(700))
      spyOnWrites()
      const a = renderHook(() => useLocalStorage('twin', 448))
      const b = renderHook(() => useLocalStorage('twin', 448))
      expect(a.result.current[0]).toBe(700)
      expect(b.result.current[0]).toBe(700)
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(syncEvents(dispatchSpy)).toHaveLength(0)
    })

    it('after such a mount, one set() produces exactly one write and one broadcast', () => {
      window.localStorage.setItem('port', JSON.stringify(700))
      spyOnWrites()
      const { result } = renderHook(() => useLocalStorage('port', 448))
      act(() => result.current[1](500))
      expect(result.current[0]).toBe(500)
      expect(setItemSpy).toHaveBeenCalledTimes(1)
      expect(setItemSpy).toHaveBeenCalledWith('port', JSON.stringify(500))
      expect(syncEvents(dispatchSpy)).toHaveLength(1)
    })

    it('adopting a `storage` event from another tab performs no write', () => {
      window.localStorage.setItem('port', JSON.stringify(700))
      const { result } = renderHook(() => useLocalStorage('port', 448))
      spyOnWrites()
      storageEvent('port', JSON.stringify(900))
      expect(result.current[0]).toBe(900)
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(syncEvents(dispatchSpy)).toHaveLength(0)
    })

    it('a set() Object.is-equal to the state (no render) does not make a later adopted value get written', () => {
      const { result } = renderHook(() => useLocalStorage('port', 448))
      spyOnWrites()
      act(() => result.current[1](448))
      storageEvent('port', JSON.stringify(900))
      expect(result.current[0]).toBe(900)
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(syncEvents(dispatchSpy)).toHaveLength(0)
    })

    it('a functional updater returning the same primitive writes nothing, and a later adoption is not written', () => {
      window.localStorage.setItem('port', JSON.stringify(700))
      const { result } = renderHook(() => useLocalStorage('port', 448))
      spyOnWrites()
      act(() => result.current[1](prev => prev))
      expect(setItemSpy).not.toHaveBeenCalled()
      storageEvent('port', JSON.stringify(900))
      expect(result.current[0]).toBe(900)
      expect(setItemSpy).not.toHaveBeenCalled()
    })

    it('a set() batched with a key change never lands under the new key, and does not leak a flag to it', () => {
      window.localStorage.setItem('k-b', JSON.stringify('bee'))
      const { result, rerender } = renderHook(
        ({ k }: { k: string }) => useLocalStorage(k, 'init'),
        { initialProps: { k: 'k-a' } },
      )
      spyOnWrites()
      act(() => {
        result.current[1]('touched')
        rerender({ k: 'k-b' })
      })
      expect(result.current[0]).toBe('bee')
      expect(window.localStorage.getItem('k-b')).toBe(JSON.stringify('bee'))
      expect(setItemSpy).not.toHaveBeenCalled()
      // Nothing is left raised: an adoption on the new key is still not written.
      storageEvent('k-b', JSON.stringify('sea'))
      expect(result.current[0]).toBe('sea')
      expect(setItemSpy).not.toHaveBeenCalled()
    })

    // A child's mount effect runs BEFORE the parent hook's effects in the same flush,
    // so its set() is raised while the hook is still on its initial committed state.
    const SetOnMount = ({ set, value }: { set: (v: number) => void; value: number }) => {
      useEffect(() => {
        set(value)
      }, [set, value])
      return null
    }
    const Parent = ({ value }: { value: number }) => {
      const [, set] = useLocalStorage('k', 448)
      return <SetOnMount set={set} value={value} />
    }

    it("a set() from a child's mount effect over an empty bucket is persisted (once, one broadcast)", () => {
      spyOnWrites()
      render(<Parent value={500} />)
      expect(window.localStorage.getItem('k')).toBe(JSON.stringify(500))
      expect(setItemSpy).toHaveBeenCalledTimes(1)
      expect(syncEvents(dispatchSpy)).toHaveLength(1)
    })

    it("a set() from a child's mount effect over a stored value: the stored value wins, nothing is written", () => {
      window.localStorage.setItem('k', JSON.stringify(700))
      spyOnWrites()
      render(<Parent value={500} />)
      expect(window.localStorage.getItem('k')).toBe(JSON.stringify(700))
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(syncEvents(dispatchSpy)).toHaveLength(0)
    })

    it('mounting over a stored value under StrictMode (double-invoked effects) performs no write', () => {
      window.localStorage.setItem('port', JSON.stringify(700))
      spyOnWrites()
      const wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>
      const { result } = renderHook(() => useLocalStorage('port', 448), { wrapper })
      expect(result.current[0]).toBe(700)
      expect(setItemSpy).not.toHaveBeenCalled()
      expect(syncEvents(dispatchSpy)).toHaveLength(0)
      act(() => result.current[1](500))
      expect(setItemSpy).toHaveBeenCalledTimes(1)
    })
  })
})
