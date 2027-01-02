#!/bin/bash
# ResearchBase's removal script for the .deb (ADR 0065 §3), in place of electron-builder's. dpkg runs it with what is
# happening as its first argument. An upgrade keeps the command and the profile, which the new version's post-install
# script sets again; a removal takes them away. The library is never touched: it is not in the package.
# electron-builder fills in the two names in braces below; no other braced name may appear in this file.
set -u
app='/opt/${sanitizedProductName}'
exe='${executable}'

case "${1:-remove}" in
  upgrade|failed-upgrade|abort-upgrade) exit 0 ;;
esac

if [ -L "/usr/bin/$exe" ] && [ "$(readlink "/usr/bin/$exe")" = "$app/$exe" ]; then rm -f "/usr/bin/$exe"; fi
if [ -f "/etc/apparmor.d/$exe" ]; then
  if apparmor_status --enabled >/dev/null 2>&1 && ! { [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
    apparmor_parser --remove "/etc/apparmor.d/$exe" >/dev/null 2>&1 || true
  fi
  rm -f "/etc/apparmor.d/$exe"
fi
if hash update-desktop-database 2>/dev/null; then update-desktop-database -q /usr/share/applications || true; fi
if hash gtk-update-icon-cache 2>/dev/null; then gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true; fi
exit 0
