#!/usr/bin/env bash
# Model-check the chat turn persistence model (ChatTurn.tla) on every config.
# Each config's first line says what it is expected to do: "Expected: PASS", or
# "Expected: FAIL <Invariant>" naming the invariant that must be the one violated
# (so a TypeOK violation, a model bug, never satisfies an expected FAIL). This
# prints one line per config and exits 1 when any config does something else.
# Full TLC output: model/out/<config>.out. TLC's state files go to
# model/states/<config> and are removed after each config.
#
#   bash .claude/skills/chat-turn-persistence/run.sh            # all configs
#   bash .claude/skills/chat-turn-persistence/run.sh claim      # one config
#
# TLC is pinned to tla2tools v1.7.4 (the /statechart reader fails on v1.8.0).
# The jar is not committed: when tools/tla2tools.jar is missing it is downloaded
# from the official tlaplus/tlaplus release and its SHA-256 is checked.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
jar="$here/tools/tla2tools.jar"
jar_url="https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar"
want_sha="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"

if [ ! -f "$jar" ]; then
  echo "tools/tla2tools.jar is missing; downloading v1.7.4 from $jar_url" >&2
  mkdir -p "$here/tools"
  if ! curl -fsSL --retry 2 -o "$jar.part" "$jar_url"; then
    rm -f "$jar.part"
    echo "download failed: $jar_url" >&2
    exit 2
  fi
  part_sha="$(sha256sum "$jar.part" | cut -d' ' -f1)"
  if [ "$part_sha" != "$want_sha" ]; then
    rm -f "$jar.part"
    echo "REFUSED: the downloaded tla2tools.jar has sha256 $part_sha, expected $want_sha (v1.7.4); nothing kept" >&2
    exit 2
  fi
  mv "$jar.part" "$jar"
fi
got_sha="$(sha256sum "$jar" | cut -d' ' -f1)"
if [ "$got_sha" != "$want_sha" ]; then
  echo "tools/tla2tools.jar sha256 is $got_sha, expected $want_sha (v1.7.4)" >&2
  exit 2
fi

cd "$here/model"
mkdir -p out

configs=("$@")
if [ ${#configs[@]} -eq 0 ]; then
  configs=(clobber claim claim-delete claim-dberror uncertain reach broken-nocas broken-skipconfirm broken-forget broken-claimunconfirmed sametext duprow nodup-noacks chart)
fi

status=0
printf '%-24s %-9s %-9s %-10s %-6s %s\n' CONFIG EXPECTED GOT DISTINCT SECS NOTE
for c in "${configs[@]}"; do
  cfg="$c.cfg"
  [ -f "$cfg" ] || { echo "no such config: $cfg" >&2; status=1; continue; }
  first="$(head -1 "$cfg" | tr -d '\r')"
  expected=""; want_inv=""
  if [[ $first =~ Expected:\ (PASS|FAIL)(\ ([A-Za-z_]+))? ]]; then
    expected="${BASH_REMATCH[1]}"; want_inv="${BASH_REMATCH[3]}"
  fi
  if [ -z "$expected" ] || { [ "$expected" = FAIL ] && [ -z "$want_inv" ]; }; then
    echo "$cfg: first line must be 'Expected: PASS' or 'Expected: FAIL <Invariant>'" >&2; status=1; continue
  fi
  states="$here/model/states/$c"
  rm -rf "$states"
  start=$(date +%s)
  java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -deadlock -workers 1 \
    -metadir "$states" -config "$cfg" ChatTurn.tla > "out/$c.out" 2>&1
  secs=$(( $(date +%s) - start ))
  rm -rf "$states"
  rmdir "$here/model/states" 2>/dev/null
  rm -f ChatTurn_TTrace_*.tla ChatTurn_TTrace_*.bin  # TLC 1.7.4 writes a trace spec beside the model
  violated="$(grep -m1 -o 'Invariant [A-Za-z_]* is violated' "out/$c.out" | cut -d' ' -f2)"
  if grep -q "Model checking completed. No error has been found." "out/$c.out"; then
    got=PASS; note=""
  elif [ -n "$violated" ]; then
    got=FAIL; note="$violated violated"
  else
    got=ERROR; note="TLC did not finish - see model/out/$c.out"
  fi
  distinct="$(grep 'distinct states found' "out/$c.out" | tail -1 | sed 's/.* \([0-9,][0-9,]*\) distinct states found.*/\1/' | tr -d ,)"
  if [ "$got" != "$expected" ]; then
    status=1; note="UNEXPECTED. $note"
  elif [ "$got" = FAIL ] && [ "$violated" != "$want_inv" ]; then
    status=1; note="UNEXPECTED: expected $want_inv violated, got $violated"
  fi
  printf '%-24s %-9s %-9s %-10s %-6s %s\n' "$c" "$expected" "$got" "${distinct:-?}" "$secs" "$note"
done
exit $status
