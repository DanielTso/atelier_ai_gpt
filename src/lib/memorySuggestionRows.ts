// Server-only DB writes of auto-memory suggestions that must NOT be callable from
// the browser. Deliberately not in the 'use server' actions module (every export
// there is a network endpoint); import it from route handlers and other server
// modules only (the actions module may import it; it must not re-export it).
import { db } from '@/db'
import { memorySuggestions } from '@/db/schema'

export async function createMemorySuggestions(projectId: number, chatId: number | null, texts: string[]) {
  if (texts.length === 0) return []
  const rows = texts.map(text => ({ projectId, chatId, text }))
  return await db.insert(memorySuggestions).values(rows).returning()
}
