// Server-only DB writes of message embeddings that must NOT be callable from the
// browser. Deliberately not in the 'use server' actions module (every export
// there is a network endpoint); import it from route handlers and other server
// modules only (the actions module may import it; it must not re-export it).
import { count, eq } from 'drizzle-orm'
import { db } from '@/db'
import { messageEmbeddings } from '@/db/schema'
import { chatProjectIdAtWrite } from '@/lib/chatProject'

// The embedding's project is the chat's at the moment the row is written (the
// chat can move while the text is being embedded), never a caller's value.
export async function saveMessageEmbedding(
  messageId: number,
  chatId: number,
  content: string,
  embedding: number[]
) {
  return await db.insert(messageEmbeddings).values({
    messageId,
    chatId,
    projectId: chatProjectIdAtWrite(chatId),
    content,
    embedding,
  }).onConflictDoUpdate({
    target: messageEmbeddings.messageId,
    set: { content, embedding, createdAt: new Date() },
  }).returning()
}

export async function getEmbeddingCount(scope?: { chatId?: number; projectId?: number }) {
  if (scope?.projectId) {
    const result = await db.select({ value: count() }).from(messageEmbeddings)
      .where(eq(messageEmbeddings.projectId, scope.projectId))
    return result[0]?.value ?? 0
  }
  if (scope?.chatId) {
    const result = await db.select({ value: count() }).from(messageEmbeddings)
      .where(eq(messageEmbeddings.chatId, scope.chatId))
    return result[0]?.value ?? 0
  }
  const result = await db.select({ value: count() }).from(messageEmbeddings)
  return result[0]?.value ?? 0
}
