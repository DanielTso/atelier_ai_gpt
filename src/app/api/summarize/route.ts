import { generateText } from 'ai';
import { getMessagesForSummarization, getChatWithContext } from '@/app/actions';
import { updateChatSummary } from '@/lib/chatTurnDb';
import { createProvider } from '@/lib/providers';
import { apiError } from '@/lib/errors';
import { summarizeRequestSchema } from '@/lib/validation';
import { recordUsage } from '@/lib/usage';

const SUMMARIZATION_PROMPT = `You are a conversation summarizer. Your task is to create a concise summary of the conversation that preserves:
- Key topics discussed
- Important decisions made
- Relevant context and facts mentioned
- Any user preferences or requirements stated

Create a summary that would allow someone to continue the conversation naturally without losing important context.

Format: Write a brief paragraph (2-4 sentences) summarizing the key points. Be concise but comprehensive.`;

export async function POST(req: Request) {
  try {
    const body = summarizeRequestSchema.safeParse(await req.json());
    if (!body.success) {
      return apiError(body.error, 'Invalid request body', 400);
    }
    const { chatId, cutoffMessageId } = body.data;

    // Get chat to check for existing summary
    const chat = await getChatWithContext(chatId);
    if (!chat) {
      return new Response(JSON.stringify({ error: 'Chat not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Fold only messages newer than what the existing summary already covers.
    const fromMessageId = chat.summaryUpToMessageId ?? 0;
    const messagesToSummarize = await getMessagesForSummarization(chatId, cutoffMessageId, fromMessageId);

    if (messagesToSummarize.length === 0) {
      // Already up to date — not an error. Silent no-op.
      return new Response(JSON.stringify({ success: true, summarizedMessageCount: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Format messages for summarization
    const conversationText = messagesToSummarize
      .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
      .join('\n\n');

    // Include existing summary if present
    const existingSummaryContext = chat.summary
      ? `Previous conversation summary:\n${chat.summary}\n\nNew messages to incorporate:\n`
      : '';

    // Housekeeping runs on a cheap internal Gemini model, never the chat model.
    const modelName = 'gemini-3.5-flash';
    const { model: selectedModel } = await createProvider(modelName);

    // Generate summary
    const result = await generateText({
      model: selectedModel,
      messages: [
        { role: 'system', content: SUMMARIZATION_PROMPT },
        { role: 'user', content: `${existingSummaryContext}${conversationText}` }
      ],
    });

    // Usage capture (spec C6) — best-effort, recorded as soon as tokens are
    // spent (a later DB failure below doesn't un-spend them).
    void recordUsage({ chatId, projectId: chat.projectId ?? null, purpose: 'summarize', model: modelName, usage: result.totalUsage }).catch(() => {});

    const summary = result.text.trim();

    // A blocked or empty reply must not overwrite the summary or move the boundary:
    // the folded messages would then be in neither the summary nor the tail (audit
    // B22). Answer non-2xx so the client re-arms its fold gate.
    if (!summary) {
      return apiError(new Error(`empty summary (finishReason: ${result.finishReason})`), 'Summarization returned no text', 502);
    }

    // Update chat with new summary
    await updateChatSummary(chatId, summary, cutoffMessageId);

    return new Response(JSON.stringify({
      success: true,
      summary,
      summarizedMessageCount: messagesToSummarize.length,
      cutoffMessageId
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });

  } catch (error) {
    if (error instanceof Error && (error.message.includes('API Key') || error.message.includes('Unknown model provider'))) {
      return new Response(JSON.stringify({ error: error.message }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return apiError(error, 'Summarization failed');
  }
}
