// Server-only DB writes of message embeddings that must NOT be callable from the
// browser. Deliberately not in the 'use server' actions module (every export
// there is a network endpoint); import it from route handlers and other server
// modules only (the actions module may import it; it must not re-export it).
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
