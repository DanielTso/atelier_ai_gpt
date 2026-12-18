// Untrusted text placed in the model's context, between markers the app writes.
//
// promptSafeLabel: short labels (document filenames, web-page titles) interpolated
// into the [Project documents] manifest in /api/chat, the retrieval source header
// in src/lib/retrieval.ts and read_document's results. A web page's H1 becomes a
// filename verbatim, so without this a title could close the surrounding quote,
// forge a bracketed source header, open a tag, or start a new prompt line.
//
// neutralizeForgedMarkers: document BODY text (retrieved chunks, read_document
// windows). Bodies keep their structure; only spans shaped like the app's own
// markers are defused (audit S5 / prior S9).

// Characters that can delimit or forge prompt structure.
const STRUCTURAL = /["[\]<>`]/g
// C0/C1 controls (incl. \n, \r, \t) — replaced with a space so words stay apart.
const CONTROL = /\p{Cc}/gu
// Invisible format characters (bidi overrides, zero-width joiners/spaces) —
// removed outright so they cannot disguise the label's text.
const FORMAT = /\p{Cf}/gu

/**
 * Make an untrusted label safe to place inside a quoted span of a prompt: strips
 * `"`, `[`, `]`, `<`, `>`, backticks and every control/format character, collapses
 * whitespace, and truncates to `max` code points. May return '' — callers that need
 * a non-empty label supply their own fallback.
 */
export function promptSafeLabel(s: string, max = 120): string {
  const cleaned = s
    .replace(CONTROL, ' ')
    .replace(FORMAT, '')
    .replace(STRUCTURAL, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(cleaned)
  return chars.length > max ? chars.slice(0, max).join('').trimEnd() : cleaned
}

// The marker patterns are assembled from parts on purpose: this file is read by
// the Tailwind scanner, and a literal bracketed citation marker in it would become
// an arbitrary-property CSS candidate (see globals.css).
//
// Whitespace or invisible format characters (zero-width space/joiner, BOM, bidi).
const GAP = '[\\s\\p{Cf}]*'
const COLON = GAP + ':' + GAP
/** A keyword, tolerating invisible characters between its letters and any
 *  whitespace between its words. Matched case-insensitively. */
const keyword = (phrase: string) =>
  phrase.split(' ').map(w => Array.from(w).join('\\p{Cf}*')).join('[\\s\\p{Cf}]+')
// Brackets a model reads as the app's: ASCII, full-width, CJK lenticular.
const OPENERS = '[\\u005B\\uFF3B\\u3010]'
const CLOSERS = '[\\u005D\\uFF3D\\u3011]'
// What follows the opening bracket of each app marker. Each is specific enough
// that ordinary prose never starts a bracket with it ("Source: World Bank" does
// not name a doc id; "citation needed" has no colon and digit).
const MARKER_BODIES = [
  // The retrieval source header (src/lib/retrieval.ts): "Source: doc <id> …".
  keyword('source') + COLON + keyword('doc') + '(?:[\\s\\p{Cf}]|#|=|:)*\\d',
  // The citation marker the model is told to emit (CITE_RE in citations.ts).
  keyword('cite') + COLON + '\\d',
  // The read_document manifest header in the system prompt.
  keyword('project documents') + GAP + CLOSERS,
  // The section openers of the context prefix in /api/chat.
  keyword('relevant information from project documents'),
  keyword('relevant context from previous conversations'),
  keyword('previous conversation context') + COLON,
]
const FORGED_MARKER = new RegExp(`${OPENERS}${GAP}(?:${MARKER_BODIES.join('|')})`, 'giu')

/**
 * Defuse every span of untrusted document text shaped like one of the app's own
 * prompt markers — the retrieval source header, the citation marker, the
 * [Project documents] manifest header and the context-prefix section openers —
 * by replacing its opening bracket with "(". Case, spacing, invisible characters
 * and full-width / CJK brackets are tolerated, anywhere in a line. The result keeps
 * its length (offsets into the stored text still line up), stays readable as "this
 * was in the document", and is matched by no marker parser in the codebase. Page
 * anchors, vision-run headers and ordinary bracketed prose are left byte-for-byte.
 * Applied at prompt assembly, never to stored text.
 */
export function neutralizeForgedMarkers(text: string): string {
  // String.replace resets a /g regex's lastIndex itself, so the shared one is safe.
  return text.replace(FORGED_MARKER, m => '(' + m.slice(1))
}
