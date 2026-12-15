// SessionStart hook: tell a restarted session that a phase run is unfinished.
// Plain stdout becomes session context. This hook must never exit non-zero:
// if the marker module cannot load or anything throws, it prints nothing.
try {
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd()
  const { readMarker } = await import('./lib/marker.mjs')
  const r = readMarker(projectDir)
  if (r.state === 'ok' && r.marker.status === 'running') {
    const { plan, phase, ledger } = r.marker
    process.stdout.write(
      `A phase run is unfinished: plan ${plan}, phase ${phase}, ledger ${ledger}. Read the ledger first, then resume it with: /loop /run-phase ${plan} ${phase}\n`,
    )
  } else if (r.state === 'corrupt') {
    process.stdout.write(
      'The phase-run marker (.superpowers/sdd/run-phase.json) is unreadable, so the run guard is blocking tool calls. Tell the owner; they clear it with: node .claude/hooks/run-marker.mjs clear\n',
    )
  }
} catch {}
process.exitCode = 0
