'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { UIMessage } from 'ai'
import { extractText } from '@/lib/messageParts'

/**
 * Best-effort follow-up suggestions: when a response finishes (status
 * streaming→ready in the same chat, with an assistant message last), fetch up to
 * 3 clickable next-step chips from the housekeeping model. Cleared on chat switch
 * and the moment a new turn starts. Failures are silent — no chips, never an error.
 *
 * The chips belong to the reply they were asked for (U20): the request is not
 * cancelled when the transcript changes after the turn ends (the turn pipeline
 * swaps image URLs, writes ids into metadata…), and chips are shown only while
 * that reply, in that chat, is still the last message — so a regenerate or a
 * chat switch can never show one reply's chips under another.
 */
export function useFollowUps({ messages, status, activeChatId }: {
  messages: UIMessage[]
  status: string
  activeChatId: number | null
}) {
  const [chips, setChips] = useState<{ chatId: number | null; messageId: string; suggestions: string[] } | null>(null)
  const prevRef = useRef({ status, chatId: activeChatId })
  // The newest request: an older reply's answer that arrives after it is ignored
  // rather than overwrite its chips (Phase E review D2).
  const latestRequestRef = useRef<object | null>(null)
  const clearFollowUps = useCallback(() => setChips(null), [])

  useEffect(() => {
    const prev = prevRef.current
    prevRef.current = { status, chatId: activeChatId }
    // A transition seen across a chat switch is two chats' statuses, not a finish.
    if (prev.chatId !== activeChatId || prev.status !== 'streaming' || status !== 'ready') return

    const last = messages[messages.length - 1]
    if (!last || last.role !== 'assistant') return
    const assistantText = extractText(last.parts).trim()
    if (!assistantText) return
    const lastUser = [...messages].reverse().find(m => m.role === 'user')
    const userText = lastUser ? extractText(lastUser.parts).trim() : ''

    const chatId = activeChatId
    const messageId = last.id
    const request = {}
    latestRequestRef.current = request
    fetch('/api/suggest-followups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          ...(userText ? [{ role: 'user' as const, content: userText.slice(0, 1000) }] : []),
          { role: 'assistant' as const, content: assistantText.slice(0, 2000) },
        ],
      }),
    })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (latestRequestRef.current !== request || !Array.isArray(data?.suggestions)) return
        const suggestions = data.suggestions.filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 3)
        setChips({ chatId, messageId, suggestions })
      })
      .catch(() => { /* best-effort */ })
  }, [status, messages, activeChatId])

  // Shown only under the reply they were asked for, in its chat, while no new
  // turn is running.
  const last = messages[messages.length - 1]
  const followUps = chips && chips.chatId === activeChatId && last?.id === chips.messageId
    && status !== 'submitted' && status !== 'streaming'
    ? chips.suggestions
    : NO_CHIPS
  return { followUps, clearFollowUps }
}

const NO_CHIPS: string[] = []
