import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'

vi.mock('@/db', () => ({ get db() { return testDb } }))
vi.mock('@/lib/storage', () => ({
  createSignedDownloadUrl: vi.fn(async (p: string) => `signed:${p}`),
  createSignedDownloadUrls: vi.fn(async (paths: string[]) => new Map(paths.map((p: string) => [p, `signed:${p}`]))),
  signedArtifactUrl: vi.fn(async (p: string | null) => (p ? `signed:${p}` : null)),
  signedArtifactUrls: vi.fn(async (paths: (string | null | undefined)[]) => new Map(paths.filter(Boolean).map((p) => [p as string, `signed:${p}`]))),
  isStorageConfigured: () => true,
  ARTIFACT_URL_TTL_SECONDS: 86400,
}))

describe('getAllArtifacts', () => {
  beforeEach(async () => { await createTestDb() })

  it('returns all artifacts newest-first with signed urls', async () => {
    const { createProject, createChat, getAllArtifacts } = await import('@/app/actions')
    const { createArtifact } = await import('@/lib/artifacts/artifactRows')
    const [p] = await createProject('P')
    const [c] = await createChat(p.id, 'C')
    await createArtifact({ chatId: c.id, type: 'xlsx', title: 'First', storagePath: 'artifacts/a1.xlsx' })
    await createArtifact({ chatId: c.id, type: 'pdf', title: 'Second', storagePath: 'artifacts/a2.pdf' })

    const all = await getAllArtifacts()
    expect(all.map(a => a.title)).toContain('First')
    expect(all.map(a => a.title)).toContain('Second')
    const second = all.find(a => a.title === 'Second')!
    expect(second.downloadUrl).toBe('signed:artifacts/a2.pdf')
    expect(all[0]).toHaveProperty('editedAt')
    expect(all[0]).toHaveProperty('chatTitle')
    expect(all[0]).toHaveProperty('projectName')
  })

  it('returns [] when there are no artifacts', async () => {
    const { getAllArtifacts } = await import('@/app/actions')
    expect(await getAllArtifacts()).toEqual([])
  })

  it('stores source content + format + version, and seeds version 1', async () => {
    const { createProject, createChat, getChatArtifacts, getArtifactVersions } = await import('@/app/actions')
    const { createArtifact } = await import('@/lib/artifacts/artifactRows')
    const [p] = await createProject('P')
    const [c] = await createChat(p.id, 'C')
    const [row] = await createArtifact({
      chatId: c.id, type: 'pptx', title: 'Deck',
      storagePath: 'artifacts/deck.pptx', format: 'markdown', content: '# Slide One',
    })
    expect(row.currentVersion).toBe(1)

    const [summary] = await getChatArtifacts(c.id)
    expect(summary.format).toBe('markdown')
    expect(summary.content).toBe('# Slide One')
    expect(summary.version).toBe(1)

    const versions = await getArtifactVersions(row.id)
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({ version: 1, type: 'pptx', title: 'Deck', format: 'markdown', content: '# Slide One' })
    expect(versions[0].downloadUrl).toBe('signed:artifacts/deck.pptx')
  })

  it('addArtifactVersion appends v2 and bumps the current pointer', async () => {
    const { createProject, createChat, getChatArtifacts, getArtifactVersions } = await import('@/app/actions')
    const { createArtifact, addArtifactVersion } = await import('@/lib/artifacts/artifactRows')
    const [p] = await createProject('P')
    const [c] = await createChat(p.id, 'C')
    const [row] = await createArtifact({ chatId: c.id, type: 'docx', title: 'Doc', storagePath: 'a/1.docx', format: 'markdown', content: '# v1' })
    const res = await addArtifactVersion(row.id, { type: 'docx', title: 'Doc', format: 'markdown', content: '# v2', storagePath: 'a/2.docx' })
    expect(res.version).toBe(2)

    const [summary] = await getChatArtifacts(c.id)
    expect(summary.version).toBe(2)
    expect(summary.content).toBe('# v2')
    expect(summary.downloadUrl).toBe('signed:a/2.docx')
    expect((await getArtifactVersions(row.id)).map(v => v.version)).toEqual([2, 1])
  })

  it('restoreArtifactVersion re-points current to an older version', async () => {
    const { createProject, createChat, restoreArtifactVersion, getChatArtifacts } = await import('@/app/actions')
    const { createArtifact, addArtifactVersion } = await import('@/lib/artifacts/artifactRows')
    const [p] = await createProject('P')
    const [c] = await createChat(p.id, 'C')
    const [row] = await createArtifact({ chatId: c.id, type: 'docx', title: 'Doc', storagePath: 'a/1.docx', format: 'markdown', content: '# v1' })
    await addArtifactVersion(row.id, { type: 'docx', title: 'Doc', format: 'markdown', content: '# v2', storagePath: 'a/2.docx' })
    const res = await restoreArtifactVersion(row.id, 1)
    expect(res?.version).toBe(1)

    const [summary] = await getChatArtifacts(c.id)
    expect(summary.version).toBe(1)
    expect(summary.content).toBe('# v1')
    expect(summary.downloadUrl).toBe('signed:a/1.docx')
  })
})

