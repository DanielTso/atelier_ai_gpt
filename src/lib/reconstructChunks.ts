// Longest chunk overlap looked for, in UTF-16 code units (chunks are cut with a
// 400-char overlap; the margin covers sentence-boundary snapping).
const MAX_OVERLAP = 500

/**
 * Chunks are created with 400-char overlap. Reconstruct the original text by
 * finding and removing the overlapping prefix of each subsequent chunk, keeping
 * each chunk's id attached to the trimmed piece it produced (for citation scroll
 * targeting on the Extracted-text tab).
 */
export function reconstructChunks(rows: { id: number; content: string }[]): { id: number; text: string }[] {
  if (rows.length === 0) return []
  const result: { id: number; text: string }[] = [{ id: rows[0].id, text: rows[0].content }]
  for (let i = 1; i < rows.length; i++) {
    const curr = rows[i].content
    result.push({ id: rows[i].id, text: curr.substring(overlapLength(rows[i - 1].content, curr)) })
  }
  return result
}

/**
 * The length of the longest suffix of `prev` that is a prefix of `curr`, capped
 * at MAX_OVERLAP and at both lengths. One Knuth–Morris–Pratt pass over the last
 * `max` characters of `prev`, matching against `curr`'s first `max` characters —
 * linear, where comparing every candidate length was quadratic (audit F14).
 */
function overlapLength(prev: string, curr: string): number {
  const max = Math.min(prev.length, curr.length, MAX_OVERLAP)
  if (max === 0) return 0
  // failure[k]: length of the longest proper border of curr[0..k].
  const failure = new Array<number>(max).fill(0)
  for (let k = 1, b = 0; k < max; k++) {
    while (b > 0 && curr[k] !== curr[b]) b = failure[b - 1]
    if (curr[k] === curr[b]) b++
    failure[k] = b
  }
  // Run the matcher over prev's tail; the state at the end is the answer.
  let matched = 0
  for (let k = prev.length - max; k < prev.length; k++) {
    if (matched === max) matched = failure[max - 1]
    while (matched > 0 && prev[k] !== curr[matched]) matched = failure[matched - 1]
    if (prev[k] === curr[matched]) matched++
  }
  return matched
}
