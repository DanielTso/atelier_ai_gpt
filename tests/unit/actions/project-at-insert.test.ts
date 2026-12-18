import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'
import { artifacts, messageEmbeddings, usageEvents } from '@/db/schema'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

// recordUsage prices through the registry; an empty one leaves the internal
// Gemini model unpriced, which is all these tests need.
vi.mock('@/lib/models/registry', () => ({
  getModelRegistry: () => Promise.resolve({ curated: [], byId: new Map(), source: 'seed' }),
}))

import { createProject, createChat, createStandaloneChat, moveChatToProject } from '@/app/actions'
import { createArtifact } from '@/lib/artifacts/artifactRows'
import { saveMessageEmbedding } from '@/lib/embeddingRows'
import { saveMessage } from '@/lib/chatTurnDb'
import { recordUsage } from '@/lib/usage'

// A chat can be moved to another project while its turn is still running. Rows
// written after the move must carry the project the chat belongs to when the
// row is written, not the one the request read at its start.
describe('chat children take their project from the chat row at insert time', () => {
  let projectA: number
  let projectB: number
  let chatId: number

  beforeEach(async () => {
    await createTestDb()
    ;[{ id: projectA }] = await createProject('A')
    ;[{ id: projectB }] = await createProject('B')
    ;[{ id: chatId }] = await createChat(projectA, 'Moving chat')
  })

  it('recordUsage files a usage row under the project the chat is in when it is written', async () => {
    // The request read project A at its start; the chat moved before the turn ended.
    await moveChatToProject(chatId, projectB)
    await recordUsage({ chatId, projectId: projectA, purpose: 'chat', model: 'gemini-3.5-flash', usage: undefined })

    const rows = await testDb.select().from(usageEvents)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ chatId, projectId: projectB })
  })

  it('recordUsage still files a chat-less row under the project it is given', async () => {
    await recordUsage({ chatId: null, projectId: projectA, purpose: 'vision-extract', model: 'gemini-3.5-flash', usage: undefined })

    const rows = await testDb.select().from(usageEvents)
    expect(rows[0]).toMatchObject({ chatId: null, projectId: projectA })
  })

  it('recordUsage files a standalone chat\'s row with no project', async () => {
    const [standalone] = await createStandaloneChat('Quick')
    await recordUsage({ chatId: standalone.id, projectId: projectA, purpose: 'generate-title', model: 'gemini-3.5-flash', usage: undefined })

    const rows = await testDb.select().from(usageEvents)
    expect(rows[0]).toMatchObject({ chatId: standalone.id, projectId: null })
  })

  it('createArtifact files the artifact under the project the chat is in when it is written', async () => {
    await moveChatToProject(chatId, projectB)
    const [row] = await createArtifact({ chatId, type: 'pdf', title: 'Report', storagePath: `artifacts/${projectA}/u/report.pdf` })

    expect(row.projectId).toBe(projectB)
    const stored = await testDb.select({ projectId: artifacts.projectId }).from(artifacts)
    expect(stored).toEqual([{ projectId: projectB }])
  })

  it('saveMessageEmbedding files the embedding under the project the chat is in when it is written', async () => {
    const [msg] = await saveMessage(chatId, 'user', 'hello')
    // /api/embed read project A, then the chat moved while Gemini embedded the text.
    await moveChatToProject(chatId, projectB)
    await saveMessageEmbedding(msg.id, chatId, 'hello', new Array(768).fill(0.01))

    const stored = await testDb.select({ projectId: messageEmbeddings.projectId }).from(messageEmbeddings)
    expect(stored).toEqual([{ projectId: projectB }])
  })
})
