import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

import {
  createProject,
  getProjects,
  deleteProject,
  updateProjectName,
} from '@/app/actions'

describe('project actions', () => {
  beforeEach(async () => {
    await createTestDb()
  })

  it('creates a project and returns it', async () => {
    const [project] = await createProject('My Project')
    expect(project).toMatchObject({ name: 'My Project' })
    expect(project.id).toBeDefined()
  })

  it('lists all projects', async () => {
    await createProject('A')
    await createProject('B')
    const projects = await getProjects()
    expect(projects).toHaveLength(2)
  })

  it('deletes a project', async () => {
    const [project] = await createProject('To Delete')
    await deleteProject(project.id)
    const projects = await getProjects()
    expect(projects).toHaveLength(0)
  })

  it('cascade-deletes chats when project is deleted', async () => {
    const { createChat, getAllProjectChats } = await import('@/app/actions')
    const [project] = await createProject('With Chats')
    await createChat(project.id, 'Chat 1')
    await createChat(project.id, 'Chat 2')
    // Verify chats exist
    const chatsBefore = await getAllProjectChats()
    expect(chatsBefore).toHaveLength(2)
    // Delete project
    await deleteProject(project.id)
    // Chats should be gone
    const chatsAfter = await getAllProjectChats()
    expect(chatsAfter).toHaveLength(0)
  })

  it('updates project name', async () => {
    const [project] = await createProject('Old Name')
    const [updated] = await updateProjectName(project.id, 'New Name')
    expect(updated.name).toBe('New Name')
  })
})

describe('updateProjectDefaults - model validation', () => {
  beforeEach(async () => {
    vi.resetModules()
    await createTestDb()
  })

  // Stub the registry so the test never hits the network — resolveRequestedModel's
  // real implementation calls out to Anthropic when there's no cached registry.
  const registryReads = vi.fn()
  const resolveCalls = vi.fn()
  function mockRegistry(knownIds: string[], source: 'live' | 'stale' | 'seed' = 'live') {
    registryReads.mockClear()
    resolveCalls.mockClear()
    vi.doMock('@/lib/models/registry', () => ({
      getModelRegistry: async () => {
        registryReads()
        return { curated: [], byId: new Map(), source }
      },
      resolveRequestedModel: async (requested?: string, registry?: unknown) => {
        resolveCalls(requested, registry)
        if (!requested) return { modelId: 'claude-opus-4-8', usedFallback: false }
        if (knownIds.includes(requested)) return { modelId: requested, usedFallback: false }
        return { modelId: 'claude-opus-4-8', usedFallback: true }
      },
    }))
  }

  it('persists null when defaultModel is not recognized by the registry', async () => {
    mockRegistry(['claude-opus-4-8', 'claude-sonnet-5'])
    const { createProject, updateProjectDefaults, getProjectDefaults } = await import('@/app/actions')
    const [project] = await createProject('Bogus Default')
    await updateProjectDefaults(project.id, { defaultModel: 'claude-bogus-9' })
    const defaults = await getProjectDefaults(project.id)
    expect(defaults.defaultModel).toBeNull()
  })

  // Audit B12: a model missing from a stale or seed catalog is not proof it is
  // gone — only the live catalog may null a project default.
  it.each(['stale', 'seed'] as const)('keeps an unrecognized defaultModel while the registry is %s', async (source) => {
    mockRegistry(['claude-opus-4-8'], source)
    const { createProject, updateProjectDefaults, getProjectDefaults } = await import('@/app/actions')
    const [project] = await createProject('Degraded Registry')
    await updateProjectDefaults(project.id, { defaultModel: 'claude-opus-5' })
    const defaults = await getProjectDefaults(project.id)
    expect(defaults.defaultModel).toBe('claude-opus-5')
  })

  // C6 review: one registry snapshot decides both "unknown?" and "live?".
  it('reads the registry once and resolves against that same snapshot', async () => {
    mockRegistry(['claude-opus-4-8'], 'live')
    const { createProject, updateProjectDefaults } = await import('@/app/actions')
    const [project] = await createProject('One Snapshot')
    await updateProjectDefaults(project.id, { defaultModel: 'claude-bogus-9' })
    expect(registryReads).toHaveBeenCalledTimes(1)
    expect(resolveCalls).toHaveBeenCalledWith('claude-bogus-9', expect.objectContaining({ source: 'live' }))
  })

  // Prior audit D10: every other project write bumps updated_at.
  it('bumps the project updated_at', async () => {
    mockRegistry(['claude-opus-4-8'])
    const { createProject, updateProjectDefaults } = await import('@/app/actions')
    const { projects } = await import('@/db/schema')
    const { eq } = await import('drizzle-orm')
    const [project] = await createProject('Touched')
    const old = new Date('2026-01-01T00:00:00.000Z')
    await testDb.update(projects).set({ updatedAt: old }).where(eq(projects.id, project.id))
    await updateProjectDefaults(project.id, { defaultPersonaId: 'architect' })
    const [row] = await testDb.select({ updatedAt: projects.updatedAt }).from(projects).where(eq(projects.id, project.id))
    expect(row.updatedAt!.getTime()).toBeGreaterThan(old.getTime())
  })

  it('persists a valid defaultModel unchanged', async () => {
    mockRegistry(['claude-opus-4-8', 'claude-sonnet-5'])
    const { createProject, updateProjectDefaults, getProjectDefaults } = await import('@/app/actions')
    const [project] = await createProject('Valid Default')
    await updateProjectDefaults(project.id, { defaultModel: 'claude-sonnet-5' })
    const defaults = await getProjectDefaults(project.id)
    expect(defaults.defaultModel).toBe('claude-sonnet-5')
  })
})
