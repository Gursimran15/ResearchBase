#!/usr/bin/env bash
# Prepares GitHub's Ubuntu runner for the window tests of the packaged builds (release.yml, platforms.yml; review
# R5-6-02). Only the throwaway runner is changed; nothing here is part of what ResearchBase ships.
#
#   bash tools/platforms/ci-linux-setup.sh <folder the packaged builds are made under>
#
# - A keyring, D-Bus and a virtual screen, as a Linux desktop has them (ADR 0018 §4).
# - Ubuntu 24.04 and later restrict unprivileged user namespaces through AppArmor, which Chromium's sandbox uses; an
#   application may use them only with a profile that allows it. The .deb installs such a profile for
#   /opt/ResearchBase/researchbase. The tests start the builds from the runner's temporary folder instead, so the same
#   profile is loaded here for that folder. The restriction itself stays on. The tests start the builds with Chromium's
#   sandbox (`chromiumSandbox: true` in tests/electron/launch.ts; Playwright would add --no-sandbox otherwise), and
#   app.spec.ts fails on Linux if the renderer is not sandboxed (review R5-6j-01).
set -euo pipefail
under="${1:?give the folder the packaged builds are made under}"
case "$under" in /*) ;; *) echo "not an absolute folder: $under" >&2; exit 1 ;; esac
case "$under" in *[!A-Za-z0-9/_.-]*) echo "the folder holds characters a profile cannot name: $under" >&2; exit 1 ;; esac

sudo apt-get update -q
sudo apt-get install -y -q xvfb gnome-keyring dbus-x11 libsecret-tools  # secret-tool: ci-linux-keyring.sh's check

restrict=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo absent)
echo "kernel.apparmor_restrict_unprivileged_userns: $restrict"
if [ "$restrict" = 1 ]; then
  profile=/etc/apparmor.d/researchbase-ci
  printf '%s\n' \
    'abi <abi/4.0>,' \
    'include <tunables/global>' \
    "profile researchbase-ci $under/**/researchbase flags=(unconfined) {" \
    '  userns,' \
    '}' | sudo tee "$profile" >/dev/null
  sudo apparmor_parser -r "$profile"
  echo "loaded the profile researchbase-ci for $under/**/researchbase"
fi
