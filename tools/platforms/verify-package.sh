#!/usr/bin/env bash
# Builds, packages and checks ResearchBase on Linux or macOS from a clean copy of the repository (ADR 0056).
#
#   tools/platforms/verify-package.sh [--worktree] [--keep] [--allow-archive] [--specs "a.spec.ts b.spec.ts" | --all-tests | --no-tests]
#
# Clones the committed content (HEAD), or with --worktree copies the files Git tracks or would track, into a new folder under
# the system's temporary folder, then runs: npm ci, the application's builds, `npm run package` (release and test
# variants), the scan of the release package for what must not ship (TC-SEC-01, tools/scan_package.py, run from this
# repository so that it has this computer's private-material lists where they exist), `npm run installer` (Linux: AppImage and .deb; macOS: .dmg and .zip; each unpacked and compared file by
# file with the packaged folder), and the window tests against the packaged test build (RB_PACKAGED=1).
#
# Nothing is installed: no root, no system package, no change outside that temporary folder. Needs Node.js 22.13 or
# later on PATH (or NODE_DIR; an absolute path), python3, git and tar; on Linux dpkg-deb and a display (a desktop session, WSLg, or
# xvfb-run -a -s "-screen 0 1920x1200x24" around this script, as the workflows do: Xvfb's own 1280 x 1024 screen makes the
# window 1280 wide, smaller than the window tests expect); on macOS hdiutil and ditto, which come with the system.
#
# Exit status: 0 when every step passed, otherwise the status of the first step that failed. A log of each step is kept
# in the work folder's logs/ (its path is printed); the folder is deleted at the end unless --keep or a step failed.
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
os="$(uname -s)"
source_mode=head keep=0 tests=1 allow_archive=0
# The packaged build's own checks, then what a group most relies on: backup and restore, working offline, joining a
# group, sharing PDFs between computers, and reading.
specs="app.spec.ts release.spec.ts restore.spec.ts backupFolder.spec.ts offline.spec.ts groups.spec.ts reader.spec.ts serve.spec.ts history.spec.ts reliability.spec.ts driverWait.spec.ts launchRetry.spec.ts folderGroups.spec.ts folderScenario.spec.ts selectDrag.spec.ts zotero.spec.ts updates.spec.ts"
while [ $# -gt 0 ]; do
  case "$1" in
    --worktree) source_mode=worktree ;;
    --keep) keep=1 ;;
    --allow-archive) allow_archive=1 ;;
    --specs) specs="$2"; shift ;;
    --all-tests) specs="" ;;
    --no-tests) tests=0 ;;
    *) echo "unknown option: $1" >&2; exit 64 ;;
  esac
  shift
done
# Test files are named, nothing else: letters, digits, dots, dashes and spaces (review R5-6-14).
case "$specs" in *[!A-Za-z0-9._\ -]*) echo "--specs takes the names of test files only: $specs" >&2; exit 2 ;; esac

