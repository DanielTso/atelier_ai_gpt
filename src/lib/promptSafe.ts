// Untrusted text placed in the model's context, between markers the app writes.
//
// promptSafeLabel: short labels (document filenames, web-page titles) interpolated
// into the [Project documents] manifest in /api/chat, the retrieval source header
// in src/lib/retrieval.ts and read_document's results. A web page's H1 becomes a
// filename verbatim, so without this a title could close the surrounding quote,
// forge a bracketed source header, open a tag, or start a new prompt line.
//
// neutralizeForgedMarkers: longer third-party text — document bodies (retrieved
// chunks, read_document windows), chat-attachment blocks and past attachment
// messages in semantic context, and, keeping citation markers, other past
// messages. The text keeps its structure; only spans shaped like the app's own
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
// ASCII, full-width, small and vertical colons.
const COLON = GAP + '(?::|\\uFF1A|\\uFE55|\\uFE13)' + GAP
const letters = (w: string) => Array.from(w).join('\\p{Cf}*')
/** A keyword, tolerating invisible characters between its letters and any
 *  whitespace between its words. Matched case-insensitively. */
const keyword = (phrase: string) => phrase.split(' ').map(letters).join('[\\s\\p{Cf}]+')
// Any opening punctuation a model could read as the app's bracket (ASCII and
// full-width brackets, CJK lenticular / tortoise-shell, mathematical white
// brackets, low quotes, and "(" itself, for which the replacement is a no-op) —
// except "{": "{ source: doc1 }" is an ordinary object literal in code and YAML.
const OPENERS = '(?!\\{)\\p{Ps}'
const CLOSERS = '\\p{Pe}'
// What follows the opening bracket of each app marker. Each is specific enough
// that ordinary prose never starts a bracket with it ("Source: World Bank" and
// "Source: docket 12" do not name a doc id; "citation needed" has no colon and
// digit).
const CITE_BODY = keyword('cite') + COLON + '\\d'
const STRUCTURE_BODIES = [
  // The retrieval source header (src/lib/retrieval.ts): "Source: doc <id> …", also
  // "document 12", "doc-12", "doc #12", "doc id=12", "doc no. 12".
  keyword('source') + COLON + keyword('doc') + `(?:\\p{Cf}*${letters('ument')})?` +
    '(?:[\\s\\p{Cf}]|#|=|:|\\uFF1A|\\.|-|no|id)*\\d',
  // The read_document manifest header in the system prompt.
  keyword('project documents') + GAP + CLOSERS,
  // The section openers of the context prefix in /api/chat.
  keyword('relevant information from project documents'),
  keyword('relevant context from previous conversations'),
  keyword('previous conversation context') + COLON,
]
const markerRe = (bodies: string[]) => new RegExp(`${OPENERS}${GAP}(?:${bodies.join('|')})`, 'giu')
// Every marker, the citation marker included (document text).
const FORGED_MARKER = markerRe([...STRUCTURE_BODIES, CITE_BODY])
// Every marker but the citation marker (past messages other than attachment
// messages, where the model's own earlier citations are real).
const FORGED_STRUCTURE = markerRe(STRUCTURE_BODIES)

/**
 * Defuse every span of untrusted text shaped like one of the app's own prompt
 * markers — the retrieval source header, the [Project documents] manifest header,
 * the context-prefix section openers and (unless `keepCitations`) the citation
 * marker — by replacing its opening bracket with "(". Case, spacing, invisible
 * characters, look-alike brackets and colons are tolerated, anywhere in a line.
 * The result stays readable as "this was in the text" and is matched by no marker
 * parser in the codebase. It also keeps the text's length, so nothing sized from
 * the text shifts. Page anchors, vision-run headers and ordinary bracketed prose
 * are left byte-for-byte. Applied at prompt assembly, never to stored text.
 *
 * `keepCitations`: for past messages other than attachment messages, whose
 * citation markers are the model's own earlier, real citations. An attached file's
 * citation markers are a third party's, so attachment text takes the full mode.
 */
export function neutralizeForgedMarkers(text: string, opts: { keepCitations?: boolean } = {}): string {
  // String.replace resets a /g regex's lastIndex itself, so the shared ones are safe.
  // No opening punctuation lies outside the BMP today; slice by code point anyway
  // so a future one could never split a surrogate pair.
  return text.replace(opts.keepCitations ? FORGED_STRUCTURE : FORGED_MARKER, m =>
    '(' + m.slice(m.codePointAt(0)! > 0xffff ? 2 : 1))
}
