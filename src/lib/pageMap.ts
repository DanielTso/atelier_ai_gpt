import { PAGE_ANCHOR_RE } from '@/lib/documents/windowing'

export function buildPageMap(fullText: string): { page: number; start: number }[] {
  const map: { page: number; start: number }[] = []
  for (const m of fullText.matchAll(PAGE_ANCHOR_RE)) {
    map.push({ page: Number(m[1]), start: m.index ?? 0 })
  }
  return map
}

export function pageRangeFor(
  map: { page: number; start: number }[], start: number, end: number,
): { pageStart: number; pageEnd: number } | null {
  if (map.length === 0) return null
  let pageStart = map[0].page
  let pageEnd = map[0].page
  for (const a of map) {
    if (a.start <= start) pageStart = a.page
    if (a.start < end) pageEnd = a.page
    else break
  }
  return { pageStart, pageEnd }
}

/** Provenance header prepended to vision-derived text runs so it lands inside
 * chunk content and flows into retrieval context (same pattern as web ingest's
 * Source: header). */
export function visionRunHeader(first: number, last: number): string {
  return first === last ? `[page ${first} · vision]` : `[pages ${first}–${last} · vision]`
}

const LEADING_ANCHOR_RE = /^# Page (\d+)[ \t]*(?:\r?\n|$)/

// An anchor line as PAGE_ANCHOR_RE finds one (a whole line "# Page n" plus
// trailing whitespace), with its line break, so a dropped anchor takes its line.
const ANCHOR_LINE_RE = /^# Page (\d+)[^\S\n]*(?:\n|$)/gm

/** A run's anchors made absolute and strictly increasing inside [first, last]
 * (C5 review). The model is told each page's absolute number, but some runs
 * come back numbered from 1 (or 0): when the leading anchor is outside the run,
 * every anchor is shifted so it lands on `first`. Any anchor still outside the
 * run, or not above the one before it (a duplicate, a step back), is dropped
 * and its text joins the page before. Monotonic runs in page order keep the
 * whole document's anchors monotonic, which read_document's fromPage lookup
 * (the first anchor at or past N) and pageMap's chunk stamping rely on. */
function normalizeRunAnchors(first: number, last: number, text: string): string {
  const lines = [...text.matchAll(ANCHOR_LINE_RE)]
  if (lines.length === 0) return text
  const lead = Number(lines[0][1])
  const shift = lead < first || lead > last ? first - lead : 0
  let previous = first - 1
  let out = ''
  let pos = 0
  for (const m of lines) {
    const index = m.index ?? 0
    const page = Number(m[1]) + shift
    out += text.slice(pos, index)
    if (page >= first && page <= last && page > previous) {
      out += `# Page ${page}${m[0].endsWith('\n') ? '\n' : ''}`
      previous = page
    }
    pos = index + m[0].length
  }
  return out + text.slice(pos)
}

/** A vision run as it goes into the document text: its page anchor first, then
 * the provenance header, then the transcription. The model is prompted to open
 * each page with "# Page <n>"; that leading heading is moved above the header,
 * and a run with no "# Page <first>" heading line anywhere gets one (audit X1).
 * A run whose heading follows a preamble line keeps its own heading, and the
 * header leads, so no page is anchored twice (a duplicate would inflate
 * read_document's anchor count). With the anchor first, the header belongs to
 * its own page for pageMap and for read_document windows, which start and end
 * on anchors. The run's anchors are first made absolute and increasing
 * (normalizeRunAnchors). */
export function visionRunText(first: number, last: number, rawText: string): string {
  const text = normalizeRunAnchors(first, last, rawText)
  const header = visionRunHeader(first, last)
  const lead = LEADING_ANCHOR_RE.exec(text)
  if (lead) return `# Page ${lead[1]}\n${header}\n${text.slice(lead[0].length)}`
  // Same line shape as PAGE_ANCHOR_RE, so "# Page 4" never matches "# Page 40".
  if (new RegExp(`^# Page ${first}\\s*$`, 'm').test(text)) return `${header}\n${text}`
  return `# Page ${first}\n${header}\n${text}`
}

/** The per-page hybrid splice: each text-path page under its own "# Page n"
 * anchor, and each vision run (in page order) in place of the pages it covers.
 * Every page then carries an anchor, so pageMap stamps each chunk with its real
 * page; with anchors only inside the vision runs, a 40-page set with one run on
 * page 4 stamped every chunk {4,4} (audit X1). */
export function spliceHybridPages(
  pageTexts: string[],
  segments: { firstPage: number; lastPage: number; text: string }[],
): string {
  const byStart = new Map(segments.map(s => [s.firstPage, s]))
  const covered = new Set(segments.flatMap(s =>
    Array.from({ length: s.lastPage - s.firstPage + 1 }, (_, k) => s.firstPage + k)))
  const parts: string[] = []
  pageTexts.forEach((t, i) => {
    const page = i + 1
    const seg = byStart.get(page)
    if (seg) parts.push(visionRunText(seg.firstPage, seg.lastPage, seg.text))
    else if (!covered.has(page)) parts.push(`# Page ${page}\n${t}`)
  })
  return parts.join('\n')
}
