#!/usr/bin/env bash
# Starts ResearchBase as the calling (ordinary) user under an X display and says what was measured (ADR 0065 §6.2,
# review R7-4-02). Called by linux-container-check.sh and linux-upgrade-check.sh inside xvfb-run:
#
#   RB_LOG=<the account's researchbase.log> bash linux-start-check.sh <command and its arguments>
#
# A start counts only by the program's own log, read from where it stood before this start: the start line, then the
# core's opening of the data folder, then the shell shown, and no `fatal` line. Only then is the window taken (one of
# the program's, mapped and of a real size) and the sandbox measured; then the program is asked to close, and killed
# only if it has not closed after 20 seconds. Prints, each when seen:
#
#   started: <the start line>          the program logged its start (with its version and how it was installed)
#   migration: <line>                  the core said it migrated or left out a database
#   opened: <line>                     the core opened the data folder (with the data formats this version writes)
#   fatal: <line>                      the program refused to open the data folder
#   question: sandbox                  the program asks whether to start without Chromium's sandbox (ADR 0065 §6.3)
#   pressed: …                         with RB_PRESS=start-without, the keys sent to the question for its second button
#   chose: …                           what the program's log says the person chose there
#   window: <id> class "<instance>" "<class>" title "<title>"
#   sandbox: yes|no (…)
#   no start: <why>                    what was missing, and the log's and the program's last lines
#
# An older version (1.0.0-rc.6) logs neither its start line nor the core's opening (both came in 1.0.0-rc.7): with
# RB_OLD=1 the shell shown and no `fatal` line suffice (review R7-4b-01).
set -uo pipefail
export NO_AT_BRIDGE=1
log="${RB_LOG:?give RB_LOG, the researchbase.log of the account}"
old="${RB_OLD:-0}"
press="${RB_PRESS:-}"
pressed=""
out=$(mktemp)
before=0
[ -f "$log" ] && before=$(wc -l <"$log")
"$@" >"$out" 2>&1 &
started=$!
new_lines() { if [ -f "$log" ]; then tail -n +"$((before + 1))" "$log"; fi; }
seen() { grep -m1 -F -- "$1" <<<"$lines" || true; }

lines=""; question=""; fatal=""; opened=""; shell=""
for _ in $(seq 1 120); do
  lines=$(new_lines)
  fatal=$(seen 'fatal (')
  [ -n "$fatal" ] && break
  question=$(xwininfo -root -tree 2>/dev/null | grep -m1 -F -e '"ResearchBase cannot use its sandbox here"' -e '"ResearchBase was started without its sandbox"' || true)
  if [ -n "$question" ] && [ "$press" = start-without ] && [ -z "$pressed" ]; then
    # The recommended button has the focus (it is the default); the next one is Start without the sandbox. What was
    # chosen is read from the program's log below, so a wrong key shows as such, never as a start.
    sleep 1
    xdotool windowfocus --sync "$(awk '{print $1}' <<<"$question")" 2>/dev/null
    sleep 0.5
    xdotool key Tab && sleep 0.3 && xdotool key Return
    pressed=1
    echo "pressed: Tab, then Return, on the question (its second button, Start without the sandbox)"
    question=""
    sleep 1
    continue
  fi
  [ -n "$question" ] && break
  opened=$(seen 'startup: the core opened the data folder')
  shell=$(seen 'startup: shell shown')
  if [ -n "$shell" ] && { [ -n "$opened" ] || [ "$old" = 1 ]; }; then
    # The core may report a failure just after the shell shows; give it a moment to be said.
    sleep 3
    lines=$(new_lines)
    fatal=$(seen 'fatal (')
    break
  fi
  kill -0 "$started" 2>/dev/null || break
  sleep 1
done

start=$(seen 'startup: ResearchBase ')
[ -n "$start" ] && echo "started: ${start#*startup: }"
grep -F -- 'migration: ' <<<"$lines" | sed 's/^.*migration: /migration: /' || true
[ -n "$opened" ] && echo "opened: ${opened#*startup: }"
[ -n "$(seen 'startup: the person chose to start without the sandbox')" ] && echo "chose: start without the sandbox"
[ -n "$(seen 'startup: not started without the sandbox')" ] && echo "chose: not to start without the sandbox"
[ -n "$(seen 'startup: restarting with the sandbox')" ] && echo "chose: restart with the sandbox"

# One of the program's own windows, mapped and larger than a toolkit's leader window.
window_of() {
  local id info
  for id in $(xwininfo -root -tree 2>/dev/null | grep -iE '\("researchbase" "' | awk '{print $1}'); do
    info=$(xwininfo -id "$id" 2>/dev/null) || continue
    grep -q 'Map State: IsViewable' <<<"$info" || continue
    [ "$(awk '/Width:/{print $2}' <<<"$info")" -ge 200 ] 2>/dev/null || continue
    echo "$id"
    return
  done
}

