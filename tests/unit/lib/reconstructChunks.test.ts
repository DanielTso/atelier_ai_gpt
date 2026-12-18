import { describe, it, expect, vi } from 'vitest'
import { reconstructChunks } from '@/lib/reconstructChunks'
import { chunkText } from '@/lib/chunking'

type Row = { id: number; content: string }

// The implementation this replaces (DocumentPreviewDialog, before F14), kept as
// the oracle: the new one must return exactly what it returned.
function reconstructChunksBefore(rows: Row[]): { id: number; text: string }[] {
  if (rows.length === 0) return []
  const result: { id: number; text: string }[] = [{ id: rows[0].id, text: rows[0].content }]
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1].content
    const curr = rows[i].content
    let overlap = 0
    const maxCheck = Math.min(prev.length, curr.length, 500)
    for (let len = 1; len <= maxCheck; len++) {
      if (prev.endsWith(curr.substring(0, len))) overlap = len
    }
    result.push({ id: rows[i].id, text: curr.substring(overlap) })
  }
  return result
}

const rows = (...contents: string[]): Row[] => contents.map((content, i) => ({ id: 10 + i, content }))

// Deterministic pseudo-random text over a small alphabet, so overlaps, repeats
// and partial matches all happen.
function text(seed: number, length: number, alphabet = 'ab. \n'): string {
  let s = seed
  let out = ''
  for (let i = 0; i < length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    out += alphabet[s % alphabet.length]
  }
  return out
}

const FIXTURES: Array<[string, Row[]]> = [
  ['empty', []],
  ['one chunk', rows('EXTRACTED BODY TEXT')],
  ['no overlap', rows('Alpha section text.', 'Beta section with the answer.')],
  ['plain overlap', rows('The quick brown fox', 'brown fox jumps over', 'jumps over the lazy dog')],
  ['whole chunk repeated', rows('abcabc', 'abcabc', 'abc')],
  ['self-overlapping prefix', rows('xxaaaa', 'aaaaab', 'aab')],
  ['an empty chunk', rows('abc', '', 'abc', 'bcd')],
  ['overlap longer than 500 is capped', rows('z'.repeat(800), 'z'.repeat(700) + 'tail')],
  ['astral characters', rows('emoji 😀😀 end', '😀 end and more')],
]

describe('reconstructChunks (F14)', () => {
  it.each(FIXTURES)('matches the previous output: %s', (_name, input) => {
    expect(reconstructChunks(input)).toEqual(reconstructChunksBefore(input))
  })

  it('matches the previous output on real chunker output', () => {
    for (const seed of [1, 2, 3]) {
      const source = text(seed, 9000, 'Steel beams. Concrete pour!\nRFI ')
      const input = chunkText(source, 2000, 400).map((c, i) => ({ id: i + 1, content: c.content }))
      expect(input.length).toBeGreaterThan(3)
      expect(reconstructChunks(input)).toEqual(reconstructChunksBefore(input))
    }
  })

  it('matches the previous output on random overlapping chunks', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const base = text(seed, 1500)
      const input: Row[] = []
      let at = 0
      for (let i = 0; at < base.length; i++) {
        const len = 50 + ((seed * 7 + i * 13) % 600)
        const back = (seed + i) % 4 === 0 ? 0 : (seed * 3 + i) % 520
        const start = Math.max(0, at - back)
        input.push({ id: i, content: base.slice(start, start + len) })
        at = start + len
      }
      expect(reconstructChunks(input)).toEqual(reconstructChunksBefore(input))
    }
  })

  // The old loop re-compared the whole candidate prefix for every length up to
  // 500 (endsWith(substring(0, len)) — about 125,000 character comparisons per
  // chunk). The overlap is now found in one pass over at most 500 characters.
  it('finds each overlap in one pass, not one comparison per candidate length', () => {
    const big = text(9, 40_000, 'abcd. ')
    const input = chunkText(big, 2000, 400).map((c, i) => ({ id: i, content: c.content }))
    const endsWith = vi.spyOn(String.prototype, 'endsWith')
    try {
      const out = reconstructChunks(input)
      expect(out).toHaveLength(input.length)
      expect(endsWith.mock.calls.length).toBeLessThanOrEqual(input.length)
    } finally {
      endsWith.mockRestore()
    }
  })
})
