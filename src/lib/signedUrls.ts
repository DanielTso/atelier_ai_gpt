// Signed Storage download URLs expire (chat attachments after 24 h, document
// originals and thumbnails after 1 h — see src/lib/storage.ts), so a tab left
// open shows broken images and, for chat attachments, posts dead URLs to the
// model. The `refreshSignedUrls` server action (src/app/actions.ts) mints fresh
// ones. It looks each row up by id AND owner (an attachment by its chat, a
// document by its project) and signs that row's own Storage path; it never
// signs a path the client names. Client-safe: no server imports here.

/** Lifetime of a chat attachment's signed URL (getChatAttachments, saveMessageAttachments). */
export const ATTACHMENT_URL_TTL_SECONDS = 24 * 60 * 60

/** Refresh a signed URL once it is this close to expiring. */
export const SIGNED_URL_REFRESH_MARGIN_MS = 10 * 60 * 1000

/** Most ids one refreshSignedUrls call accepts; callers batch above it. */
export const SIGNED_URL_REFRESH_MAX_IDS = 100

/** True when a URL that expires at `expiresAt` (epoch ms) should be re-signed now. */
export function signedUrlNeedsRefresh(expiresAt: number, now = Date.now()): boolean {
  return now >= expiresAt - SIGNED_URL_REFRESH_MARGIN_MS
}

export type SignedUrlRefreshRequest =
  /** Chat attachments (message_attachments ids) of one chat. */
  | { kind: 'attachment'; chatId: number; ids: number[] }
  /** Documents (documents ids) of one project: the original and its thumbnail. */
  | { kind: 'document'; projectId: number; ids: number[] }

export interface RefreshedSignedUrl {
  id: number
  /** The fresh URL of the row's file (an attachment, or a document's original).
   *  A row that could not be signed is left out of the result, never null here. */
  url: string
  /** A document's thumbnail; absent for attachments. */
  thumbnailUrl?: string | null
  /** When the fresh URLs expire (epoch ms, server clock, rounded down). */
  expiresAt: number
}
