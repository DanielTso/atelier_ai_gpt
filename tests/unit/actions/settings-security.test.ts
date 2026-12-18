import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'

vi.mock('@/db', () => ({ get db() { return testDb } }))

import { getSetting, getSettings } from '@/app/actions'

describe('sensitive settings are not client-readable', () => {
  beforeEach(async () => {
    await createTestDb()
  })

  it('getSetting throws for anthropic-api-key', async () => {
    await expect(getSetting('anthropic-api-key')).rejects.toThrow('Access denied')
  })

  it('getSetting throws for gemini-api-key', async () => {
    await expect(getSetting('gemini-api-key')).rejects.toThrow('Access denied')
  })

  it('getSettings filters out sensitive keys', async () => {
    const result = await getSettings(['anthropic-api-key', 'gemini-api-key'])
    expect(result).toEqual({})
  })

  // Prior audit S6: the write side had no allow-list, so any caller holding the
  // gate cookie could create or overwrite an arbitrary settings row.
  it('setSetting and setSettings refuse a key outside the allow-list, writing nothing', async () => {
    const { setSetting, setSettings } = await import('@/app/actions')
    const { settings } = await import('@/db/schema')
    await expect(setSetting('not-a-setting', 'x')).rejects.toThrow('Unknown setting')
    await expect(setSettings([
      { key: 'display-name', value: 'Dan' },
      { key: 'not-a-setting', value: 'x' },
    ])).rejects.toThrow('Unknown setting')
    expect(await testDb.select().from(settings)).toEqual([])
  })

  it('setSetting accepts every key the app writes', async () => {
    const { setSetting } = await import('@/app/actions')
    for (const key of ['display-name', 'default-model', 'default-system-prompt', 'anthropic-api-key', 'gemini-api-key', 'tavily-api-key', 'model-pricing-overrides']) {
      await expect(setSetting(key, 'v')).resolves.toBeDefined()
    }
  })

  it('getApiKeyStatus reports which keys are configured', async () => {
    const { getApiKeyStatus, setSetting } = await import('@/app/actions')
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY
    await setSetting('anthropic-api-key', 'sk-test')
    const status = await getApiKeyStatus()
    expect(status.anthropic).toBe(true)
    expect(status.gemini).toBe(false)
  })
})
