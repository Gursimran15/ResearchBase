#!/usr/bin/env bash
# Installs and starts ResearchBase's Linux packages on Ubuntu, as root for the installation and as an ordinary user for
# the start (ADR 0065 §4 and §6, REQ-REL-09 to 11, LX-1 and LX-2, TC-PKG-06). The release run uses it in a throwaway
# container per Ubuntu version (20.04, 22.04, 24.04), and directly on GitHub's throwaway Ubuntu 22.04 and 24.04
# machines, whose own kernel, AppArmor, FUSE and polkit a container lacks (review R7-4-03). Nothing else is changed.
#
#   bash linux-container-check.sh <the .deb> [<the AppImage>]      (as root, in the container or on the machine)
#
# Each claim is printed as `shown:` or `NOT SHOWN:`; the exit status is the number of claims not shown (at most 100).
# There is no desktop: the menu is checked through its files and desktop-file-validate, the window through X11 under
# Xvfb (ADR 0065 §5 and §6.2). A start counts only by the program's own log (linux-start-check.sh, review R7-4-02).
#
# On a machine (not in a container) where the kernel has the setting, a second pass refuses user namespaces to ordinary
# users, as some systems do: then the .deb's renderers must be sandboxed by its set-uid helper, and the AppImage must ask
# before it starts without the sandbox, and start when the person chooses to (D-242). The setting is put back after.
set -uo pipefail
deb="${1:?give the .deb}"
appimage="${2:-}"
here="$(cd "$(dirname "$0")" && pwd)"
missing=0
shown() { echo "shown: $*"; }
not_shown() { echo "NOT SHOWN: $*"; missing=$((missing + 1)); }
check() { local what="$1"; shift; if "$@"; then shown "$what"; else not_shown "$what"; fi; }

. /etc/os-release
if [ -f /.dockerenv ]; then where="a container, on GitHub's kernel $(uname -r)"; machine=0; else where="GitHub's machine itself, kernel $(uname -r)"; machine=1; fi
echo "== $PRETTY_NAME in $where; no desktop"
id rb >/dev/null 2>&1 || useradd -m -s /bin/bash rb
# As AppRun tests it, as the ordinary user who starts ResearchBase.
userns=$(su rb -s /bin/bash -c 'unshare -Ur true' >/dev/null 2>&1 && echo allowed || echo refused)
echo "== user namespaces for an ordinary user: $userns here"
for s in kernel.unprivileged_userns_clone kernel.apparmor_restrict_unprivileged_userns user.max_user_namespaces; do
  echo "== $s = $(sysctl -n "$s" 2>/dev/null || echo 'not present')"
