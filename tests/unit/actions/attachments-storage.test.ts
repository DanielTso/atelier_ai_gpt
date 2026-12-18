import { describe, it, expect, beforeEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDb, testDb } from '../../helpers/test-db'
import { artifacts, chats, messageAttachments } from '@/db/schema'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

const mockIsStorageConfigured = vi.fn(() => true)
const mockUploadBuffer = vi.fn(async () => {})
const mockCreateSignedDownloadUrl = vi.fn(async (p: string) => `signed:${p}`)
const mockCreateSignedDownloadUrls = vi.fn(async (paths: string[]) => new Map(paths.map((p: string) => [p, `signed:${p}`])))
const mockRemoveObjects = vi.fn<(paths: string[]) => Promise<void>>(async () => {})
const mockListObjects = vi.fn<(prefix: string) => Promise<Array<{ name: string; createdAt: string | null }>>>(async () => [])
type Folder = { files: Array<{ name: string; createdAt: string | null }>; folders: string[] }
const mockListFolder = vi.fn<(prefix: string) => Promise<Folder>>(async () => ({ files: [], folders: [] }))

vi.mock('@/lib/storage', () => ({
  get isStorageConfigured() { return mockIsStorageConfigured },
  get uploadBuffer() { return mockUploadBuffer },
  get createSignedDownloadUrl() { return mockCreateSignedDownloadUrl },
  get createSignedDownloadUrls() { return mockCreateSignedDownloadUrls },
  get removeObjects() { return mockRemoveObjects },
  get listObjects() { return mockListObjects },
  get listFolder() { return mockListFolder },
}))

import {
  createProject,
  createChat,
  moveChatToProject,
  deleteProject,
  getProjects,
  saveMessageAttachments,
  getChatAttachments,
  deleteChat,
  deleteMessage,
} from '@/app/actions'
import { createArtifact, addArtifactVersion } from '@/lib/artifacts/artifactRows'
import { saveMessage } from '@/lib/chatTurnDb'

