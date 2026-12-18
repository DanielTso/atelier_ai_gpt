import { describe, it, expect, vi, beforeEach } from 'vitest'

// The turn's generated images: collected as the generate_image tool uploads
// them, linked to the turn's reply row (or removed) once the turn has ended.
const mockLink = vi.fn<(chatId: number, messageId: number, text: string, images: unknown[]) => Promise<number>>()
const mockPathsSafeToRemove = vi.fn<(chatId: number, paths: string[]) => Promise<string[]>>()
const mockRemoveObjects = vi.fn<(paths: string[]) => Promise<void>>()
const mockUnlink = vi.fn<(chatId: number, paths: string[]) => Promise<number>>()
const mockPathsInUse = vi.fn<(paths: string[]) => Promise<string[]>>()

vi.mock('@/lib/chatTurnDb', () => ({
  linkGeneratedImages: (...a: Parameters<typeof mockLink>) => mockLink(...a),
  pathsSafeToRemove: (...a: Parameters<typeof mockPathsSafeToRemove>) => mockPathsSafeToRemove(...a),
  unlinkGeneratedImages: (...a: Parameters<typeof mockUnlink>) => mockUnlink(...a),
  attachmentPathsInUse: (...a: Parameters<typeof mockPathsInUse>) => mockPathsInUse(...a),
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
    mockUnlink.mockResolvedValue(0)
    mockPathsInUse.mockResolvedValue([])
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

    // Review fix round 1, Critical 1: an eager link can pass its compare while a
    // media-first regenerate holds the same '' text; the turn learns it lost the
    // row only later. Everything it uploaded is taken back.
    it('superseded-undoes-its-links: settle(null) unlinks every image the turn uploaded, linked or not, then removes them', async () => {
      const turn = createTurnImages(7)
      turn.rowWritten({ id: 41, text: '' })
      turn.add(image('linked.png'))
      await flush()
      mockLink.mockResolvedValue(0)
      turn.add(image('pending.png'))
      await flush()

      await turn.settle(null)

      const both = ['attachments/7/generated/linked.png', 'attachments/7/generated/pending.png']
      expect(mockUnlink).toHaveBeenCalledExactlyOnceWith(7, both)
      expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(both)
    })

    // Fix round 2: an owned turn never takes back what it linked. A final write
    // that committed but threw leaves the recorder's text one write behind the
    // row: the pending image is linked on the text the turn last tried to write.
    it('lost-ack-on-final-write-links-on-the-attempted-text: linked images stay, the pending one is linked', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const turn = createTurnImages(7)
        turn.rowWritten({ id: 41, text: '' })
        turn.add(image('linked.png'))
        await flush()
        mockLink.mockRejectedValueOnce(new Error('db blip'))
        turn.add(image('pending.png'))
        await flush()
        // The row holds 'Done.' (committed), the recorder still says ''.
        mockLink.mockImplementation(async (_c, _m, text, images) => (text === 'Done.' ? images.length : 0))

        await turn.settle({ id: 41, text: '' }, 'Done.')

        expect(mockLink.mock.calls.slice(-2).map(c => [c[2], c[3]])).toEqual([
          ['', [image('pending.png')]],
          ['Done.', [image('pending.png')]],
        ])
        expect(mockUnlink).not.toHaveBeenCalled()
        expect(mockRemoveObjects).not.toHaveBeenCalled()
      } finally {
        warn.mockRestore()
      }
    })

    it('owned-turn-removes-only-the-unlinkable-pending-image: nothing linked is taken back', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const turn = createTurnImages(7)
        turn.rowWritten({ id: 41, text: '' })
        turn.add(image('linked.png'))
        await flush()
        mockLink.mockResolvedValue(0)
        turn.add(image('pending.png'))
        await flush()

        await turn.settle({ id: 41, text: 'Done.' }, 'Done. More')

        expect(mockLink.mock.calls.slice(-2).map(c => c[2])).toEqual(['Done.', 'Done. More'])
        expect(mockUnlink).not.toHaveBeenCalled()
        expect(mockPathsInUse).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/pending.png'])
        expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/pending.png'])
      } finally {
        warn.mockRestore()
      }
    })

    it('an owned turn takes nothing back', async () => {
      const turn = createTurnImages(7)
      turn.rowWritten({ id: 41, text: '' })
      turn.add(image('a.png'))
      await flush()
      await turn.settle({ id: 41, text: 'Done.' })
      expect(mockUnlink).not.toHaveBeenCalled()
      expect(mockRemoveObjects).not.toHaveBeenCalled()
    })

    it('keeps everything when the take-back itself fails: a kept object is recoverable, a removed one is not', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        mockUnlink.mockRejectedValue(new Error('db down'))
        const turn = createTurnImages(7)
        turn.rowWritten({ id: 41, text: '' })
        turn.add(image('a.png'))
        await flush()

        await expect(turn.settle(null)).resolves.toBeUndefined()
        expect(mockRemoveObjects).not.toHaveBeenCalled()
      } finally {
        err.mockRestore()
      }
    })
  })

  // Review fix round 1, Important 1: a COMMIT whose acknowledgement was lost
  // reads as a failed insert; the clean-up must not remove what the row names.
  describe('never removes an object a row names', () => {
    it('lost-ack-keeps-the-object: an insert that committed but threw keeps its object', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        mockLink.mockRejectedValue(new Error('connection reset after COMMIT'))
        mockPathsInUse.mockResolvedValue(['attachments/7/generated/a.png'])
        const turn = createTurnImages(7)
        turn.add(image('a.png'))
        turn.add(image('b.png'))

        await turn.settle({ id: 41, text: 'Mine' })

        expect(mockPathsInUse).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/a.png', 'attachments/7/generated/b.png'])
        expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/7/generated/b.png'])
      } finally {
        err.mockRestore()
      }
    })

    it('keeps everything when the in-use lookup fails', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        mockLink.mockRejectedValue(new Error('db down'))
        mockPathsInUse.mockRejectedValue(new Error('db down'))
        const turn = createTurnImages(7)
        turn.add(image('a.png'))

        await expect(turn.settle({ id: 41, text: 'Mine' })).resolves.toBeUndefined()
        expect(mockRemoveObjects).not.toHaveBeenCalled()
      } finally {
        err.mockRestore()
        warn.mockRestore()
      }
    })
  })

  it('does nothing for a turn without generated images', async () => {
    await createTurnImages(7).settle({ id: 41, text: 'Text only' })
    expect(mockLink).not.toHaveBeenCalled()
    expect(mockPathsSafeToRemove).not.toHaveBeenCalled()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
  })
})
