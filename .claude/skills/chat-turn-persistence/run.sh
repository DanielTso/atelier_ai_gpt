#!/usr/bin/env bash
# Model-check the chat turn persistence model (ChatTurn.tla) on every config.
# Each config's first line says what it is expected to do ("Expected: PASS" or
# "Expected: FAIL"). This prints one line per config and exits 1 when any
# config does something else. Full TLC output: model/out/<config>.out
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
  configs=(clobber claim claim-delete claim-dberror reach broken-nocas broken-skipconfirm sametext chart)
fi

status=0
printf '%-19s %-9s %-9s %-10s %-6s %s\n' CONFIG EXPECTED GOT DISTINCT SECS NOTE
for c in "${configs[@]}"; do
  cfg="$c.cfg"
  [ -f "$cfg" ] || { echo "no such config: $cfg" >&2; status=1; continue; }
  expected="$(head -1 "$cfg" | sed -n 's/.*Expected: \(PASS\|FAIL\).*/\1/p')"
  start=$(date +%s)
  java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -deadlock -workers 1 \
    -metadir "${TMPDIR:-${TEMP:-/tmp}}/tlc-chat-turn-$c-$$" -config "$cfg" ChatTurn.tla > "out/$c.out" 2>&1
  secs=$(( $(date +%s) - start ))
  rm -f ChatTurn_TTrace_*.tla ChatTurn_TTrace_*.bin  # TLC 1.7.4 writes a trace spec beside the model
  if grep -q "Model checking completed. No error has been found." "out/$c.out"; then
    got=PASS; note=""
  elif grep -q "is violated" "out/$c.out"; then
    got=FAIL; note="$(grep -m1 'is violated' "out/$c.out")"
  else
    got=ERROR; note="TLC did not finish - see model/out/$c.out"
  fi
  distinct="$(grep -m1 'distinct states found' "out/$c.out" | sed 's/.* \([0-9][0-9]*\) distinct states found.*/\1/')"
  [ "$got" = "$expected" ] || { status=1; note="UNEXPECTED. $note"; }
  printf '%-19s %-9s %-9s %-10s %-6s %s\n' "$c" "$expected" "$got" "${distinct:-?}" "$secs" "$note"
done
exit $status
