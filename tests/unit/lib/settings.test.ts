import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'
import { settings } from '@/db/schema'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

import { getServerSetting, clearSettingsCache } from '@/lib/settings'
import { setSetting, setSettings } from '@/app/actions'

describe('settings caching', () => {
  beforeEach(async () => {
    await createTestDb()
    clearSettingsCache()
  })

  it('returns env fallback when no DB value exists', async () => {
    process.env.TEST_SETTING = 'env-value'
    const value = await getServerSetting('display-name', 'TEST_SETTING')
    expect(value).toBe('env-value')
    delete process.env.TEST_SETTING
  })

  it('returns DB value over env fallback', async () => {
    process.env.TEST_SETTING = 'env-value'
    await setSetting('display-name', 'db-value')
    clearSettingsCache() // clear cache after writing
    const value = await getServerSetting('display-name', 'TEST_SETTING')
    expect(value).toBe('db-value')
    delete process.env.TEST_SETTING
  })

  it('returns cached value on second call without hitting DB', async () => {
    await setSetting('default-model', 'original')
    clearSettingsCache()

    const first = await getServerSetting('default-model')
    expect(first).toBe('original')

    // Update DB directly (bypassing setSetting to avoid cache clear)
    await testDb.insert(settings)
      .values({ key: 'default-model', value: 'updated', updatedAt: new Date() })
      .onConflictDoUpdate({ target: settings.key, set: { value: 'updated' } })

    // Cache should still return 'original'
    const second = await getServerSetting('default-model')
    expect(second).toBe('original')
  })

  it('clearSettingsCache forces fresh DB read', async () => {
    await setSetting('default-system-prompt', 'value-1')
    clearSettingsCache()

    const first = await getServerSetting('default-system-prompt')
    expect(first).toBe('value-1')

    await setSetting('default-system-prompt', 'value-2')
    // setSetting calls clearSettingsCache internally
    const second = await getServerSetting('default-system-prompt')
    expect(second).toBe('value-2')
  })

  it('getAnthropicApiKey reads DB key over env', async () => {
    const { getAnthropicApiKey } = await import('@/lib/settings')
    process.env.ANTHROPIC_API_KEY = 'env-anthropic'
    await setSetting('anthropic-api-key', 'db-anthropic')
    clearSettingsCache()
    expect(await getAnthropicApiKey()).toBe('db-anthropic')
    delete process.env.ANTHROPIC_API_KEY
  })

  it('getAnthropicApiKey falls back to env when no DB key', async () => {
    const { getAnthropicApiKey } = await import('@/lib/settings')
    clearSettingsCache()
    process.env.ANTHROPIC_API_KEY = 'env-only-anthropic'
    expect(await getAnthropicApiKey()).toBe('env-only-anthropic')
    delete process.env.ANTHROPIC_API_KEY
  })
})

// Audit B23: the save cleared the cache BEFORE its write, so a read landing
// between the clear and the commit re-cached the old value for the full TTL.
// The read is issued as the write starts (its insert or transaction call), i.e.
// after a clear-first save has already cleared, and is queued ahead of the write.
describe('a save clears the settings cache after its write', () => {
  beforeEach(async () => {
    await createTestDb()
    clearSettingsCache()
  })

  async function saveWithARacingRead(key: string, save: () => Promise<unknown>) {
    let racingRead: Promise<string | null> | undefined
    const realInsert = testDb.insert.bind(testDb)
    const realTransaction = testDb.transaction.bind(testDb)
    const insertSpy = vi.spyOn(testDb, 'insert').mockImplementation(((table: Parameters<typeof realInsert>[0]) => {
      racingRead ??= getServerSetting(key)
      return realInsert(table)
    }) as never)
    const transactionSpy = vi.spyOn(testDb, 'transaction').mockImplementation((async (fn: Parameters<typeof realTransaction>[0]) => {
      racingRead ??= getServerSetting(key)
      await racingRead
      return realTransaction(fn)
    }) as never)
    try {
      await save()
    } finally {
      insertSpy.mockRestore()
      transactionSpy.mockRestore()
    }
    expect(await racingRead).toBe('old')
  }

  it('setSetting', async () => {
    await testDb.insert(settings).values({ key: 'display-name', value: 'old' })
    await saveWithARacingRead('display-name', () => setSetting('display-name', 'new'))
    expect(await getServerSetting('display-name')).toBe('new')
  })

  it('setSettings', async () => {
    await testDb.insert(settings).values({ key: 'display-name', value: 'old' })
    await saveWithARacingRead('display-name', () => setSettings([{ key: 'display-name', value: 'new' }]))
    expect(await getServerSetting('display-name')).toBe('new')
  })

  // Phase E review C1: a read whose SELECT started before the write committed (so
  // it sees the old value) but whose cache write lands AFTER the clear used to
  // re-cache the old value for the full TTL.
  it('a read that started before the save does not cache what it read once the save has cleared', async () => {
    await testDb.insert(settings).values({ key: 'display-name', value: 'old' })
    let release!: (rows: { key: string; value: string; updatedAt: Date }[]) => void
    const pending = new Promise<{ key: string; value: string; updatedAt: Date }[]>(r => { release = r })
    const selectSpy = vi.spyOn(testDb, 'select').mockImplementationOnce((() => ({
      from: () => ({ where: () => pending }),
    })) as never)
    try {
      const staleRead = getServerSetting('display-name')
      await setSetting('display-name', 'new')
      release([{ key: 'display-name', value: 'old', updatedAt: new Date() }])
      expect(await staleRead).toBe('old')
    } finally {
      selectSpy.mockRestore()
    }
    expect(await getServerSetting('display-name')).toBe('new')
  })
})
