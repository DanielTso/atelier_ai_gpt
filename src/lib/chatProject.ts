import { sql } from 'drizzle-orm'

/**
 * The project a chat belongs to at the moment a row is written, as a scalar
 * subquery for an INSERT's values. A chat can be moved to another project while
 * its turn is still running (moveChatToProject re-tags the rows that exist at
 * that point), so a row written later must read the project in its own
 * statement, not take one the request read at its start. NULL for a
 * standalone chat.
 *
 * FOR SHARE orders the write against a move in flight: the move's UPDATE of the
 * chat row conflicts with it, so either the insert waits for the move to commit
 * and reads the new project, or the move waits for the insert and its re-tag
 * of the chat's children then includes the new row.
 */
export function chatProjectIdAtWrite(chatId: number) {
  return sql<number | null>`(select project_id from chats where id = ${chatId} for share)`
}
