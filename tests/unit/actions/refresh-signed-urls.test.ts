import { describe, it, expect, beforeEach, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDb, testDb } from '../../helpers/test-db'
import { documents, messageAttachments } from '@/db/schema'

vi.mock('@/db', () => ({
  get db() {
    return testDb
  },
}))

const mockIsStorageConfigured = vi.fn(() => true)
const mockCreateSignedDownloadUrls = vi.fn(async (paths: string[], ttl?: number) => new Map(paths.map(p => [p, `fresh:${p}:${ttl}`])))

vi.mock('@/lib/storage', () => ({
  get isStorageConfigured() { return mockIsStorageConfigured },
  get createSignedDownloadUrls() { return mockCreateSignedDownloadUrls },
  DOCUMENT_URL_TTL_SECONDS: 3600,
}))

import { createProject, createChat, refreshSignedUrls } from '@/app/actions'
import { saveMessage } from '@/lib/chatTurnDb'

// A long-open tab's signed URLs expire. refreshSignedUrls re-signs rows the
// caller names by id, and only rows of the chat (or project) it names: never a
// Storage path from the client.
describe('refreshSignedUrls', () => {
  let projectA: number
  let projectB: number
  let chatA: number
  let chatB: number
  let ownAttachment: number
  let dataUrlAttachment: number
  let foreignAttachment: number

  beforeEach(async () => {
    await createTestDb()
    mockIsStorageConfigured.mockReturnValue(true)
    mockCreateSignedDownloadUrls.mockClear()
    ;[{ id: projectA }] = await createProject('A')
    ;[{ id: projectB }] = await createProject('B')
    ;[{ id: chatA }] = await createChat(projectA, 'A chat')
    ;[{ id: chatB }] = await createChat(projectB, 'B chat')
    const [msgA] = await saveMessage(chatA, 'user', 'hi')
    const [msgB] = await saveMessage(chatB, 'user', 'hi')
    const rows = await testDb.insert(messageAttachments).values([
      { messageId: msgA.id, chatId: chatA, filename: 'a.png', mediaType: 'image/png', storagePath: `attachments/${chatA}/${msgA.id}/0-a.png`, fileSize: 3 },
      { messageId: msgA.id, chatId: chatA, filename: 'old.png', mediaType: 'image/png', dataUrl: 'data:image/png;base64,QUJD', fileSize: 3 },
      { messageId: msgB.id, chatId: chatB, filename: 'b.png', mediaType: 'image/png', storagePath: `attachments/${chatB}/${msgB.id}/0-b.png`, fileSize: 3 },
    ]).returning()
    ;[ownAttachment, dataUrlAttachment, foreignAttachment] = rows.map(r => r.id)
  })

  it('re-signs an attachment of the chat for 24 hours and says when the new URL expires', async () => {
    const before = Date.now()
    const out = await refreshSignedUrls({ kind: 'attachment', chatId: chatA, ids: [ownAttachment] })

    expect(out).toEqual([{ id: ownAttachment, url: `fresh:attachments/${chatA}/${(await msgOf(ownAttachment))}/0-a.png:86400`, expiresAt: expect.any(Number) }])
    expect(out[0].expiresAt).toBeGreaterThanOrEqual(before + 86_400_000 - 1000)
    expect(out[0].expiresAt).toBeLessThanOrEqual(Date.now() + 86_400_000)
  })

  it('never signs an attachment of another chat, or a data-URL row, whatever ids are named', async () => {
    const out = await refreshSignedUrls({ kind: 'attachment', chatId: chatA, ids: [ownAttachment, foreignAttachment, dataUrlAttachment, 999_999] })

    expect(out.map(r => r.id)).toEqual([ownAttachment])
    const signed = mockCreateSignedDownloadUrls.mock.calls.flatMap(c => c[0])
    expect(signed.some(p => p.includes(`attachments/${chatB}/`))).toBe(false)
  })

  it('re-signs a document of the project (original and thumbnail) for an hour, and no other project\'s', async () => {
    const [doc] = await testDb.insert(documents).values({
      projectId: projectA, filename: 'spec.pdf', mimeType: 'application/pdf', fileSize: 10, charCount: 0,
      status: 'ready', storagePath: `documents/${projectA}/1/spec.pdf`, thumbnailPath: `documents/${projectA}/1/thumb.png`,
    }).returning()
    const [other] = await testDb.insert(documents).values({
      projectId: projectB, filename: 'x.pdf', mimeType: 'application/pdf', fileSize: 10, charCount: 0,
      status: 'ready', storagePath: `documents/${projectB}/2/x.pdf`,
    }).returning()

    const out = await refreshSignedUrls({ kind: 'document', projectId: projectA, ids: [doc.id, other.id] })

    expect(out).toEqual([{
      id: doc.id,
      url: `fresh:documents/${projectA}/1/spec.pdf:3600`,
      thumbnailUrl: `fresh:documents/${projectA}/1/thumb.png:3600`,
      expiresAt: expect.any(Number),
    }])
  })

  // Review fix round 1: a document whose original fails to sign is left out, so a
  // caller replacing URLs by the result keeps the one it has.
  it('leaves out a document whose original could not be signed', async () => {
    const [signed] = await testDb.insert(documents).values({
      projectId: projectA, filename: 'ok.pdf', mimeType: 'application/pdf', fileSize: 10, charCount: 0,
      status: 'ready', storagePath: `documents/${projectA}/1/ok.pdf`,
    }).returning()
    const [unsigned] = await testDb.insert(documents).values({
      projectId: projectA, filename: 'gone.pdf', mimeType: 'application/pdf', fileSize: 10, charCount: 0,
      status: 'ready', storagePath: `documents/${projectA}/2/gone.pdf`,
    }).returning()
    mockCreateSignedDownloadUrls.mockImplementationOnce(async (paths: string[], ttl?: number) =>
      new Map(paths.filter(p => !p.endsWith('gone.pdf')).map(p => [p, `fresh:${p}:${ttl}`])))

    const out = await refreshSignedUrls({ kind: 'document', projectId: projectA, ids: [signed.id, unsigned.id] })

    expect(out.map(r => r.id)).toEqual([signed.id])
    // What a caller does with the result: replace by id. The unsigned document keeps its URL.
    const shown = new Map([[signed.id, 'old:ok'], [unsigned.id, 'old:gone']])
    for (const r of out) if (r.url) shown.set(r.id, r.url)
    expect(shown.get(unsigned.id)).toBe('old:gone')
  })

  it('returns nothing, and calls Storage for nothing, for malformed or oversized requests', async () => {
    expect(await refreshSignedUrls({ kind: 'attachment', chatId: chatA, ids: [] })).toEqual([])
    expect(await refreshSignedUrls({ kind: 'attachment', chatId: -1, ids: [ownAttachment] })).toEqual([])
    expect(await refreshSignedUrls({ kind: 'attachment', chatId: chatA, ids: [1.5] })).toEqual([])
    expect(await refreshSignedUrls({ kind: 'attachment', chatId: chatA, ids: Array.from({ length: 101 }, (_, i) => i + 1) })).toEqual([])
    expect(await refreshSignedUrls({ kind: 'bogus', ids: [1] } as never)).toEqual([])
    expect(mockCreateSignedDownloadUrls).not.toHaveBeenCalled()
  })

  it('returns nothing when Storage is not configured', async () => {
    mockIsStorageConfigured.mockReturnValue(false)
    expect(await refreshSignedUrls({ kind: 'attachment', chatId: chatA, ids: [ownAttachment] })).toEqual([])
  })
})

async function msgOf(attachmentId: number) {
  const [row] = await testDb.select({ messageId: messageAttachments.messageId }).from(messageAttachments).where(eq(messageAttachments.id, attachmentId))
  return row.messageId
}
