import { describe, it, expect, vi, beforeEach } from 'vitest'

// The turn's generated images: collected as the generate_image tool uploads
// them, linked to the turn's reply row (or removed) once the turn has ended.
const mockLink = vi.fn<(chatId: number, messageId: number, text: string, images: unknown[]) => Promise<number>>()
const mockPathsSafeToRemove = vi.fn<(chatId: number, paths: string[]) => Promise<string[]>>()
const mockRemoveObjects = vi.fn<(paths: string[]) => Promise<void>>()

vi.mock('@/lib/chatTurnDb', () => ({
  linkGeneratedImages: (...a: Parameters<typeof mockLink>) => mockLink(...a),
  pathsSafeToRemove: (...a: Parameters<typeof mockPathsSafeToRemove>) => mockPathsSafeToRemove(...a),
}))
vi.mock('@/lib/storage', () => ({
  removeObjects: (...a: Parameters<typeof mockRemoveObjects>) => mockRemoveObjects(...a),
}))

import { createTurnImages } from '@/lib/image/turnImages'

const image = (name: string) => ({ storagePath: `attachments/7/generated/${name}`, mediaType: 'image/png', filename: 'generated-image.png', fileSize: 3 })

describe('createTurnImages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockLink.mockImplementation(async (_c, _m, _t, images) => images.length)
    mockPathsSafeToRemove.mockImplementation(async (_c, paths) => paths)
    mockRemoveObjects.mockResolvedValue(undefined)
  })

  it('links-at-turn-end: every image the tool reported goes to the reply row the turn owns, compare-and-set on its text', async () => {
    const turn = createTurnImages(7)
    expect(turn.add(image('a.png'))).toBe(true)
    expect(turn.add(image('b.png'))).toBe(true)

    await turn.settle({ id: 41, text: 'Here they are' })

    expect(mockLink).toHaveBeenCalledExactlyOnceWith(7, 41, 'Here they are', [image('a.png'), image('b.png')])
    expect(mockRemoveObjects).not.toHaveBeenCalled()
  })

  it('removes-when-no-row: a turn that owns no row (none written, or taken over or deleted) links nothing and removes its objects', async () => {
    const turn = createTurnImages(7)
    turn.add(image('a.png'))

    await turn.settle(null)

    expect(mockLink).not.toHaveBeenCalled()
    expect(mockPathsSafeToRemove).toHaveBeenCalledExactlyOnceWith(7, ['attachments/7/generated/a.png'])
    expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/a.png'])
  })

  it('removes-when-the-link-finds-the-row-taken: the compare-and-set matched nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mockLink.mockResolvedValue(0)
      const turn = createTurnImages(7)
      turn.add(image('a.png'))

      await turn.settle({ id: 41, text: 'Mine' })

      expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/a.png'])
    } finally {
      warn.mockRestore()
    }
  })

  it('insert-failure-removes-the-object (audit B20): a failed insert leaves no orphan behind', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mockLink.mockRejectedValue(new Error('db down'))
      const turn = createTurnImages(7)
      turn.add(image('a.png'))
      turn.add(image('b.png'))

      await expect(turn.settle({ id: 41, text: 'Mine' })).resolves.toBeUndefined()

      expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/a.png', 'attachments/7/generated/b.png'])
      expect(String(err.mock.calls[0]?.[0])).toMatch(/failed to link generated images/)
    } finally {
      err.mockRestore()
    }
  })

  it('keeps an image an artifact of the chat embeds (audit R4), and never rejects when Storage fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mockPathsSafeToRemove.mockResolvedValue(['attachments/7/generated/b.png'])
      mockRemoveObjects.mockRejectedValue(new Error('storage down'))
      const turn = createTurnImages(7)
      turn.add(image('a.png'))
      turn.add(image('b.png'))

      await expect(turn.settle(null)).resolves.toBeUndefined()

      expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/b.png'])
    } finally {
      warn.mockRestore()
    }
  })

  it('refuses-after-settle: an image uploaded after the turn ended is refused (the tool then removes it) and never linked', async () => {
    const turn = createTurnImages(7)
    await turn.settle({ id: 41, text: 'Stopped' })

    expect(turn.add(image('late.png'))).toBe(false)
    await turn.settle({ id: 41, text: 'Stopped' })

    expect(mockLink).not.toHaveBeenCalled()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
  })

  // Eager linking: a function killed mid-stream never reaches settle(), so an
  // image is linked as soon as the turn's row holds the text it was compared on.
  describe('links while the reply streams (rowWritten)', () => {
    const flush = () => new Promise(r => setTimeout(r, 0))

    it('links-once-the-row-is-written: an image added before the row exists is linked at the next write', async () => {
      const turn = createTurnImages(7)
      turn.add(image('a.png'))
      expect(mockLink).not.toHaveBeenCalled()

      turn.rowWritten({ id: 41, text: '' })
      await flush()
      expect(mockLink).toHaveBeenCalledExactlyOnceWith(7, 41, '', [image('a.png')])

      // Already linked: settle has nothing left to link or remove.
      await turn.settle({ id: 41, text: 'Done.' })
      expect(mockLink).toHaveBeenCalledOnce()
      expect(mockRemoveObjects).not.toHaveBeenCalled()
    })

    it('links-when-added-after-the-row-exists: compared on the text of the last write that landed', async () => {
      const turn = createTurnImages(7)
      turn.rowWritten({ id: 41, text: 'Here ' })
      await flush()
      expect(mockLink).not.toHaveBeenCalled()

      turn.add(image('a.png'))
      await flush()
      expect(mockLink).toHaveBeenCalledExactlyOnceWith(7, 41, 'Here ', [image('a.png')])
    })

    it('keeps-pending-when-the-row-moved-on: a link that lost the compare (a newer write landed) retries at the next write', async () => {
      mockLink.mockResolvedValueOnce(0)
      const turn = createTurnImages(7)
      turn.rowWritten({ id: 41, text: 'A' })
      turn.add(image('a.png'))
      await flush()
      turn.rowWritten({ id: 41, text: 'AB' })
      await flush()

      expect(mockLink.mock.calls.map(c => c[2])).toEqual(['A', 'AB'])
      await turn.settle({ id: 41, text: 'AB' })
      expect(mockLink).toHaveBeenCalledTimes(2)
      expect(mockRemoveObjects).not.toHaveBeenCalled()
    })

    it('never-overlaps-links: one link at a time, in order; an image added meanwhile goes in the next one', async () => {
      let finishFirst!: () => void
      mockLink.mockImplementationOnce(async (_c, _m, _t, images) => { await new Promise<void>(r => { finishFirst = r }); return images.length })
      const turn = createTurnImages(7)
      turn.rowWritten({ id: 41, text: 'A' })
      turn.add(image('a.png'))
      await flush()
      turn.add(image('b.png'))
      await flush()
      expect(mockLink).toHaveBeenCalledOnce()

      finishFirst()
      await turn.settle({ id: 41, text: 'A' })
      expect(mockLink.mock.calls.map(c => c[3])).toEqual([[image('a.png')], [image('b.png')]])
    })

    it('a failed eager link is not final: settle links what is still pending, and removes it only if that fails too', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        mockLink.mockRejectedValueOnce(new Error('db blip'))
        const turn = createTurnImages(7)
        turn.rowWritten({ id: 41, text: 'A' })
        turn.add(image('a.png'))
        await flush()
        expect(mockRemoveObjects).not.toHaveBeenCalled()

        await turn.settle({ id: 41, text: 'A' })
        expect(mockLink).toHaveBeenCalledTimes(2)
        expect(mockRemoveObjects).not.toHaveBeenCalled()
      } finally {
        warn.mockRestore()
        err.mockRestore()
      }
    })

    it('settle-null-leaves-eagerly-linked-images-to-the-takeover: only still-pending images are removed', async () => {
      const turn = createTurnImages(7)
      turn.rowWritten({ id: 41, text: 'A' })
      turn.add(image('linked.png'))
      await flush()
      mockLink.mockResolvedValue(0)
      turn.add(image('pending.png'))
      await flush()

      await turn.settle(null)

      // The linked one belongs to the row now: a regenerate or Delete that took the
      // row drops its attachment row and removes its object (replaceAssistantReply / deleteMessage).
      expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/pending.png'])
    })
  })

  it('does nothing for a turn without generated images', async () => {
    await createTurnImages(7).settle({ id: 41, text: 'Text only' })
    expect(mockLink).not.toHaveBeenCalled()
    expect(mockPathsSafeToRemove).not.toHaveBeenCalled()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
  })
})
