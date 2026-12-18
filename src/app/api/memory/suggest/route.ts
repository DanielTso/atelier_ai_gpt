import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { generateText } from 'ai'
import { getGeminiApiKey } from '@/lib/settings'
import {
  getChatWithContext,
  getPendingSuggestions,
} from '@/app/actions'
import { getProjectContext } from '@/lib/chatTurnDb'
import { createMemorySuggestions, countPendingSuggestions, getRecentlyDismissed } from '@/lib/memorySuggestionRows'
import { apiError } from '@/lib/errors'
import { memorySuggestRequestSchema } from '@/lib/validation'
import { messageText } from '@/lib/messageParts'
import { recordUsage } from '@/lib/usage'

const PENDING_CAP = 10

const MEMORY_SUGGEST_PROMPT = `You extract durable, project-level facts worth remembering from a construction project conversation. Return ONLY a JSON array of short fact strings (max ~12 words each). Good facts: people and their roles, company names, locations/addresses, key dates and milestones, decisions, commitments, specifications. Ignore chit-chat, questions, and anything transient.

Do NOT repeat any fact already present in EXISTING MEMORY, ALREADY SUGGESTED, or RECENTLY DISMISSED below. If nothing new is worth saving, return [].

EXISTING MEMORY:
{memory}

ALREADY SUGGESTED:
{pending}

RECENTLY DISMISSED:
{dismissed}

CONVERSATION:
`

const ok = (body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

export async function POST(req: Request) {
  try {
    const body = memorySuggestRequestSchema.safeParse(await req.json())
    if (!body.success) {
      return apiError(body.error, 'Invalid request body', 400)
    }
    // The body names no project (one an older client sends is stripped by the
    // schema): suggestions are filed on the chat's DB project. The client's nav
    // project can be stale, which used to file one project's facts on another
    // (audit U3).
    const { chatId, messages } = body.data

    const chat = await getChatWithContext(chatId)
    if (!chat) {
      return new Response(JSON.stringify({ error: 'Chat not found' }), {
        status: 404, headers: { 'Content-Type': 'application/json' },
      })
    }
    // Standalone chats have no project memory to suggest into.
    const projectId = chat.projectId
    if (projectId == null) return ok({ created: 0 })

    const apiKey = await getGeminiApiKey()
    if (!apiKey) return ok({ created: 0 })

    // Cap check — never call the model if the pending queue is full.
    const pendingCount = await countPendingSuggestions(projectId)
    if (pendingCount >= PENDING_CAP) return ok({ created: 0, capped: true })

    const [ctx, pending, dismissed] = await Promise.all([
      getProjectContext(projectId),
      getPendingSuggestions(projectId),
      getRecentlyDismissed(projectId),
    ])

    const conversationText = messages
      .slice(-12)
      .map((m) => `${m.role}: ${messageText(m)}`)
      .join('\n')

    // One pass with a function replacement (audit B26): a string replacement
    // would expand $&, $', $` and $$ inside the memory or suggestion text, and
    // chained replaces would substitute a placeholder that text itself contains.
    const slots: Record<string, string> = {
      memory: ctx?.memory?.trim() || '(none)',
      pending: pending.map(p => `- ${p.text}`).join('\n') || '(none)',
      dismissed: dismissed.map(t => `- ${t}`).join('\n') || '(none)',
    }
    const prompt =
      MEMORY_SUGGEST_PROMPT.replace(/\{(memory|pending|dismissed)\}/g, (_, slot: string) => slots[slot]) +
      conversationText

    const google = createGoogleGenerativeAI({ apiKey })
    const modelName = 'gemini-3.5-flash'
    const result = await generateText({
      model: google(modelName),
      prompt,
      maxOutputTokens: 300,
    })

    // Usage capture (spec C6) — best-effort.
    void recordUsage({ chatId, projectId, purpose: 'memory-suggest', model: modelName, usage: result.totalUsage }).catch(() => {})

    let facts: string[] = []
    try {
      const jsonMatch = result.text.match(/\[[\s\S]*\]/)
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0])
        if (Array.isArray(parsed)) facts = parsed.filter((x): x is string => typeof x === 'string')
      }
    } catch {
      // The reply holds the project facts it extracted: log its size, never its text.
      console.error(`[MemorySuggest] Failed to parse LLM response (${result.text.length} chars)`)
    }

    // Dedup (case-insensitive) against memory + pending + dismissed, then clamp to the cap.
    const norm = (s: string) => s.trim().toLowerCase()
    const seen = new Set<string>()
    ;(ctx?.memory ? ctx.memory.split('\n') : []).forEach(l => seen.add(norm(l)))
    pending.forEach(p => seen.add(norm(p.text)))
    dismissed.forEach(t => seen.add(norm(t)))

    const fresh: string[] = []
    for (const f of facts) {
      const t = f.trim()
      if (!t || seen.has(norm(t))) continue
      seen.add(norm(t))
      fresh.push(t)
      if (pendingCount + fresh.length >= PENDING_CAP) break
    }

    if (fresh.length > 0) await createMemorySuggestions(projectId, chatId, fresh)
    return ok({ created: fresh.length })
  } catch (error) {
    return apiError(error, 'Memory suggestion failed', 200)
  }
}
