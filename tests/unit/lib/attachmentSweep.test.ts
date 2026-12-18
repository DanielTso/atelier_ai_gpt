import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const mockIsStorageConfigured = vi.fn(() => true)
const mockListObjects = vi.fn<(prefix: string) => Promise<Array<{ name: string; createdAt: string | null }>>>(async () => [])
const mockRemoveObjects = vi.fn<(paths: string[]) => Promise<void>>(async () => {})
type Folder = { files: Array<{ name: string; createdAt: string | null }>; folders: string[] }
const mockListFolder = vi.fn<(prefix: string) => Promise<Folder>>(async () => ({ files: [], folders: [] }))

// Storage is always mocked — these tests never reach Supabase.
vi.mock('@/lib/storage', () => ({
  get isStorageConfigured() { return mockIsStorageConfigured },
  get listObjects() { return mockListObjects },
  get removeObjects() { return mockRemoveObjects },
  get listFolder() { return mockListFolder },
}))

import { sweepPrefix, sweepTree, PENDING_ATTACHMENT_MAX_AGE_MS } from '@/lib/attachmentSweep'

const NOW = Date.parse('2026-11-20T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60 * 1000

describe('sweepPrefix', () => {
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    mockIsStorageConfigured.mockReset().mockReturnValue(true)
    mockListObjects.mockReset().mockResolvedValue([])
    mockRemoveObjects.mockReset().mockResolvedValue(undefined)
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('pending uploads expire after one hour', () => {
    expect(PENDING_ATTACHMENT_MAX_AGE_MS).toBe(60 * 60 * 1000)
  })

  it('removes only the objects older than the age, under the given prefix', async () => {
    mockListObjects.mockResolvedValue([
      { name: 'old.txt', createdAt: ago(2 * 60 * MIN) },
      { name: 'fresh.txt', createdAt: ago(10 * MIN) },
      { name: 'unknown.txt', createdAt: null },
      { name: 'older.pdf', createdAt: ago(61 * MIN) },
    ])

    expect(await sweepPrefix('attachments/7/pending/', PENDING_ATTACHMENT_MAX_AGE_MS, NOW)).toBe(2)

    expect(mockListObjects).toHaveBeenCalledExactlyOnceWith('attachments/7/pending')
    expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/7/pending/old.txt', 'attachments/7/pending/older.pdf'])
  })

  it('removes nothing (no remove call) when nothing is past the age', async () => {
    mockListObjects.mockResolvedValue([{ name: 'fresh.txt', createdAt: ago(MIN) }])

    expect(await sweepPrefix('attachments/7/pending', PENDING_ATTACHMENT_MAX_AGE_MS, NOW)).toBe(0)

    expect(mockListObjects).toHaveBeenCalledExactlyOnceWith('attachments/7/pending')
    expect(mockRemoveObjects).not.toHaveBeenCalled()
  })

  it('age 0 removes everything listed, including objects with no creation time', async () => {
    mockListObjects.mockResolvedValue([
      { name: 'a.png', createdAt: ago(MIN) },
      { name: 'b.png', createdAt: null },
      { name: 'c.png', createdAt: new Date(NOW + MIN).toISOString() },
    ])

    expect(await sweepPrefix('attachments/9/generated/', 0, NOW)).toBe(3)

    expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith(['attachments/9/generated/a.png', 'attachments/9/generated/b.png', 'attachments/9/generated/c.png'])
  })

  it('a listObjects failure resolves to 0 and removes nothing', async () => {
    mockListObjects.mockRejectedValue(new Error('storage down'))

    await expect(sweepPrefix('attachments/7/pending/', 0, NOW)).resolves.toBe(0)

    expect(mockRemoveObjects).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('a removeObjects failure resolves to 0', async () => {
    mockListObjects.mockResolvedValue([{ name: 'old.txt', createdAt: ago(2 * 60 * MIN) }])
    mockRemoveObjects.mockRejectedValue(new Error('storage down'))

    await expect(sweepPrefix('attachments/7/pending/', PENDING_ATTACHMENT_MAX_AGE_MS, NOW)).resolves.toBe(0)

    expect(warn).toHaveBeenCalledOnce()
  })

  it('Storage not configured → no Storage calls', async () => {
    mockIsStorageConfigured.mockReturnValue(false)

    expect(await sweepPrefix('attachments/7/pending/', 0, NOW)).toBe(0)

    expect(mockListObjects).not.toHaveBeenCalled()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
  })
})

describe('sweepTree', () => {
  let warn: ReturnType<typeof vi.spyOn>
  const tree = (nodes: Record<string, { files?: string[]; folders?: string[] }>) =>
    mockListFolder.mockImplementation(async (prefix: string) => {
      const node = nodes[prefix]
      if (!node) return { files: [], folders: [] }
      return { files: (node.files ?? []).map(name => ({ name, createdAt: null })), folders: node.folders ?? [] }
    })
  const removed = () => mockRemoveObjects.mock.calls.flatMap(c => c[0]).sort()

  beforeEach(() => {
    mockIsStorageConfigured.mockReset().mockReturnValue(true)
    mockListFolder.mockReset().mockResolvedValue({ files: [], folders: [] })
    mockRemoveObjects.mockReset().mockResolvedValue(undefined)
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('removes every object in the tree except the kept paths, listing each folder with its trailing separator', async () => {
    tree({
      'documents/1/': { folders: ['5'] },
      'documents/1/5/': { files: ['a.pdf', 'extracted.txt'], folders: ['rev2'] },
      'documents/1/5/rev2/': { files: ['b.pdf'] },
    })

    expect(await sweepTree('documents/1', new Set(['documents/1/5/a.pdf']))).toBe(2)

    expect(removed()).toEqual(['documents/1/5/extracted.txt', 'documents/1/5/rev2/b.pdf'])
    expect(mockListFolder.mock.calls.map(c => c[0])).toEqual(['documents/1/', 'documents/1/5/', 'documents/1/5/rev2/'])
  })

  it('stops three folders below the root and skips names that are not one plain segment', async () => {
    tree({
      'r/': { folders: ['a', '..', 'x/y', ''] },
      'r/a/': { folders: ['b'] },
      'r/a/b/': { folders: ['c'] },
      'r/a/b/c/': { files: ['deep.txt'], folders: ['d'] },
      'r/a/b/c/d/': { files: ['too-deep.txt'] },
    })

    await sweepTree('r/')

    expect(removed()).toEqual(['r/a/b/c/deep.txt'])
    expect(mockListFolder).not.toHaveBeenCalledWith('r/a/b/c/d/')
    expect(mockListFolder).not.toHaveBeenCalledWith('r/../')
  })

  it('a folder that fails to list is skipped; the rest is still removed', async () => {
    mockListFolder.mockImplementation(async (prefix: string) => {
      if (prefix === 'images/1/') return { files: [{ name: 'i.png', createdAt: null }], folders: ['broken'] }
      throw new Error('storage down')
    })

    expect(await sweepTree('images/1/')).toBe(1)

    expect(removed()).toEqual(['images/1/i.png'])
    expect(warn).toHaveBeenCalledOnce()
  })

  it('a remove failure resolves to 0 and never throws', async () => {
    tree({ 'images/1/': { files: ['i.png'] } })
    mockRemoveObjects.mockRejectedValue(new Error('storage down'))

    await expect(sweepTree('images/1/')).resolves.toBe(0)
  })

  it('never sweeps the bucket root, and makes no call when Storage is not configured', async () => {
    expect(await sweepTree('/')).toBe(0)
    mockIsStorageConfigured.mockReturnValue(false)
    expect(await sweepTree('documents/1/')).toBe(0)
    expect(mockListFolder).not.toHaveBeenCalled()
  })
})
