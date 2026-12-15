---
name: gate
description: Run this repository's verification gate (typecheck, lint, cold build, full tests) and report one summary block. Use before declaring a task, a phase or a release ready, or when asked to run the gate.
---

# Verification gate

Run the gate exactly as described, then report the summary block in point 6.

1. Run everything from PowerShell at the repository root, and start with `Set-Location` to it using an uppercase drive letter. A lowercase `c:` working directory makes every test file fail.

2. Run these steps in order. After each step, record its exit code from `$LASTEXITCODE`. Write the full test output to a real file you choose, `<out-file>`: a file in this session's scratch directory if Claude Code gave the session one, otherwise under `C:\tmp\gate\` (create the directory if it is missing). Never put it inside the repository. Capture it through `cmd /c`, because Windows PowerShell 5.1's `*>` writes UTF-16 and wraps every stderr line in error-record noise. Then read back only the summary lines and failure blocks.

```powershell
Set-Location 'C:\dev\atelier_ai_gpt'
npm run typecheck          # must be 0 errors
npm run lint               # must be 0 errors; record the warning count
Remove-Item -Recurse -Force .next -ErrorAction SilentlyContinue   # cold build
npm run build
cmd /c "npx vitest run --maxWorkers=4 > ""<out-file>"" 2>&1"
```

3. Flake rule. If every failing test is in `tests/hooks/page-message-actions.test.tsx`, rerun that one file once with `--maxWorkers=2`. If it passes, the gate is `PASS (flake)` and you report both results (the failures in the full run and the passing rerun). If it fails again, or any other file failed, the gate is `FAIL`. The flake rule applies only when the run's summary shows every failing test in that one file: a test run that crashes or ends before printing its summary is `FAIL`.

4. Stop at the first failing step and report it: the failing step still gets its report line (with its exit code), and the first line of the block is `GATE: FAIL`. Never fix anything from inside the gate: no edits, no retries other than the flake rerun above.

5. Never run `npm run dev`, never read `.env.local`, and never run `prettier`.

6. The report is exactly this block. Omit lines that do not apply (for example, steps after a failure, or the flake line when there was no flake).

```text
GATE: PASS | PASS (flake) | FAIL
typecheck: exit <n>, <n> errors
lint: exit <n>, <n> errors, <n> warnings
build: exit <n> (cold)
tests: <n> files, <n> passed, <n> failed
flake: tests/hooks/page-message-actions.test.tsx — <n> failed in the full run, <n>/<n> alone
failures:
<file> > <test name>: <first line of the error>
```
