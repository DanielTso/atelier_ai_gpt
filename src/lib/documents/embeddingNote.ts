// The informational note a 'ready' document carries in error_message when its
// ingest stopped embedding early (the embed pool's breaker tripped after some
// chunks embedded, C2 review): the rest of its chunks are stored without a
// vector, so they are found by keyword search only. The chunk-embedding backfill
// (src/lib/chunkEmbeddingBackfill.ts) clears the note once none is left.
// A note on a 'ready' row is allowed by documentStatusSet (an explicit
// errorMessage survives the 'ready' clear); the UI shows it with the Partial
// badge. Client-safe: no imports.

export const EMBEDDING_STOPPED_NOTE_PREFIX = 'Embedding stopped early'

export function embeddingStoppedNote(keywordOnly: number, total: number): string {
  return `${EMBEDDING_STOPPED_NOTE_PREFIX}: ${keywordOnly} of ${total} chunks are searchable by keyword only until they are re-embedded.`
}
