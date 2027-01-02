#!/bin/bash
# ResearchBase's post-install script for the .deb (ADR 0065 §3 and §6), in place of electron-builder's. Nothing optional
# may fail it: a package that dpkg leaves half-configured is one whose menu entry or command can be missing (H1).
# electron-builder fills in the two names in braces below; no other braced name may appear in this file.
set -u
app='/opt/${sanitizedProductName}'
exe='${executable}'

# The program's folder is everyone's to read and run. rc.6's package installed it 0700, which only root could use, and
# dpkg may keep a folder's mode when an upgrade installs over it (release run 53263079474).
chmod 0755 "$app" || echo "ResearchBase: $app could not be opened to all users" >&2

# The terminal command: a plain link. rc.6 and earlier registered it with update-alternatives, whose removal script
# takes the entry away during this upgrade; what is left of it is removed here (§6.4).
if type update-alternatives >/dev/null 2>&1 && update-alternatives --query "$exe" >/dev/null 2>&1; then
  update-alternatives --remove-all "$exe" >/dev/null 2>&1 || true
fi
ln -sfn "$app/$exe" "/usr/bin/$exe" || echo "ResearchBase: /usr/bin/$exe could not be linked" >&2

# Chromium's sandbox (H4). Where an ordinary user may make user namespaces, Chromium uses them; where not (a kernel or
# policy that forbids them), it needs its set-uid helper. electron-builder sets the bit only when `unshare --user` fails,
# but this script runs as root, for whom that test passes where an ordinary user's would not. So the helper is always
# made ready, as Chrome's own package does.
if chown root:root "$app/chrome-sandbox" && chmod 4755 "$app/chrome-sandbox"; then :; else
  echo "ResearchBase: chrome-sandbox could not be made set-uid; where user namespaces are off it will not start" >&2
fi

# Ubuntu 24.04 and later let a program make user namespaces only under a profile that allows it. The profile names
# AppArmor 4's abi, which earlier AppArmor cannot parse: it is installed only where a dry run accepts it (H1).
profile="$app/resources/apparmor-profile"
if [ -f "$profile" ] && apparmor_status --enabled >/dev/null 2>&1; then
  if apparmor_parser --skip-kernel-load --debug "$profile" >/dev/null 2>&1; then
    cp -f "$profile" "/etc/apparmor.d/$exe"
    if ! { [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; }; then
      apparmor_parser --replace --write-cache --skip-read-cache "/etc/apparmor.d/$exe" || echo "ResearchBase: the AppArmor profile was not loaded" >&2
    fi
  else
    echo "ResearchBase: this AppArmor does not take the profile; none is needed where user namespaces are not restricted"
  fi
fi

# The update helper may be run through pkexec only as root's own file (ADR 0064 §9.8).
if [ -f "$app/resources/update-helper" ]; then
  chown root:root "$app/resources/update-helper" && chmod 0755 "$app/resources/update-helper" || true
fi
policy=/usr/share/polkit-1/actions/org.researchbase.update.policy
[ -f "$policy" ] && { chown root:root "$policy" && chmod 0644 "$policy" || true; }

# The menu and its icons.
if hash update-desktop-database 2>/dev/null; then update-desktop-database -q /usr/share/applications || true; fi
if hash gtk-update-icon-cache 2>/dev/null; then gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true; fi
if hash update-mime-database 2>/dev/null; then update-mime-database /usr/share/mime || true; fi
exit 0