if [ -n "$fatal" ]; then
  echo "fatal: ${fatal#*fatal }"
elif [ -n "$question" ]; then
  echo "question: sandbox (the program asks whether to start without Chromium's sandbox, and waits)"
elif [ -n "$shell" ] && { { [ -n "$start" ] && [ -n "$opened" ]; } || [ "$old" = 1 ]; }; then
  id=$(window_of)
  if [ -n "$id" ]; then
    class=$(xprop -id "$id" WM_CLASS 2>/dev/null | sed -e 's/^WM_CLASS(STRING) = //' -e 's/, / /')
    title=$(xprop -id "$id" _NET_WM_NAME 2>/dev/null | sed -e 's/^[^=]*= //')
    echo "window: $id class $class title $title"
  else
    echo "no start: the log says the shell was shown, but no mapped window of the program was found"
  fi
else
  why=""
  [ -z "$start" ] && [ "$old" != 1 ] && why="no start line in the log;"
  [ -n "$start" ] && [ -z "$opened" ] && [ "$old" != 1 ] && why="$why the core did not say it opened the data folder;"
  [ -z "$shell" ] && why="$why the shell was not shown;"
  # How it ended, when it did: its exit status, or the signal that ended it (128 + its number).
  if ! kill -0 "$started" 2>/dev/null; then wait "$started" 2>/dev/null; why="$why the program ended (exit status $?);"; fi
  echo "no start: ${why# } the log's last lines, then the program's:"
  tail -15 <<<"$lines" | sed 's/^/  log | /'
  # Without the AppImage's list of what it unpacked (one path per line), which hides the program's own last words.
  grep -vE '^/tmp/appimage_extracted_[0-9a-f]+(/[^:]*)?$' "$out" | tail -15 | sed 's/^/  out | /'
fi

# The program's processes are the one started here and all it started, never this script or its callers, whose command
# lines can name the program too. Its browser process is the one whose executable ends in /researchbase (the .deb's
# /opt/ResearchBase/researchbase, or the AppImage's inside its mount) and that is no Chromium child (--type=): its
# executable, not its first argument, which is whatever name it was started by (review R7-4b-04).
tree_of() { local p; for p in "$@"; do echo "$p"; tree_of $(pgrep -P "$p" 2>/dev/null); done; }
procs=$(tree_of "$started")
browser=""
for p in $procs; do
  case "$(readlink "/proc/$p/exe" 2>/dev/null)" in */researchbase) grep -qa -- '--type=' "/proc/$p/cmdline" 2>/dev/null || { browser=$p; break; } ;; esac
done
renderers=""
for p in $procs; do grep -qa -- '--type=renderer' "/proc/$p/cmdline" 2>/dev/null && renderers="$renderers $p"; done

# Chromium's renderers: each sandboxed one has seccomp mode 2 and lies in a PID namespace below the browser's. Both
# are read from /proc/<pid>/status, which can be read also for a renderer that its sandbox made not dumpable, where
# the ns/pid link cannot: NSpid lists the process's number in each PID namespace from this one down, so a renderer in
# a namespace of its own has more of them than the browser. An unreadable status counts as not shown.
levels() { awk '/^NSpid:/{print NF - 1}' "/proc/$1/status" 2>/dev/null; }
verdict=no reason="no renderer found"
[ -z "$browser" ] && reason="the browser process was not found"
if [ -n "$browser" ] && [ -n "$renderers" ]; then
  verdict=yes reason=""
  own=$(levels "$browser")
  for r in $renderers; do
    seccomp=$(awk '/^Seccomp:/{print $2}' "/proc/$r/status" 2>/dev/null)
    [ "$seccomp" = 2 ] || { verdict=no; reason="$reason renderer $r seccomp ${seccomp:-unreadable};"; }
    theirs=$(levels "$r")
    if [ -z "$theirs" ] || [ -z "$own" ]; then verdict=no; reason="$reason renderer $r: its PID namespace could not be read;"
    elif [ "$theirs" -le "$own" ]; then verdict=no; reason="$reason renderer $r in the browser's PID namespace;"; fi
  done
fi
for p in $procs; do grep -qa -- '--no-sandbox' "/proc/$p/cmdline" 2>/dev/null && { verdict=no; reason="$reason started with --no-sandbox;"; break; }; done
echo "sandbox: $verdict (${reason:-renderers: $(wc -w <<<"$renderers")})"

# Asked to close as a person closes it (the core closes its databases), and killed only if it does not.
alive() { local p; for p in $procs; do kill -0 "$p" 2>/dev/null && return 0; done; return 1; }
if [ -n "$browser" ]; then kill -TERM "$browser" 2>/dev/null; else kill -TERM "$started" 2>/dev/null; fi
for _ in $(seq 1 20); do
  alive || break
  sleep 1
done
if alive; then
  echo "note: the program had not closed 20 seconds after it was asked; it was killed"
  for p in $procs; do kill -9 "$p" 2>/dev/null; done
fi
exit 0