done
echo "== seccomp of this shell: $(grep Seccomp: /proc/self/status | tr -s ' \t' ' ')"
echo "== FUSE device: $([ -e /dev/fuse ] && echo present || echo absent)"
echo "== AppArmor: $(cat /sys/module/apparmor/parameters/enabled 2>/dev/null || echo 'not present')"
rb_log=/home/rb/.local/share/researchbase/logs/researchbase.log
# Starts a program as the ordinary user under Xvfb; prints what linux-start-check.sh measured.
start_as_rb() { su rb -s /bin/bash -c "RB_LOG='$rb_log' RB_PRESS='${RB_PRESS:-}' xvfb-run -a -s '-screen 0 1280x800x24' bash '$here/linux-start-check.sh' $*" 2>&1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -q >/dev/null
fuse=libfuse2; apt-cache show libfuse2t64 >/dev/null 2>&1 && fuse=libfuse2t64
pkexec=pkexec; apt-cache show pkexec >/dev/null 2>&1 || pkexec=policykit-1
apt-get install -y -q --no-install-recommends xvfb xauth x11-utils xdotool desktop-file-utils apparmor procps file ca-certificates "$fuse" "$pkexec" >/dev/null \
  || { echo "the container's own tools could not be installed" >&2; exit 100; }

# ---- the .deb, with apt, as a person installs it
case "$deb" in /*) ;; *) deb="$PWD/$deb" ;; esac
if apt-get install -y -q "$deb" > /tmp/apt.log 2>&1; then shown "apt-get install of $(basename "$deb")"; else not_shown "apt-get install of $(basename "$deb")"; tail -30 /tmp/apt.log; fi
check "dpkg has it installed and configured" bash -c "dpkg-query -W -f='\${Status}' researchbase | grep -qx 'install ok installed'"
version=$(dpkg-query -W -f='${Version}' researchbase 2>/dev/null || echo none)
echo "== installed version: $version"
check "its version sorts after 1.0.0~rc.6 and before 1.0.0" bash -c "dpkg --compare-versions '$version' gt 1.0.0~rc.6 && dpkg --compare-versions '$version' lt 1.0.0"
check "/opt/ResearchBase/researchbase is executable by anyone" bash -c '[ "$(stat -c %a /opt/ResearchBase/researchbase)" = 755 ]'
check "/opt/ResearchBase is everyone's to read and run (755), so an ordinary user reaches the program" bash -c '[ "$(stat -c %a /opt/ResearchBase)" = 755 ]'
check "an ordinary user finds the program on the path and may run it" su rb -s /bin/bash -c 'test -x /opt/ResearchBase/researchbase && command -v researchbase >/dev/null'
check "chrome-sandbox is root's and set-uid (4755)" bash -c '[ "$(stat -c "%U:%G %a" /opt/ResearchBase/chrome-sandbox)" = "root:root 4755" ]'
# Which package brought the sound library (review R7-6d-02): the real one (libasound2, or libasound2t64 on 24.04), never an
# emulation that provides its name.
alsa=$(dpkg-query -S 'libasound.so.2' 2>/dev/null | cut -d: -f1 | sort -u | tr '\n' ' ')
echo "== libasound.so.2 comes from: ${alsa:-nothing}"
check "the sound library is ALSA's own (libasound2 or libasound2t64)" bash -c "echo '$alsa' | grep -qE '(^| )libasound2(t64)?( |$)'"
check "researchbase on the path is the installed program" bash -c '[ "$(readlink -f "$(command -v researchbase)")" = /opt/ResearchBase/researchbase ]'
check "the update helper is root's and not writable by others" bash -c '[ "$(stat -c "%U:%G %a" /opt/ResearchBase/resources/update-helper)" = "root:root 755" ]'
check "the update's polkit action is installed" test -f /usr/share/polkit-1/actions/org.researchbase.update.policy
check "the package recommends pkexec, through which the updater asks for the password" bash -c "dpkg-query -W -f='\${Recommends}' researchbase | grep -q pkexec"
entry=/usr/share/applications/researchbase.desktop
check "the menu entry is named after the application's desktopName (researchbase.desktop)" test -f "$entry"
check "desktop-file-validate accepts the menu entry" desktop-file-validate "$entry"
check "the menu entry starts the installed program" grep -qxE 'Exec=/opt/ResearchBase/researchbase( %U)?' "$entry"
check "the menu entry names the icon researchbase" grep -qx 'Icon=researchbase' "$entry"
check "the menu entry's StartupWMClass is researchbase" grep -qx 'StartupWMClass=researchbase' "$entry"
check "the menu entry's Exec has no --no-sandbox" bash -c "! grep -q -- '--no-sandbox' '$entry'"
for n in 16 24 32 48 64 128 256 512; do
  check "an icon of ${n} pixels under hicolor" test -f "/usr/share/icons/hicolor/${n}x${n}/apps/researchbase.png"
done
profile=/opt/ResearchBase/resources/apparmor-profile
if [ -f "$profile" ]; then
  if apparmor_parser --skip-kernel-load --debug "$profile" >/dev/null 2>/tmp/aa.log; then echo "== this AppArmor ($(apparmor_parser --version | head -1)) parses the profile"
  else echo "== this AppArmor ($(apparmor_parser --version | head -1)) does not parse the profile: $(head -2 /tmp/aa.log | tr '\n' ' ')"; fi
fi
# Where the kernel restricts user namespaces to programs whose profile allows them (Ubuntu 24.04), the profile must be
# loaded for the installed program. The kernel lists each loaded profile by its name and mode, `researchbase
# (unconfined)`; the program's path is the profile's attachment and is not in that list (review R7-4b-02).
if [ "$machine" = 1 ]; then
  echo "== loaded profile: $(grep -E '^researchbase \(' /sys/kernel/security/apparmor/profiles 2>/dev/null || echo none)"
  if [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ]; then
    check "the AppArmor profile that lets the installed program make user namespaces is loaded" bash -c "grep -qE '^researchbase \\(' /sys/kernel/security/apparmor/profiles"
  else
    echo "== kernel.apparmor_restrict_unprivileged_userns is not 1 here: what the profile does is not shown on this machine"
  fi
fi

# ---- the update helper (ADR 0064 §9.8), as pkexec runs it: as root, with a file in the person's own folder
helper=/opt/ResearchBase/resources/update-helper
sha() { sha256sum "$1" | cut -d' ' -f1; }
own="/home/rb/ResearchBase-${version//\~/-}-linux-amd64.deb"
install -m 0644 -o rb -g rb "$deb" "$own"
"$helper" "$own" "$(sha "$own")" >/tmp/helper.log 2>&1; code=$?
check "the helper refuses the installed version again as not newer (66)" [ "$code" = 66 ]
"$helper" "$own" "$(printf '%064d' 0)" >/tmp/helper.log 2>&1; code=$?
check "the helper refuses a file whose digest is not the checked one (65)" [ "$code" = 65 ]
# A newer package: this one with a higher version, built here, named and placed as the updater downloads it.
work=$(mktemp -d); dpkg-deb -R "$deb" "$work/p"
sed -i "s/^Version: .*/Version: ${version}+helpertest/" "$work/p/DEBIAN/control"
newer="/home/rb/ResearchBase-1.0.0-rc.99-linux-amd64.deb"
dpkg-deb -b "$work/p" "$newer" >/dev/null && chown rb:rb "$newer"
"$helper" "$newer" "$(sha "$newer")" >/tmp/helper.log 2>&1; code=$?
check "the helper installs a newer package that is the checked file (0)" [ "$code" = 0 ]
check "the newer version is then installed and configured" bash -c "[ \"\$(dpkg-query -W -f='\${Version} \${Status}' researchbase)\" = '${version}+helpertest install ok installed' ]"
check "after the helper's update, chrome-sandbox is still root's and set-uid" bash -c '[ "$(stat -c "%U:%G %a" /opt/ResearchBase/chrome-sandbox)" = "root:root 4755" ]'
check "after the helper's update, researchbase on the path is the installed program" bash -c '[ "$(readlink -f "$(command -v researchbase)")" = /opt/ResearchBase/researchbase ]'
# What the helper's apt-get wrote is everyone's to read: the program's folder and the menu's and icons' caches (the
# helper's private umask once reached them; release run 53263079474).
check "after the helper's update, /opt/ResearchBase is everyone's to read and run (755)" bash -c '[ "$(stat -c %a /opt/ResearchBase)" = 755 ]'
check "after the helper's update, the menu's and icons' caches are readable by others" bash -c 'for f in /usr/share/applications/mimeinfo.cache /usr/share/icons/hicolor/icon-theme.cache; do [ ! -e "$f" ] || [ $(( 0$(stat -c %a "$f") & 4 )) = 4 ] || exit 1; done'
tail -3 /tmp/helper.log | sed 's/^/   /'
# Through pkexec as the ordinary user, where no one can answer a password prompt: refused (127), nothing installed.
# With polkit's service running (on the machine) the action's policy is read too; in a container there is none, and
# pkexec fails before any policy is read (review R7-4-09).
if pgrep -x polkitd >/dev/null || systemctl is-active -q polkit 2>/dev/null; then
  check "polkit knows the update's action, and asks for the administrator's password for it" bash -c "pkaction --action-id org.researchbase.update --verbose | grep -qE 'implicit active: *auth_admin$'"
  what="pkexec with polkit running and no one to answer its prompt refuses the ordinary user (127), as the window then says"
else
  what="pkexec with no polkit service refuses the ordinary user (127); the policy is not read here"
fi
su rb -s /bin/bash -c "pkexec $helper '$newer' '$(sha "$newer")'" >/tmp/pkexec.log 2>&1; code=$?
check "$what" [ "$code" = 127 ]
check "after pkexec's refusal the installed version is unchanged" bash -c "[ \"\$(dpkg-query -W -f='\${Version}' researchbase)\" = '${version}+helpertest' ]"
rm -rf "$work"

# ---- starts as an ordinary user, with Chromium's sandbox, from the terminal command and from the menu entry's command
exec_line=$(grep -m1 '^Exec=' "$entry" | sed -e 's/^Exec=//' -e 's/ %[fFuU]$//')
deb_starts() {
  local label="$1" how out wm
  for how in "researchbase" "$exec_line"; do
    out=$(start_as_rb "$how"); echo "$out" | sed 's/^/   /'
    check "an ordinary user starts it with \`$how\`$label: its log says the core opened the data folder and the shell was shown, with no failure, and its window is mapped" bash -c "grep -q '^opened: ' <<<\"\$0\" && grep -q '^window: ' <<<\"\$0\" && ! grep -q '^fatal: ' <<<\"\$0\"" "$out"
    check "its renderers are sandboxed (seccomp 2, a PID namespace of their own) with no --no-sandbox, started by \`$how\`$label" bash -c "grep -q '^sandbox: yes' <<<\"\$0\"" "$out"
    # X11's WM_CLASS is an instance and a class. GNOME and KDE match StartupWMClass against either; both are printed.
    wm=$(grep -m1 '^window: ' <<<"$out" | sed -E 's/^window: [^ ]+ class "([^"]*)" "([^"]*)".*/\1 \2/')
    echo "== WM_CLASS measured: ${wm:-none} (instance, class); the entry says $(grep -m1 '^StartupWMClass=' "$entry")"
    check "its window's instance or class is the entry's StartupWMClass, started by \`$how\`$label" bash -c '[ "${1% *}" = researchbase ] || [ "${1#* }" = researchbase ]' _ "$wm"
  done
}
deb_starts ""
# A --no-sandbox the person gives where the sandbox works is asked about too (review R7-4-07, R7-4b-07): the question
# first, nothing started; then, when the person chooses Start without the sandbox, the start, without the sandbox.
out=$(start_as_rb researchbase --no-sandbox); echo "$out" | sed 's/^/   /'
check "started with --no-sandbox by the person, the .deb asks first and starts no renderer" bash -c "grep -q '^question: sandbox' <<<\"\$0\" && grep -q '^sandbox: no (no renderer found' <<<\"\$0\"" "$out"
out=$(RB_PRESS=start-without start_as_rb researchbase --no-sandbox); echo "$out" | sed 's/^/   /'
check "when the person then chooses Start without the sandbox, it starts as asked, without the sandbox" bash -c "grep -q '^chose: start without the sandbox' <<<\"\$0\" && grep -q '^window: ' <<<\"\$0\" && grep -q '^sandbox: no (.*started with --no-sandbox' <<<\"\$0\"" "$out"

# ---- the AppImage: fetched as the application fetches it (kept executable), started by an ordinary user
image_run=""
if [ -n "$appimage" ]; then
  case "$appimage" in /*) ;; *) appimage="$PWD/$appimage" ;; esac
  install -m 0755 -o rb -g rb "$appimage" /home/rb/ResearchBase.AppImage
  if [ -e /dev/fuse ] && su rb -s /bin/bash -c 'command -v fusermount >/dev/null || command -v fusermount3 >/dev/null'; then image_run=/home/rb/ResearchBase.AppImage
  else image_run="/home/rb/ResearchBase.AppImage --appimage-extract-and-run"; echo "== no FUSE here: the AppImage is started with --appimage-extract-and-run, which is not how a person starts it"; fi
fi
# AppRun adds --no-sandbox where the ordinary user may not make user namespaces (ADR 0065 §6.3). ResearchBase must then
# ask before it starts anything, never start without the sandbox in silence (D-242), and start when the person chooses.
image_starts() {
  local label="$1" out
  [ -n "$image_run" ] || return 0
  if su rb -s /bin/bash -c 'unshare -Ur true' >/dev/null 2>&1; then
    out=$(start_as_rb "$image_run"); echo "$out" | sed 's/^/   /'
    check "an ordinary user starts the AppImage$label: the core opened the data folder and its window is mapped" bash -c "grep -q '^opened: ' <<<\"\$0\" && grep -q '^window: ' <<<\"\$0\"" "$out"
    check "the AppImage's renderers are sandboxed, with no --no-sandbox$label" bash -c "grep -q '^sandbox: yes' <<<\"\$0\"" "$out"
  else
    echo "== user namespaces are refused to the ordinary user here$label, so the AppImage cannot use Chromium's sandbox"
    out=$(start_as_rb "$image_run"); echo "$out" | sed 's/^/   /'
    check "the AppImage asks before starting without the sandbox$label" bash -c "grep -q '^question: sandbox' <<<\"\$0\"" "$out"
    check "no renderer starts before the person chooses$label" bash -c "grep -q '^sandbox: no (no renderer found' <<<\"\$0\"" "$out"
    # The person chooses Start without the sandbox (the second button): it must then start, as said (review R7-4-07).
    out=$(RB_PRESS=start-without start_as_rb "$image_run"); echo "$out" | sed 's/^/   /'
    check "when the person chooses Start without the sandbox, the AppImage starts: its log says so, and the core opened the data folder$label" bash -c "grep -q '^chose: start without the sandbox' <<<\"\$0\" && grep -q '^opened: ' <<<\"\$0\" && grep -q '^window: ' <<<\"\$0\"" "$out"
  fi
}
image_starts ""

# ---- on the machine: user namespaces refused to ordinary users, as some systems do (review R7-4-03)
if [ "$machine" = 1 ] && sysctl -n kernel.unprivileged_userns_clone >/dev/null 2>&1; then
  before_userns=$(sysctl -n kernel.unprivileged_userns_clone)
  sysctl -q -w kernel.unprivileged_userns_clone=0
  if su rb -s /bin/bash -c 'unshare -Ur true' >/dev/null 2>&1; then
    not_shown "user namespaces could not be refused to the ordinary user on this machine"
  else
    echo "== user namespaces now refused to ordinary users (kernel.unprivileged_userns_clone=0)"
    deb_starts ", with user namespaces refused (the set-uid helper)"
    image_starts ", with user namespaces refused"
  fi
  sysctl -q -w kernel.unprivileged_userns_clone="$before_userns"
fi

echo "== $missing claim(s) not shown on $PRETTY_NAME"
exit $(( missing > 100 ? 100 : missing ))