describe('attachment storage lifecycle', () => {
  let chatId: number
  let messageId: number

  beforeEach(async () => {
    await createTestDb()
    mockIsStorageConfigured.mockReturnValue(true)
    mockUploadBuffer.mockReset()
    mockUploadBuffer.mockResolvedValue(undefined)
    mockCreateSignedDownloadUrl.mockReset()
    mockCreateSignedDownloadUrl.mockImplementation(async (p: string) => `signed:${p}`)
    mockCreateSignedDownloadUrls.mockReset()
    mockCreateSignedDownloadUrls.mockImplementation(async (paths: string[]) => new Map(paths.map((p: string) => [p, `signed:${p}`])))
    mockRemoveObjects.mockReset()
    mockRemoveObjects.mockResolvedValue(undefined)
    mockListObjects.mockReset()
    mockListObjects.mockResolvedValue([])
    mockListFolder.mockReset()
    mockListFolder.mockResolvedValue({ files: [], folders: [] })

    const [project] = await createProject('P')
    const [chat] = await createChat(project.id, 'Chat')
    chatId = chat.id
    const [msg] = await saveMessage(chatId, 'user', 'Hello')
    messageId = msg.id
  })

  it('configured → saves storagePath and null dataUrl, calls uploadBuffer with decoded bytes', async () => {
    const dataUrl = 'data:image/png;base64,QUJD'
    const [row] = await saveMessageAttachments(messageId, chatId, [
      { filename: 'pic.png', mediaType: 'image/png', dataUrl, fileSize: 3 },
    ])

    expect(row.storagePath).toBe(`attachments/${chatId}/${messageId}/0-pic.png`)
    expect(row.dataUrl).toBeNull()

    expect(mockUploadBuffer).toHaveBeenCalledOnce()
    const [path, buf, mime] = mockUploadBuffer.mock.calls[0] as unknown as [string, Buffer, string]
    expect(path).toBe(`attachments/${chatId}/${messageId}/0-pic.png`)
    expect(buf).toEqual(Buffer.from('ABC'))
    expect(mime).toBe('image/png')
  })

  it('configured → returns each saved row with a signed url, in input order', async () => {
    const saved = await saveMessageAttachments(messageId, chatId, [
      { filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
      { filename: 'b.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    expect(saved.map(r => r.url)).toEqual([
      `signed:attachments/${chatId}/${messageId}/0-a.png`,
      `signed:attachments/${chatId}/${messageId}/1-b.png`,
    ])
  })

  it('configured → never returns fewer rows than it was given (the client pairs them by index)', async () => {
    // Simulate an insert whose RETURNING comes back short: silently dropping the
    // missing row would shift every later index onto the wrong image.
    const realInsert = testDb.insert.bind(testDb)
    const spy = vi.spyOn(testDb, 'insert').mockImplementationOnce(((table: Parameters<typeof realInsert>[0]) => {
      const builder = realInsert(table)
      return {
        values: (rows: Parameters<typeof builder.values>[0]) => {
          const query = builder.values(rows)
          return { returning: async () => (await query.returning()).slice(1) }
        },
      }
    }) as never)
    try {
      await expect(saveMessageAttachments(messageId, chatId, [
        { filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
        { filename: 'b.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
      ])).rejects.toThrow(/attachment/i)
    } finally {
      spy.mockRestore()
    }
  })

  it('configured → a signing failure still saves the rows, with a null url', async () => {
    mockCreateSignedDownloadUrls.mockRejectedValue(new Error('sign failed'))
    const saved = await saveMessageAttachments(messageId, chatId, [
      { filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    expect(saved).toHaveLength(1)
    expect(saved[0].url).toBeNull()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
  })

  it('NOT configured → returns a null url (the data URL stays the source)', async () => {
    mockIsStorageConfigured.mockReturnValue(false)
    const [row] = await saveMessageAttachments(messageId, chatId, [
      { filename: 'pic.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    expect(row.url).toBeNull()
  })

  it('NOT configured → saves dataUrl, null storagePath, uploadBuffer NOT called', async () => {
    mockIsStorageConfigured.mockReturnValue(false)
    const dataUrl = 'data:image/png;base64,QUJD'
    const [row] = await saveMessageAttachments(messageId, chatId, [
      { filename: 'pic.png', mediaType: 'image/png', dataUrl, fileSize: 3 },
    ])

    expect(row.dataUrl).toBe(dataUrl)
    expect(row.storagePath).toBeNull()
    expect(mockUploadBuffer).not.toHaveBeenCalled()
  })

  it('configured → getChatAttachments returns signed url, correct mediaType and messageId', async () => {
    await saveMessageAttachments(messageId, chatId, [
      { filename: 'p.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])

    const rows = await getChatAttachments(chatId)
    expect(rows).toHaveLength(1)
    expect(rows[0].url).toBe(`signed:attachments/${chatId}/${messageId}/0-p.png`)
    expect(rows[0].mediaType).toBe('image/png')
    expect(rows[0].messageId).toBe(messageId)
  })

  it('legacy row (not configured) → getChatAttachments returns the dataUrl as url', async () => {
    mockIsStorageConfigured.mockReturnValue(false)
    const dataUrl = 'data:image/png;base64,QUJD'
    await saveMessageAttachments(messageId, chatId, [
      { filename: 'p.png', mediaType: 'image/png', dataUrl, fileSize: 3 },
    ])

    // Reset to "configured" so getChatAttachments would normally do storage lookups —
    // but this row has no storagePath so it should fall back to the dataUrl.
    mockIsStorageConfigured.mockReturnValue(true)

    const rows = await getChatAttachments(chatId)
    expect(rows[0].url).toBe(dataUrl)
  })

  it('mid-batch upload failure removes already-uploaded objects and throws (no orphans, no partial insert)', async () => {
    // First upload succeeds, second throws.
    mockUploadBuffer
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('storage 500'))

    await expect(saveMessageAttachments(messageId, chatId, [
      { filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
      { filename: 'b.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])).rejects.toThrow('storage 500')

    // The one object that did upload is cleaned up...
    expect(mockRemoveObjects).toHaveBeenCalledWith([`attachments/${chatId}/${messageId}/0-a.png`])
    // ...and nothing was inserted (all-or-nothing).
    const rows = await getChatAttachments(chatId)
    expect(rows).toHaveLength(0)
  })

  // Phase E review A2: the path comes from the caller's ids, so a message of
  // another chat must be refused before anything is uploaded or written.
  it.each([true, false])('refuses a message id that is not in the chat, and writes nothing (Storage %s)', async (configured) => {
    mockIsStorageConfigured.mockReturnValue(configured)
    const [otherChat] = await createChat((await createProject('Other'))[0].id, 'Other chat')
    const [foreign] = await saveMessage(otherChat.id, 'user', 'Not yours')
    await expect(saveMessageAttachments(foreign.id, chatId, [
      { filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])).rejects.toThrow('Message not found in this chat')
    expect(mockUploadBuffer).not.toHaveBeenCalled()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
    expect(await testDb.select().from(messageAttachments)).toHaveLength(0)
  })

  it('never replaces an existing object: a second save of the same message and index leaves the first object and row alone', async () => {
    // Storage that refuses to overwrite when asked not to upsert, as Supabase does.
    const stored = new Map<string, Buffer>()
    mockUploadBuffer.mockImplementation((async (path: string, buffer: Buffer, _type: string, opts?: { upsert?: boolean }) => {
      if (stored.has(path) && opts?.upsert !== true) throw new Error('The resource already exists')
      stored.set(path, buffer)
    }) as never)
    const path = `attachments/${chatId}/${messageId}/0-a.png`
    await saveMessageAttachments(messageId, chatId, [
      { filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    expect(mockUploadBuffer).toHaveBeenLastCalledWith(path, Buffer.from('ABC'), 'image/png', { upsert: false })

    await expect(saveMessageAttachments(messageId, chatId, [
      { filename: 'a.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,WFla', fileSize: 3 },
    ])).rejects.toThrow('already exists')
    expect(stored.get(path)).toEqual(Buffer.from('ABC'))
    expect(mockRemoveObjects).not.toHaveBeenCalled()
    const rows = await testDb.select().from(messageAttachments)
    expect(rows.map(r => r.storagePath)).toEqual([path])
  })

  it('rejects an attachment whose decoded size exceeds the cap', async () => {
    const huge = 'A'.repeat(Math.ceil((20 * 1024 * 1024 * 4) / 3) + 8)
    await expect(saveMessageAttachments(messageId, chatId, [
      { filename: 'big.png', mediaType: 'image/png', dataUrl: `data:image/png;base64,${huge}`, fileSize: huge.length },
    ])).rejects.toThrow('Attachment too large')
  })

  // E1a review: saveGeneratedImage stored any client-named storagePath, and
  // deleteMessage/deleteChat then removed whatever object that row named. The
  // server links generate_image results itself now (linkGeneratedImages, not an
  // action), so no server action may accept a Storage path for an attachment.
  it('no server action links a client-named Storage path to a message', async () => {
    const actions = await import('@/app/actions')
    expect('saveGeneratedImage' in actions).toBe(false)
  })

  it('configured → deleteChat calls removeObjects with the stored path', async () => {
    await saveMessageAttachments(messageId, chatId, [
      { filename: 'p.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])

    await deleteChat(chatId)

    expect(mockRemoveObjects).toHaveBeenCalledOnce()
    const [paths] = mockRemoveObjects.mock.calls[0] as unknown as [string[]]
    expect(paths).toEqual([`attachments/${chatId}/${messageId}/0-p.png`])
  })

  it('configured → deleteMessage removes that message\'s stored objects and its attachment rows', async () => {
    await saveMessageAttachments(messageId, chatId, [
      { filename: 'p.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    const [other] = await saveMessage(chatId, 'assistant', 'Kept')
    await saveMessageAttachments(other.id, chatId, [
      { filename: 'k.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])

    expect(await deleteMessage(messageId)).toBe(true)

    expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith([`attachments/${chatId}/${messageId}/0-p.png`])
    expect((await getChatAttachments(chatId)).map(a => a.messageId)).toEqual([other.id])
  })

  it('configured → deleteMessage keeps a generated image an artifact of the chat embeds, removes an unreferenced one', async () => {
    const embedded = `attachments/${chatId}/generated/0b7f6a2e-1c3d-4e5f-8a9b-0c1d2e3f4a5b.png`
    const unreferenced = `attachments/${chatId}/generated/9f8e7d6c-5b4a-4321-8fed-cba987654321.png`
    const [reply] = await saveMessage(chatId, 'assistant', 'Here is the page')
    // Linked the way /api/chat links generate_image results (linkGeneratedImages).
    await testDb.insert(messageAttachments).values([embedded, unreferenced].map(storagePath => ({
      messageId: reply.id, chatId, filename: 'generated-image.png', mediaType: 'image/png', storagePath, dataUrl: null, fileSize: 0,
    })))
    await testDb.insert(artifacts).values({
      chatId, type: 'html', title: 'Page', storagePath: `artifacts/${chatId}/page.html`, format: 'html',
      content: `<img src="/api/files/raw?path=${encodeURIComponent(embedded)}&sig=deadbeef">`,
    })

    expect(await deleteMessage(reply.id)).toBe(true)

    expect(mockRemoveObjects).toHaveBeenCalledExactlyOnceWith([unreferenced])
    expect(await testDb.select().from(messageAttachments).where(eq(messageAttachments.messageId, reply.id))).toEqual([])
  })

  it('configured → deleteChat sweeps the chat\'s pending/ and generated/ prefixes', async () => {
    mockListObjects.mockImplementation(async (prefix: string) => (
      prefix === `attachments/${chatId}/pending`
        ? [{ name: 'a1b2c3d4-0000-4000-8000-000000000000-notes.txt', createdAt: new Date().toISOString() }]
        : prefix === `attachments/${chatId}/generated`
          ? [{ name: 'kept.png', createdAt: null }]
          : []
    ))

    await deleteChat(chatId)

    expect(mockListObjects.mock.calls.map(c => c[0]).sort()).toEqual([`attachments/${chatId}/generated`, `attachments/${chatId}/pending`])
    expect(mockRemoveObjects.mock.calls.map(c => c[0]).sort()).toEqual([
      [`attachments/${chatId}/generated/kept.png`],
      [`attachments/${chatId}/pending/a1b2c3d4-0000-4000-8000-000000000000-notes.txt`],
    ])
    expect(await testDb.select().from(chats).where(eq(chats.id, chatId))).toEqual([])
  })

  it('configured → deleteChat still succeeds when the sweep fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mockListObjects.mockRejectedValue(new Error('storage down'))

      await expect(deleteChat(chatId)).resolves.toBeUndefined()

      expect(await testDb.select().from(chats).where(eq(chats.id, chatId))).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })
})

// Audit X4: deleting a project swept nothing, so every document, image, artifact
// and attachment object it owned stayed in Storage with no row left to find it.
describe('deleteProject sweeps the project\'s Storage', () => {
  let a: number // the project being deleted
  let b: number // a project that survives
  let chatA: number
  let msgA: number

  beforeEach(async () => {
    await createTestDb()
    mockIsStorageConfigured.mockReturnValue(true)
    mockRemoveObjects.mockReset()
    mockRemoveObjects.mockResolvedValue(undefined)
    mockListObjects.mockReset()
    mockListObjects.mockResolvedValue([])
    mockListFolder.mockReset()
    mockListFolder.mockResolvedValue({ files: [], folders: [] })
    mockUploadBuffer.mockReset()
    mockUploadBuffer.mockResolvedValue(undefined)

    ;[{ id: a }] = await createProject('A')
    ;[{ id: b }] = await createProject('B')
    ;[{ id: chatA }] = await createChat(a, 'In A')
    ;[{ id: msgA }] = await saveMessage(chatA, 'user', 'Hello')
  })

  const file = (name: string) => ({ name, createdAt: null })
  const removed = () => mockRemoveObjects.mock.calls.flatMap(c => c[0] as string[]).sort()

  it('removes the project\'s documents, images, artifacts and chat attachments, and nothing of another project', async () => {
    await saveMessageAttachments(msgA, chatA, [
      { filename: 'p.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    mockUploadBuffer.mockClear()

    // An artifact created in A whose file is under A's prefix, with a second version.
    const [own] = await createArtifact({ chatId: chatA, type: 'pdf', title: 'Own', storagePath: `artifacts/${a}/uuid-own/own-v1.pdf` })
    await addArtifactVersion(own.id, { type: 'pdf', title: 'Own', format: null, content: null, storagePath: `artifacts/${a}/uuid-own2/own-v2.pdf` })
    // An artifact created in B, then moved into A: its file stays under B's prefix
    // but the project delete cascades its row, so its file goes too.
    const [chatFromB] = await createChat(b, 'Moved into A')
    await createArtifact({ chatId: chatFromB.id, type: 'pdf', title: 'In', storagePath: `artifacts/${b}/uuid-in/in.pdf` })
    await moveChatToProject(chatFromB.id, a)
    // An artifact created in A, then moved out to B: its file stays under A's
    // prefix but it is B's now, so it must survive the sweep of A's prefix.
    const [chatToB] = await createChat(a, 'Moved out to B')
    const [out] = await createArtifact({ chatId: chatToB.id, type: 'html', title: 'Out', storagePath: `artifacts/${a}/uuid-out/out.html` })
    await moveChatToProject(chatToB.id, b)

    const tree: Record<string, { files: string[]; folders: string[] }> = {
      [`documents/${a}/`]: { files: [], folders: ['5'] },
      [`documents/${a}/5/`]: { files: ['a.pdf', 'extracted.txt'], folders: ['rev2'] },
      [`documents/${a}/5/rev2/`]: { files: ['b.pdf', 'extracted.txt'], folders: [] },
      [`images/${a}/`]: { files: ['i.png'], folders: [] },
      [`artifacts/${a}/`]: { files: [], folders: ['uuid-own', 'uuid-own2', 'uuid-out', 'uuid-orphan'] },
      [`artifacts/${a}/uuid-own/`]: { files: ['own-v1.pdf'], folders: [] },
      [`artifacts/${a}/uuid-own2/`]: { files: ['own-v2.pdf'], folders: [] },
      [`artifacts/${a}/uuid-out/`]: { files: ['out.html'], folders: [] },
      [`artifacts/${a}/uuid-orphan/`]: { files: ['failed-upload.pdf'], folders: [] },
    }
    mockListFolder.mockImplementation(async (prefix: string) => {
      const node = tree[prefix]
      return node ? { files: node.files.map(file), folders: node.folders } : { files: [], folders: [] }
    })
    mockListObjects.mockImplementation(async (prefix: string) => (
      prefix === `attachments/${chatA}/pending` ? [file('abandoned.txt')]
        : prefix === `attachments/${chatA}/generated` ? [file('g.png')]
          : []
    ))

    await deleteProject(a)

    expect(removed()).toEqual([
      `artifacts/${a}/uuid-orphan/failed-upload.pdf`,
      `artifacts/${a}/uuid-own/own-v1.pdf`,
      `artifacts/${a}/uuid-own2/own-v2.pdf`,
      `artifacts/${b}/uuid-in/in.pdf`,
      `attachments/${chatA}/${msgA}/0-p.png`,
      `attachments/${chatA}/generated/g.png`,
      `attachments/${chatA}/pending/abandoned.txt`,
      `documents/${a}/5/a.pdf`,
      `documents/${a}/5/extracted.txt`,
      `documents/${a}/5/rev2/b.pdf`,
      `documents/${a}/5/rev2/extracted.txt`,
      `images/${a}/i.png`,
    ])
    // Every folder is listed with its trailing separator, so documents/1 can
    // never reach documents/12.
    expect(mockListFolder.mock.calls.every(([prefix]) => prefix.endsWith('/'))).toBe(true)
    // The cascade ran; the moved-out artifact and project B are untouched.
    expect((await getProjects()).map(p => p.id)).toEqual([b])
    expect(await testDb.select({ id: artifacts.id }).from(artifacts).where(eq(artifacts.id, out.id))).toEqual([{ id: out.id }])
  })

  it('still deletes the project when Storage fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await saveMessageAttachments(msgA, chatA, [
        { filename: 'p.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
      ])
      await createArtifact({ chatId: chatA, type: 'pdf', title: 'Own', storagePath: `artifacts/${a}/uuid-own/own.pdf` })
      mockListFolder.mockRejectedValue(new Error('storage down'))
      mockListObjects.mockRejectedValue(new Error('storage down'))
      mockRemoveObjects.mockRejectedValue(new Error('storage down'))

      await expect(deleteProject(a)).resolves.toBeUndefined()

      expect((await getProjects()).map(p => p.id)).toEqual([b])
    } finally {
      warn.mockRestore()
    }
  })

  // Fix round 1: supabase-js has no fetch timeout, so a Storage call that hangs
  // must not hold the delete back. The rows go first; Storage is swept after.
  it('deletes the project before any Storage call, so a hung Storage call cannot stop it', async () => {
    await saveMessageAttachments(msgA, chatA, [
      { filename: 'p.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    await createArtifact({ chatId: chatA, type: 'pdf', title: 'Own', storagePath: `artifacts/${a}/uuid-own/own.pdf` })
    const hang = () => new Promise<never>(() => {})
    mockListFolder.mockImplementation(hang)
    mockListObjects.mockImplementation(hang)
    mockRemoveObjects.mockImplementation(hang)

    void deleteProject(a)

    await vi.waitFor(async () => expect((await getProjects()).map(p => p.id)).toEqual([b]))
  })

  it('makes no Storage call when the delete itself fails', async () => {
    await saveMessageAttachments(msgA, chatA, [
      { filename: 'p.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    await createArtifact({ chatId: chatA, type: 'pdf', title: 'Own', storagePath: `artifacts/${b}/uuid-in/in.pdf` })
    const spy = vi.spyOn(testDb, 'delete').mockImplementationOnce((() => { throw new Error('db down') }) as never)
    try {
      await expect(deleteProject(a)).rejects.toThrow('db down')
    } finally {
      spy.mockRestore()
    }

    expect(mockListFolder).not.toHaveBeenCalled()
    expect(mockListObjects).not.toHaveBeenCalled()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
    expect((await getProjects()).map(p => p.id).sort()).toEqual([a, b].sort())
  })

  // Phase E review C3: when the lookup that plans the sweep fails, the delete still
  // runs and nothing is swept.
  it('deletes the project, sweeping nothing, when the sweep lookup fails', async () => {
    await saveMessageAttachments(msgA, chatA, [
      { filename: 'p.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
    ])
    await createArtifact({ chatId: chatA, type: 'pdf', title: 'Own', storagePath: `artifacts/${a}/uuid-own/own.pdf` })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const spy = vi.spyOn(testDb, 'select').mockImplementationOnce((() => { throw new Error('db down') }) as never)
    try {
      await expect(deleteProject(a)).resolves.toBeUndefined()
      expect(String(warn.mock.calls[0]?.[0])).toMatch(/storage cleanup lookup failed/)
    } finally {
      spy.mockRestore()
      warn.mockRestore()
    }

    expect(mockListFolder).not.toHaveBeenCalled()
    expect(mockListObjects).not.toHaveBeenCalled()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
    expect((await getProjects()).map(p => p.id)).toEqual([b])
  })

  it('makes no Storage call when Storage is not configured', async () => {
    mockIsStorageConfigured.mockReturnValue(false)

    await deleteProject(a)

    expect(mockListFolder).not.toHaveBeenCalled()
    expect(mockListObjects).not.toHaveBeenCalled()
    expect(mockRemoveObjects).not.toHaveBeenCalled()
    expect((await getProjects()).map(p => p.id)).toEqual([b])
  })
})