if [ -n "${NODE_DIR:-}" ]; then
  case "$NODE_DIR" in /*) ;; *) echo "NODE_DIR must be an absolute path (the script changes folder)" >&2; exit 64 ;; esac
  export PATH="$NODE_DIR/bin:$PATH"
fi
command -v node >/dev/null || { echo "node is not on PATH (set NODE_DIR)" >&2; exit 69; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' \
  || { echo "Node.js 22.13 or later is needed; this is $(node --version)" >&2; exit 69; }
case "$os" in
  Linux) need="python3 git tar dpkg-deb" ;;
  Darwin) need="python3 git tar hdiutil ditto" ;;
  *) echo "this script is for Linux and macOS; on Windows follow docs/INSTALL.md" >&2; exit 69 ;;
esac
for t in $need; do command -v "$t" >/dev/null || { echo "$t is missing" >&2; exit 69; }; done
if [ "$os" = Linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && [ "$tests" = 1 ]; then
  echo "no display: run inside a desktop session or under xvfb-run -a -s \"-screen 0 1920x1200x24\"" >&2; exit 69
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/rb-package-XXXXXX")"
mkdir -p "$work/src" "$work/logs"
echo "system: $os $(uname -m), node $(node --version)"
echo "work folder: $work"
git_() { git -c safe.directory="$repo" -C "$repo" "$@"; }
if [ "$source_mode" = head ]; then
  # A clone, not `git archive`: the build names its commit in About and in reports, which needs a .git
  # (apps/desktop/vite.config.ts; review R4-5-02: the Linux packages of 1.0.0-rc.3 said "built from unknown").
  head_sha="$(git_ rev-parse HEAD)"
  if git -c safe.directory="$repo" clone -q --no-hardlinks --no-checkout "$repo" "$work/src" 2>"$work/logs/00-clone.log" \
    && git -C "$work/src" checkout -q --detach "$head_sha" 2>>"$work/logs/00-clone.log"; then
    echo "source: commit $(git -C "$work/src" rev-parse --short HEAD), cloned"
  elif [ "$allow_archive" = 1 ]; then
    echo "warning: could not clone (see $work/logs/00-clone.log); copied with git archive, as --allow-archive allows, so the build says \"built from unknown\"" >&2
    rm -rf "$work/src" && mkdir -p "$work/src"
    git_ archive HEAD | tar -x -C "$work/src"
    echo "source: commit $(git_ rev-parse --short HEAD), archived"
  else
    # Review R4-5b-01: a package that cannot name its commit is not made silently.
    echo "could not clone the commit (see $work/logs/00-clone.log): stopped. --allow-archive copies it with git archive instead, and the build then says \"built from unknown\"" >&2
    cat "$work/logs/00-clone.log" >&2
    rm -rf "$work"
    exit 70
  fi
else
  # A tracked file deleted in the working tree is left out, as a commit of the working tree would leave it out.
  git_ ls-files -z --cached --others --exclude-standard \
    | (cd "$repo" && while IFS= read -r -d '' f; do if [ -e "$f" ] || [ -L "$f" ]; then printf '%s\0' "$f"; fi; done | tar --null -T - -c) \
    | tar -x -C "$work/src"
  echo "source: working tree at $(git_ rev-parse --short HEAD) with its changes"
fi

failed=0 n=0
step() {
  local name="$1"; shift
  n=$((n + 1))
  local log; log="$work/logs/$(printf '%02d' "$n")-$name.log"
  local t0=$SECONDS status=0
  (cd "$work/src" && "$@") >"$log" 2>&1 || status=$?
  if [ "$status" = 0 ]; then
    echo "passed: $name ($((SECONDS - t0)) s)"
  else
    echo "FAILED: $name (exit $status, $((SECONDS - t0)) s); last lines of $log:"
    tail -n 25 "$log" | sed 's/^/    /'
    failed=$status
  fi
  return "$status"
}
export CI=1 npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
run() {
  step npm-ci npm ci || return
  step electron-install npm run electron:install -w @researchbase/desktop || return
  step build-desktop npm run build -w @researchbase/desktop || return
  if [ -d "$work/src/.git" ]; then
    # The interface names the commit it was built from (R4-5-02): fail rather than ship "built from unknown" or "+changes".
    step commit-named bash -c 'h=$(git rev-parse --short=10 HEAD); grep -l -a -E "$h([^+0-9a-z]|$)" apps/desktop/dist/assets/*.js' || return
  fi
  step build-electron npm run build:electron -w @researchbase/desktop || return
  step build-server npm run build -w @researchbase/server || return
  step package npm run package -w @researchbase/desktop || return
  step scan-package python3 "$repo/tools/scan_package.py" "$work/src/apps/desktop/release/release/$(ls "$work/src/apps/desktop/release/release" | head -n 1)" || return
  step installer npm run installer -w @researchbase/desktop || return
  grep -h ': .*MB\|Depends' "$work/logs/"*-installer.log | sed 's/^/    /' || true
  if [ "$tests" = 1 ]; then
    # The names are passed as arguments, never as part of the command's text (review R5-6-14).
    # shellcheck disable=SC2086
    step window-tests bash -c 'cd apps/desktop && RB_PACKAGED=1 npx playwright test -c playwright.electron.config.ts "$@"' _ $specs || return
  fi
}
run || true
if ls "$work/logs/"*-window-tests.log >/dev/null 2>&1; then
  grep -E '^\s+[0-9]+ (passed|failed|skipped|flaky|did not run)' "$work/logs/"*-window-tests.log | sed 's/^/    /' || true
fi

if [ -f "$work/src/apps/desktop/release/installer/SHA256SUMS.txt" ]; then
  mkdir -p "$work/installer" && cp "$work/src/apps/desktop/release/installer/"* "$work/installer/"
  echo "results in $work/installer:"; sed 's/^/    /' "$work/installer/SHA256SUMS.txt"
fi
if [ "$failed" = 0 ] && [ "$keep" = 0 ]; then
  rm -rf "$work"; echo "every step passed; work folder removed"
else
  echo "work folder kept: $work"
fi
exit "$failed"
