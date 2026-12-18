import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDb, testDb } from '../../helpers/test-db'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

import {
  createProject,
  createChat,
  getChatMessages,
  deleteMessage,
  getAssistantReplyId,
  getRegenerateTarget,
} from '@/app/actions'
import { saveMessage } from '@/lib/chatTurnDb'

describe('message actions', () => {
  let chatId: number

  beforeEach(async () => {
    await createTestDb()
    const [project] = await createProject('P')
    const [chat] = await createChat(project.id, 'Chat')
    chatId = chat.id
  })

  it('saves a message and returns it', async () => {
    const [msg] = await saveMessage(chatId, 'user', 'Hello')
    expect(msg).toMatchObject({ chatId, role: 'user', content: 'Hello' })
    expect(msg.id).toBeDefined()
  })

  // Prior audit D6: every save waited for an UPDATE of the (single, hot) projects
  // row. The touch is best-effort recency, so the save no longer waits for it.
  it('does not wait for the project touch', async () => {
    let releaseTouch!: () => void
    const touchHeld = new Promise<void>(resolve => { releaseTouch = resolve })
    const realExecute = testDb.execute.bind(testDb)
    const spy = vi.spyOn(testDb, 'execute').mockImplementation((async (query: Parameters<typeof realExecute>[0]) => {
      await touchHeld
      return realExecute(query)
    }) as never)
    try {
      const saved = await Promise.race([
        saveMessage(chatId, 'user', 'Hello').then(rows => rows[0]?.content),
        new Promise(resolve => setTimeout(() => resolve('waited for the touch'), 1000)),
      ])
      expect(saved).toBe('Hello')
    } finally {
      releaseTouch()
      spy.mockRestore()
    }
  })

  it('returns all messages for a chat', async () => {
    await saveMessage(chatId, 'user', 'First')
    await saveMessage(chatId, 'assistant', 'Second')
    await saveMessage(chatId, 'user', 'Third')

    const msgs = await getChatMessages(chatId)
    expect(msgs).toHaveLength(3)
    const contents = msgs.map(m => m.content)
    expect(contents).toContain('First')
    expect(contents).toContain('Second')
    expect(contents).toContain('Third')
  })

  it('respects the limit parameter', async () => {
    for (let i = 0; i < 5; i++) {
      await saveMessage(chatId, 'user', `Message ${i}`)
    }

    const msgs = await getChatMessages(chatId, 3)
    expect(msgs).toHaveLength(3)
  })

  it('deletes a message', async () => {
    const [msg] = await saveMessage(chatId, 'user', 'To delete')
    await deleteMessage(msg.id)
    const msgs = await getChatMessages(chatId)
    expect(msgs).toHaveLength(0)
  })

  it('reports whether a row was deleted', async () => {
    const [msg] = await saveMessage(chatId, 'assistant', 'Reply')
    expect(await deleteMessage(msg.id)).toBe(true)
    expect(await deleteMessage(msg.id)).toBe(false)
  })

  describe('getRegenerateTarget', () => {
    it('returns the user row the newest assistant reply answers', async () => {
      const [user] = await saveMessage(chatId, 'user', 'Question')
      const [reply] = await saveMessage(chatId, 'assistant', 'Answer')
      expect(await getRegenerateTarget(chatId, reply.id)).toBe(user.id)
    })

    it('refuses a reply that is not the newest message of the chat', async () => {
      await saveMessage(chatId, 'user', 'Question')
      const [reply] = await saveMessage(chatId, 'assistant', 'Answer')
      await saveMessage(chatId, 'user', 'Follow-up')
      expect(await getRegenerateTarget(chatId, reply.id)).toBeNull()
    })

    it('refuses a user message', async () => {
      const [user] = await saveMessage(chatId, 'user', 'Question')
      expect(await getRegenerateTarget(chatId, user.id)).toBeNull()
    })

    it('refuses a reply with no user message before it', async () => {
      const [reply] = await saveMessage(chatId, 'assistant', 'Orphan')
      expect(await getRegenerateTarget(chatId, reply.id)).toBeNull()
    })

    it('refuses a reply that belongs to another chat', async () => {
      const [other] = await createChat((await createProject('Q'))[0].id, 'Other')
      await saveMessage(other.id, 'user', 'Question')
      const [reply] = await saveMessage(other.id, 'assistant', 'Answer')
      expect(await getRegenerateTarget(chatId, reply.id)).toBeNull()
    })
  })

  describe('getAssistantReplyId', () => {
    it('returns the assistant row saved right after the given user message', async () => {
      const [user] = await saveMessage(chatId, 'user', 'Question')
      const [reply] = await saveMessage(chatId, 'assistant', 'Partial answer')
      expect(await getAssistantReplyId(chatId, user.id)).toBe(reply.id)
    })

    it('returns null while the reply has not been saved', async () => {
      const [user] = await saveMessage(chatId, 'user', 'Question')
      expect(await getAssistantReplyId(chatId, user.id)).toBeNull()
    })

    it('never returns a later turn reply for a turn that saved none', async () => {
      const [first] = await saveMessage(chatId, 'user', 'Stopped before any text')
      await saveMessage(chatId, 'user', 'Second question')
      await saveMessage(chatId, 'assistant', 'Second answer')
      expect(await getAssistantReplyId(chatId, first.id)).toBeNull()
    })

    it('ignores other chats', async () => {
      const [other] = await createChat((await createProject('Q'))[0].id, 'Other')
      const [user] = await saveMessage(chatId, 'user', 'Question')
      await saveMessage(other.id, 'assistant', 'Reply in another chat')
      expect(await getAssistantReplyId(chatId, user.id)).toBeNull()
    })
  })
})
