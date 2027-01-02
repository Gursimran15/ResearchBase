#!/usr/bin/env bash
# Tests linux-start-check.sh's reading of a start without a real window (review R7-4b-04): a stand-in program writes
# ResearchBase's log lines and then becomes a copy of `sleep` named researchbase (so its executable ends in
# /researchbase, as the real browser process's does), with a stand-in renderer child; stand-in `xwininfo` and `xprop`
# show a toolkit's unmapped leader window and the program's mapped window. Needs bash, python3, pgrep and coreutils;
# no X server and nothing installed. Run on Linux (or in WSL):
#
#   bash tools/platforms/tests/linux-start-check.test.sh
#
# Prints each case's output and `ok:` or `FAILED:` per expectation; exits with the number of failed expectations.
# What it cannot show: a real window, Chromium's renderers and their sandbox (the stand-in renderer is never
# sandboxed, so every case that finds it must say `sandbox: no`), and the keys pressed on the question.
set -u
here="$(cd "$(dirname "$0")/.." && pwd)"
script="$here/linux-start-check.sh"
w=$(mktemp -d /tmp/rbst-XXXXXX)
failed=0
mkdir -p "$w/bin" "$w/opt" "$w/shims"
cp "$(command -v sleep)" "$w/opt/researchbase"

cat >"$w/bin/researchbase" <<P
#!/bin/bash
# MODE: ok | fatal | exits | unpacked | slow-close | old | question
l() { echo "2027-01-01T00:00:00Z main \$*" >>"\$RB_LOG"; }
[ "\$MODE" = old ] || l "startup: ResearchBase 1.0.0-rc.7 (linux-deb)"
sleep 1
case "\$MODE" in
  fatal) l "fatal (migration): Updating the data failed" ;;
  exits) exit 3 ;;
  # As the AppImage's runtime does on a system without a library (release run 53263079474): the list of what it unpacked,
  # the loader's error joined to a cut path of that list, then the rest of the list (review R7-6d-06).
  unpacked) d=/tmp/appimage_extracted_0123abcd; for i in \$(seq 1 40); do echo "\$d/resources/f\$i"; done
    printf '%s' "\$d/locales/e"; echo "/opt/x/researchbase: error while loading shared libraries: libgbm.so.1: cannot open shared object file: No such file or directory"
    for i in \$(seq 41 60); do echo "\$d/resources/f\$i"; done; exit 127 ;;
  question) ;;
  old) l "startup: shell shown 900 ms after the process started" ;;
  *) l "migration: app.db brought to this version's data format; a copy of each made before is in the backups folder beside it"
     l "startup: the core opened the data folder (data formats: app 1, library 16)"
     l "startup: shell shown 900 ms after the process started" ;;
esac
# A renderer: a child whose command line says --type=renderer, ending when its parent does.
python3 -c 'import os, time
p = os.getppid()
while os.getppid() == p: time.sleep(0.2)' --type=renderer &
# An ignored SIGTERM is kept across exec: the program that does not close when asked.
[ "\$MODE" = slow-close ] && trap '' TERM
# ARGV0 is the name a start by bare name leaves as its first argument: no slash, no path.
exec -a "\${ARGV0:-$w/opt/researchbase}" "$w/opt/researchbase" 100000
P
chmod +x "$w/bin/researchbase"

cat >"$w/shims/xwininfo" <<'P'
#!/bin/bash
if [ "$1" = -root ]; then
  [ "${QUESTION:-}" = 1 ] && { echo '     0x1400001 "ResearchBase cannot use its sandbox here": ("researchbase" "ResearchBase")  500x200+0+0  +0+0'; exit 0; }
  echo '     0x1200001 (has no name): ("researchbase" "ResearchBase")  10x10+10+10  +10+10'
  echo '     0x1200003 "ResearchBase": ("researchbase" "ResearchBase")  1280x800+0+0  +0+0'
elif [ "$2" = 0x1200001 ]; then echo '  Map State: IsUnMapped'; echo '  Width: 10'
else echo '  Map State: IsViewable'; echo '  Width: 1280'; fi
P
cat >"$w/shims/xprop" <<'P'
#!/bin/bash
case "$3" in WM_CLASS) echo 'WM_CLASS(STRING) = "researchbase", "ResearchBase"' ;; *) echo '_NET_WM_NAME(UTF8_STRING) = "ResearchBase"' ;; esac
P
chmod +x "$w/shims/"*

