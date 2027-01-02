#!/usr/bin/env bash
# The Windows job of .github/workflows/release.yml, step by step, on a clean clone of a commit (Run 5 M7; kept by
# review R5-6-07). Runs in Git Bash on Windows; prints each step and its time, and stops at the first that fails.
#
#   bash tools/platforms/rehearse-windows-job.sh <repository> <new work folder> [commit, default HEAD]
#
# The steps and test list are those of the workflow's job: keep the two in step when either changes.
set -euo pipefail
repo="${1:?the repository to clone}"
work="${2:?a work folder that does not exist yet}"
commit="${3:-HEAD}"
[ -e "$work" ] && { echo "$work exists already" >&2; exit 2; }
git clone -q "$repo" "$work"
cd "$work"
git checkout -q "$commit"
echo "commit: $(git rev-parse --short=10 HEAD)"
step() { echo "=== $1 ($(date -u +%H:%M:%S))"; }
TESTS="${TESTS:-app.spec.ts release.spec.ts restore.spec.ts backupFolder.spec.ts offline.spec.ts groups.spec.ts reader.spec.ts serve.spec.ts history.spec.ts reliability.spec.ts driverWait.spec.ts launchRetry.spec.ts folderGroups.spec.ts folderScenario.spec.ts selectDrag.spec.ts zotero.spec.ts updates.spec.ts}"

step Install
npm ci --no-audit --no-fund
npm run electron:install -w @researchbase/desktop
step "Electron is at least seven days old"
npm run check:electron:release -w @researchbase/desktop
step "Build and package"
npm run build -w @researchbase/desktop
npm run build:electron -w @researchbase/desktop
npm run build -w @researchbase/server
npm run package -w @researchbase/desktop
npm run scan:package -w @researchbase/desktop
step "The interface names the commit it was built from"
h=$(git rev-parse --short=10 HEAD)
grep -l -a -E "$h([^+0-9a-z]|$)" apps/desktop/dist/assets/*.js
step "A screen as large as the tests' window (here read and checked only: the script changes the screen on GitHub's runner alone)"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/platforms/ci-windows-screen.ps1
step "Window tests on the packaged build"
# The job's own lines, with the list reporter added (review R5-6b-05).
# shellcheck disable=SC2086
(
  cd apps/desktop
  export RB_PACKAGED=1 RB_EXPECT_KEYRING=1
  case "$TESTS" in *[!A-Za-z0-9._\ -]*) echo "the tests are named by their files only: $TESTS"; exit 1 ;; esac
  if [ "$TESTS" = all ]; then npx playwright test -c playwright.electron.config.ts --workers=1 --reporter=list
  else npx playwright test -c playwright.electron.config.ts $TESTS --workers=1 --reporter=list; fi
)
step "Installer and ZIP"
npm run installer -w @researchbase/desktop
step "The group server"
mkdir -p apps/desktop/release/installer
cp packages/server/dist/server.mjs apps/desktop/release/installer/
cp packages/server/dist/THIRD_PARTY_NOTICES.txt apps/desktop/release/installer/server-THIRD_PARTY_NOTICES.txt
(cd apps/desktop/release/installer && sha256sum server.mjs server-THIRD_PARTY_NOTICES.txt >> SHA256SUMS.txt && sha256sum --check --strict SHA256SUMS.txt && ls -l)
step done