// Audit X10: addArtifactVersion read the newest version, then inserted newest+1.
// Two saves racing (edit + regenerate, two tabs) both read N and both wrote N+1.
// Migration 0025 makes (artifact_id, version) unique, and the action retries a
// save that lost the race, reading the newest version again each time.
describe('addArtifactVersion under a concurrent save', () => {
  beforeEach(async () => { await createTestDb() })

  // The first `staleAttempts` transactions see the version the artifact had
  // before the competing save committed, as a save that read just before it would.
  function readStaleVersion(staleAttempts: number, staleVersion: number) {
    const realTransaction = testDb.transaction.bind(testDb)
    let attempts = 0
    const spy = vi.spyOn(testDb, 'transaction').mockImplementation(((fn: Parameters<typeof realTransaction>[0]) => {
      attempts++
      const stale = attempts <= staleAttempts
      return realTransaction(async (tx) => {
        if (stale) {
          const chain = { from: () => chain, where: () => chain, orderBy: () => chain, limit: async () => [{ v: staleVersion }] }
          Object.assign(tx, { select: () => chain })
        }
        return fn(tx)
      })
    }) as never)
    return { spy, attempts: () => attempts }
  }

  async function artifactWithCompetingV2() {
    const { createProject, createChat } = await import('@/app/actions')
    const { createArtifact } = await import('@/lib/artifacts/artifactRows')
    const { artifacts, artifactVersions } = await import('@/db/schema')
    const { eq } = await import('drizzle-orm')
    const [p] = await createProject('P')
    const [c] = await createChat(p.id, 'C')
    const [row] = await createArtifact({ chatId: c.id, type: 'docx', title: 'Doc', storagePath: 'a/1.docx', format: 'markdown', content: '# v1' })
    // The competing save, already committed.
    await testDb.insert(artifactVersions).values({ artifactId: row.id, version: 2, type: 'docx', title: 'Doc', format: 'markdown', content: '# theirs', storagePath: 'a/theirs.docx' })
    await testDb.update(artifacts).set({ currentVersion: 2, content: '# theirs', storagePath: 'a/theirs.docx' }).where(eq(artifacts.id, row.id))
    return { artifactId: row.id, chatId: c.id }
  }

  it('a save that read a stale version is retried as the next version, keeping both', async () => {
    const { getArtifactVersions, getChatArtifacts } = await import('@/app/actions')
    const { addArtifactVersion } = await import('@/lib/artifacts/artifactRows')
    const { artifactId, chatId } = await artifactWithCompetingV2()
    const stale = readStaleVersion(1, 1)
    try {
      const res = await addArtifactVersion(artifactId, { type: 'docx', title: 'Doc', format: 'markdown', content: '# mine', storagePath: 'a/mine.docx' })
      expect(res.version).toBe(3)
      expect(stale.attempts()).toBe(2)
    } finally {
      stale.spy.mockRestore()
    }
    const versions = await getArtifactVersions(artifactId)
    expect(versions.map(v => [v.version, v.content])).toEqual([[3, '# mine'], [2, '# theirs'], [1, '# v1']])
    const [current] = await getChatArtifacts(chatId)
    expect(current).toMatchObject({ version: 3, content: '# mine' })
  })

  it('gives up after three conflicting attempts, writing nothing', async () => {
    const { getArtifactVersions } = await import('@/app/actions')
    const { addArtifactVersion } = await import('@/lib/artifacts/artifactRows')
    const { artifactId } = await artifactWithCompetingV2()
    const stale = readStaleVersion(Infinity, 1)
    try {
      await expect(addArtifactVersion(artifactId, { type: 'docx', title: 'Doc', format: 'markdown', content: '# mine', storagePath: 'a/mine.docx' }))
        .rejects.toThrow()
      expect(stale.attempts()).toBe(3)
    } finally {
      stale.spy.mockRestore()
    }
    expect((await getArtifactVersions(artifactId)).map(v => v.version)).toEqual([2, 1])
  })
})