expect() { # name, then a grep -E pattern the output must (or with !, must not) match
  local name=$1 neg="" pat=$2
  [ "$pat" = "!" ] && { neg=1; pat=$3; }
  if grep -qE -- "$pat" <<<"$out"; then [ -z "$neg" ] && echo "   ok: $name" || { echo "   FAILED: $name"; failed=$((failed + 1)); }
  else [ -n "$neg" ] && echo "   ok: $name" || { echo "   FAILED: $name"; failed=$((failed + 1)); }; fi
}
run() { # mode, then extra variables, then the command
  local mode=$1; shift
  : >"$w/log"; echo "an older line: startup: shell shown 1 ms after the process started" >>"$w/log"
  local t0; t0=$(date +%s)
  out=$(env MODE="$mode" RB_LOG="$w/log" PATH="$w/shims:$w/bin:$PATH" "$@" 2>&1)
  took=$(( $(date +%s) - t0 ))
  left=$(pgrep -f "$w/opt/researchbase" | wc -l)
  echo "== $mode (took $took s; left running: $left)"; sed 's/^/   | /' <<<"$out" | cut -c1-170
}

run ok bash "$script" "$w/bin/researchbase"
expect "the start line is read" '^started: ResearchBase 1\.0\.0-rc\.7 \(linux-deb\)$'
expect "a migration is said" '^migration: app\.db brought'
expect "the core's opening is said" '^opened: the core opened the data folder \(data formats: app 1, library 16\)$'
expect "the mapped window, not the leader" '^window: 0x1200003 class "researchbase" "ResearchBase" title "ResearchBase"$'
# The stand-in renderer has no sandbox; its seccomp mode is whatever the machine gives every process (0 without a
# filter, 2 under one, review R7-5-05), and its PID namespace is always the browser's.
expect "the browser and its renderer found and measured" '^sandbox: no \(.*renderer [0-9]+ in the browser.s PID namespace;\)$'
expect "closed when asked, not killed" ! '^note: '
[ "$left" = 0 ] && echo "   ok: nothing left running" || { echo "   FAILED: $left left running"; failed=$((failed + 1)); }

run ok env ARGV0=researchbase bash -c "cd / && bash '$script' researchbase"
expect "started by its bare name: the browser is still found by its executable" '^sandbox: no \(.*renderer [0-9]+ in the browser.s PID namespace;'
expect "started by its bare name: the window" '^window: 0x1200003 '

run fatal bash "$script" "$w/bin/researchbase"
expect "a fatal line is said" '^fatal: \(migration\): Updating the data failed$'
expect "no window is claimed after a fatal line" ! '^window: '

run exits bash "$script" "$w/bin/researchbase"
expect "a program that ends is no start" '^no start: .*the program ended \(exit status 3\);'
expect "no window is claimed" ! '^window: '

run unpacked bash "$script" "$w/bin/researchbase"
expect "the AppImage's list is left out, and the loader's error joined to it is kept" '^  out \| /tmp/appimage_extracted_0123abcd/locales/e/opt/x/researchbase: error while loading shared libraries: libgbm\.so\.1'
expect "no path of the list is shown by itself" ! '^  out \| /tmp/appimage_extracted_0123abcd/resources/'
expect "the exit status of a missing library" '^no start: .*the program ended \(exit status 127\);'

run old bash "$script" "$w/bin/researchbase"
expect "without RB_OLD, rc.6's log is no start (no start line)" '^no start: no start line in the log;'
# The log holds an older 'shell shown' line from before this start; with RB_OLD=1 it alone would claim a start. A
# program that ends before showing its own must be no start, so only lines after the start are read (review R7-5-05).
run exits env RB_OLD=1 bash "$script" "$w/bin/researchbase"
expect "the older line before this start is not read" '^no start: .*the program ended \(exit status 3\);'
expect "no window is claimed from the older line" ! '^window: '
run old env RB_OLD=1 bash "$script" "$w/bin/researchbase"
expect "with RB_OLD=1, rc.6's shell shown suffices (review R7-4b-01)" '^window: 0x1200003 '

run question env QUESTION=1 bash "$script" "$w/bin/researchbase"
expect "the sandbox question is said" '^question: sandbox '
expect "no window is claimed while the question waits" ! '^window: '

run slow-close bash "$script" "$w/bin/researchbase"
expect "a program that does not close is killed after 20 s, with a note" '^note: the program had not closed 20 seconds after it was asked; it was killed$'
[ "$left" = 0 ] && echo "   ok: nothing left running" || { echo "   FAILED: $left left running"; failed=$((failed + 1)); }

pkill -9 -f "$w/opt/researchbase" 2>/dev/null
case "$w" in /tmp/rbst-*) rm -rf "$w" ;; esac
echo "== $failed expectation(s) failed"
exit "$failed"
