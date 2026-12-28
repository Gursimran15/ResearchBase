#!/usr/bin/env bash
# Starts GNOME Keyring for the window tests on GitHub's Linux runner, in the D-Bus session its caller made, checks that
# it keeps a secret without asking anybody, and then runs the command it was given with RB_EXPECT_KEYRING=1, so that a
# test that needs a keyring fails instead of skipping when there is none (B-96, review R5-7a-i-01).
#
#   dbus-run-session -- bash tools/platforms/ci-linux-keyring.sh <command> [arguments...]
#
# The login keyring is made at the first unlock, with the password read from standard input. The workflow gave it an
# empty one, which made no keyring: every use then asked the keyring's prompter, which has no screen here, and failed
# (145 times in the fourth release run), and the two group tests that need a keyring skipped. The password here is made
# at random for this throwaway runner and kept nowhere. Only the runner is changed; nothing here ships.
set -euo pipefail
[ $# -gt 0 ] || { echo "give the command to run" >&2; exit 2; }
[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ] || { echo "no D-Bus session: start this under dbus-run-session" >&2; exit 2; }
# Only on GitHub's throwaway runner: on a person's own computer it would make a login keyring whose password nobody
# knows (review R5-7a-j-04).
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "this is for GitHub's runner only (GITHUB_ACTIONS=true); nothing was changed" >&2; exit 2; }

pass=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
printf '%s' "$pass" | timeout 60 gnome-keyring-daemon --unlock --components=secrets >/dev/null
unset pass

# A secret stored and read back through the Secret Service, as Electron's safeStorage uses it. A keyring that wanted to
# ask somebody fails here at once (its prompter has no screen), before any test runs.
# Each with a limit of its own, so that a keyring waiting on a question ends the job at once (review R5-7a-j-04).
printf 'rb-ci' | timeout 60 secret-tool store --label='ResearchBase CI check' rb-ci check
if [ "$(timeout 60 secret-tool lookup rb-ci check)" != rb-ci ]; then
  echo "the keyring did not give back the secret it was given" >&2
  exit 1
fi
timeout 60 secret-tool clear rb-ci check
echo "keyring: GNOME Keyring keeps a secret without asking; RB_EXPECT_KEYRING=1"

export RB_EXPECT_KEYRING=1
exec "$@"
