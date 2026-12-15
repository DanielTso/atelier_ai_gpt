// The one definition of the exact command form the main session uses to end
// or inspect a run. Dependency-free on purpose: run-guard.mjs loads it on its
// own so this escape hatch still works when the rules module is broken.

export const MARKER_CLI_RE =
  /^\s*node(?:\.exe)?\s+(["']?)[^\s"'`$;&|<>()]*run-marker\.mjs\1\s+(done|status|clear|stop)(?:\s+("[^"`$\\]*"|'[^']*'))?(?:\s+2>&1)?\s*$/i

/**
 * The verb when `command` is exactly one run-marker.mjs invocation with at
 * most one quoted argument that cannot expand (no `$`, backtick or backslash
 * inside double quotes) — nothing chained, nothing substituted. Otherwise null.
 * @param {string} command
 * @returns {string | null}
 */
export function markerCliVerb(command) {
  const m = MARKER_CLI_RE.exec(command)
  return m ? m[2].toLowerCase() : null
}
