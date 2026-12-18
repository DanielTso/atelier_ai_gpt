'use client'

import { useCallback, useEffect, useRef } from 'react'
import type { UIMessage } from 'ai'
import { refreshSignedUrls } from '@/app/actions'
import { replaceFilePartUrls } from '@/lib/chatRequestSize'
import { signedUrlNeedsRefresh, SIGNED_URL_REFRESH_MAX_IDS } from '@/lib/signedUrls'

// Chat attachment images reach the transcript as signed Storage URLs (24 h). A
// tab left open longer shows broken images and posts dead URLs to the model on
// the next turn. This re-signs them by attachment id and swaps the fresh URLs
// into the chat's session — the same swap the turn pipeline does when an image
// moves from its inline data URL to Storage (replaceFilePartUrls).

interface SignedAttachment {
  id: number
  chatId: number
  expiresAt: number
  /** Minted by a refresh an image load error asked for: a second error is not an expiry. */
  afterError: boolean
}

// URL → the attachment row it was signed for, filled wherever signed attachment
// URLs enter the tab (loadMessages via getChatAttachments, the turn pipeline via
// saveMessageAttachments). A URL that is not here (a data URL, a generate_image
// tool card's URL) is never refreshed.
const signedAttachments = new Map<string, SignedAttachment>()

export function rememberAttachmentUrls(
  chatId: number,
  rows: Array<{ id: number; url: string | null; expiresAt: number | null }>,
  afterError = false,
): void {
  for (const r of rows) {
    if (r.url && r.expiresAt != null) signedAttachments.set(r.url, { id: r.id, chatId, expiresAt: r.expiresAt, afterError })
  }
}

/** Test hook: the registry is module state. */
export function clearRememberedAttachmentUrls(): void {
  signedAttachments.clear()
}

// How often the open chat's URLs are checked against their expiry (and on the
// tab becoming visible again, e.g. after a laptop sleep). With the 10-minute
// refresh margin, a URL is re-signed at least 5 minutes before it expires.
const CHECK_INTERVAL_MS = 5 * 60 * 1000

function fileUrls(messages: UIMessage[]): string[] {
  return messages.flatMap(m => m.parts.flatMap(p => (p.type === 'file' ? [p.url] : [])))
}

/**
 * Keeps the open chat's attachment URLs signed. Returns the handler for an
 * image's load error. What bounds the re-signing: only URLs this tab signed are
 * refreshed, at most one request per attachment at a time, an expiry refresh
 * only inside the last 10 minutes of a URL's life, an error refresh at most once
 * per signed URL, and nothing while the chat's reply is streaming (its session
 * is being written to; the next check catches up).
 */
export function useAttachmentUrlRefresh({ chatId, messages, isChatBusy, updateChatMessages }: {
  chatId: number | null
  messages: UIMessage[]
  isChatBusy: (chatId: number) => boolean
  updateChatMessages: (chatId: number, fn: (prev: UIMessage[]) => UIMessage[]) => void
}): (url: string) => void {
  const messagesRef = useRef(messages)
  // eslint-disable-next-line react-hooks/refs -- latest-value ref read only inside the effect's check() (timer and visibility handlers), never during render; written in render so a check fired in the same commit as a message update sees the current messages
  messagesRef.current = messages
  const inFlightRef = useRef<Set<number>>(new Set())

  const refresh = useCallback(async (forChat: number, urls: string[], afterError: boolean) => {
    if (isChatBusy(forChat)) return
    const byId = new Map<number, string>()
    for (const url of urls) {
      const entry = signedAttachments.get(url)
      if (entry && entry.chatId === forChat && !inFlightRef.current.has(entry.id)) byId.set(entry.id, url)
    }
    const ids = [...byId.keys()]
    if (ids.length === 0) return
    ids.forEach(id => inFlightRef.current.add(id))
    try {
      for (let i = 0; i < ids.length; i += SIGNED_URL_REFRESH_MAX_IDS) {
        const batch = ids.slice(i, i + SIGNED_URL_REFRESH_MAX_IDS)
        let fresh: Awaited<ReturnType<typeof refreshSignedUrls>>
        try {
          fresh = await refreshSignedUrls({ kind: 'attachment', chatId: forChat, ids: batch })
        } catch {
          continue // offline or a server error: the old URLs stay, the next check asks again
        }
        // A turn may have started while the request ran: leave its session alone.
        if (isChatBusy(forChat)) return
        const swaps = new Map<string, string>()
        for (const row of fresh) {
          const oldUrl = byId.get(row.id)
          if (!oldUrl || !row.url) continue
          swaps.set(oldUrl, row.url)
          signedAttachments.delete(oldUrl)
        }
        if (swaps.size === 0) continue
        rememberAttachmentUrls(forChat, fresh, afterError)
        updateChatMessages(forChat, prev => replaceFilePartUrls(prev, swaps))
      }
    } finally {
      ids.forEach(id => inFlightRef.current.delete(id))
    }
  }, [isChatBusy, updateChatMessages])

  useEffect(() => {
    if (chatId == null) return
    const check = () => {
      const now = Date.now()
      const due = fileUrls(messagesRef.current).filter(url => {
        const entry = signedAttachments.get(url)
        return entry != null && signedUrlNeedsRefresh(entry.expiresAt, now)
      })
      if (due.length > 0) void refresh(chatId, due, false)
    }
    const onVisible = () => { if (document.visibilityState === 'visible') check() }
    check()
    const timer = setInterval(check, CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [chatId, refresh])

  return useCallback((url: string) => {
    const entry = signedAttachments.get(url)
    if (!entry || entry.afterError || entry.chatId !== chatId) return
    void refresh(entry.chatId, [url], true)
  }, [chatId, refresh])
}
