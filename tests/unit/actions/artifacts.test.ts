import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

const mockIsStorageConfigured = vi.fn(() => true)
const mockUploadBuffer = vi.fn(async () => {})
const mockCreateSignedDownloadUrl = vi.fn(async (p: string) => `signed:${p}`)
const mockSignedArtifactUrl = vi.fn(async (p: string | null) => (p ? `signed:${p}` : null))
const mockRemoveObjects = vi.fn(async () => {})

vi.mock('@/lib/storage', () => ({
  get isStorageConfigured() { return mockIsStorageConfigured },
  get uploadBuffer() { return mockUploadBuffer },
  get createSignedDownloadUrl() { return mockCreateSignedDownloadUrl },
  get signedArtifactUrl() { return mockSignedArtifactUrl },
  get removeObjects() { return mockRemoveObjects },
  createSignedDownloadUrls: vi.fn(async (paths: string[]) => new Map(paths.map((p: string) => [p, `signed:${p}`]))),
  signedArtifactUrls: vi.fn(async (paths: (string | null | undefined)[]) => new Map(paths.filter(Boolean).map((p) => [p as string, `signed:${p}`]))),
  ARTIFACT_URL_TTL_SECONDS: 86400,
}))

import {
  createProject,
  createChat,
  getChatArtifacts,
} from '@/app/actions'
import { createArtifact, addArtifactVersion, deleteArtifact, getArtifactVersionPaths } from '@/lib/artifacts/artifactRows'

describe('artifact persistence actions', () => {
  beforeEach(async () => {
    await createTestDb()
    mockIsStorageConfigured.mockReturnValue(true)
    mockCreateSignedDownloadUrl.mockReset()
    mockCreateSignedDownloadUrl.mockImplementation(async (p: string) => `signed:${p}`)
    mockRemoveObjects.mockReset()
    mockRemoveObjects.mockResolvedValue(undefined)
  })

  it('creates an artifact and reads it back with a signed downloadUrl', async () => {
    const [p] = await createProject('P')
    const [c] = await createChat(p.id, 'C')
    await createArtifact({ chatId: c.id, type: 'xlsx', title: 'Schedule', storagePath: `artifacts/${p.id}/1/schedule.xlsx` })
    const rows = await getChatArtifacts(c.id)
    expect(rows[0].title).toBe('Schedule')
    expect(rows[0].type).toBe('xlsx')
    expect(rows[0].downloadUrl).toBe(`signed:artifacts/${p.id}/1/schedule.xlsx`)
  })

  it('deleteArtifact returns the row (for storage cleanup)', async () => {
    const [p] = await createProject('P')
    const [c] = await createChat(p.id, 'C')
    const [a] = await createArtifact({ chatId: c.id, type: 'pdf', title: 'R', storagePath: 'artifacts/x.pdf' })
    const [d] = await deleteArtifact(a.id)
    expect(d.id).toBe(a.id)
  })

  it('getArtifactVersionPaths lists every version path; deleteArtifact removes the row and its versions', async () => {
    const [p] = await createProject('P')
    const [c] = await createChat(p.id, 'C')
    const [a] = await createArtifact({ chatId: c.id, type: 'html', title: 'T', storagePath: 'artifacts/1/u1/t.html' })
    await addArtifactVersion(a.id, { type: 'html', title: 'T', format: null, content: 'x', storagePath: 'artifacts/1/u2/t.html' })
    expect((await getArtifactVersionPaths(a.id)).sort()).toEqual(['artifacts/1/u1/t.html', 'artifacts/1/u2/t.html'])
    await deleteArtifact(a.id)
    expect(await getChatArtifacts(c.id)).toEqual([])
    expect(await getArtifactVersionPaths(a.id)).toEqual([])
  })
})
