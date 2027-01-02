#!/usr/bin/env bash
# Upgrades ResearchBase from 1.0.0-rc.6 to this release inside an Ubuntu container or on a throwaway machine, with a
# library rc.6 made, and checks that nothing of it is lost (ADR 0065 §6, LX-3; TC-PKG-07; K-115). As root:
#
#   bash linux-upgrade-check.sh <rc.6's .deb> <this .deb> <library-1.0.0-rc.6.json.gz> [<rc.6's AppImage> <this AppImage>]
#
# The .deb: rc.6 is installed with apt and started once by an ordinary user on rc.6's library; then this release is
# installed over it with apt, as a person upgrades, without removing anything first; then it is started on the same
# library, and the library is read. The AppImage: rc.6's AppImage and then this one are started on a fresh copy of the
# library, as a person who replaces the file does. Each claim is printed as `shown:` or `NOT SHOWN:`; the exit status
# is the number of claims not shown (at most 100). Whether rc.6 itself starts is printed as `rc.6:` and not counted:
# rc.6 is published and cannot be changed, and the upgrade is checked on its library either way (review R7-4b-01).
#
# A start counts only by the program's log (linux-start-check.sh, review R7-4-02): this release must log its own
# version, the core's opening of the data folder and the shell shown, with no `fatal` line. The library is then read
# from its files: every database at the data format this version said it writes, a copy of each made before its
# migration, and its content whole, the groups' included.
set -uo pipefail
old_deb="${1:?give the .deb of 1.0.0-rc.6}"; new_deb="${2:?give the .deb of this release}"; library="${3:?give the rc.6 library}"
old_image="${4:-}"; new_image="${5:-}"
here="$(cd "$(dirname "$0")" && pwd)"
missing=0
shown() { echo "shown: $*"; }
not_shown() { echo "NOT SHOWN: $*"; missing=$((missing + 1)); }
check() { local what="$1"; shift; if "$@"; then shown "$what"; else not_shown "$what"; fi; }
abs() { case "$1" in /*) echo "$1" ;; *) echo "$PWD/$1" ;; esac; }
old_deb=$(abs "$old_deb"); new_deb=$(abs "$new_deb"); library=$(abs "$library")

. /etc/os-release
where="on a machine"; [ -f /.dockerenv ] && where="in a container"
echo "== $PRETTY_NAME $where, on GitHub's kernel $(uname -r)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q >/dev/null
fuse=libfuse2; apt-cache show libfuse2t64 >/dev/null 2>&1 && fuse=libfuse2t64
apt-get install -y -q --no-install-recommends xvfb xauth x11-utils xdotool apparmor procps python3 ca-certificates "$fuse" >/dev/null \
  || { echo "the container's own tools could not be installed" >&2; exit 100; }
# Every library has STRICT tables, which SQLite reads from 3.37; Ubuntu 20.04's is 3.31 (release run 53263079474:
# "malformed database schema"). There the check reads with pysqlite3-binary 0.5.4 (published 2024-10-12), a wheel
# pinned by its SHA-256; elsewhere with the system's own. Only this check uses it; the program has its own SQLite.
if ! python3 -c 'import sqlite3, sys; sys.exit(0 if sqlite3.sqlite_version_info >= (3, 37) else 1)'; then
  printf 'pysqlite3-binary==0.5.4 --hash=sha256:a4be1927a02d8079f1bf8e46af641798341e9bd1a3c5e57fa6f83207a0a8fa66\n' > /tmp/sqlite-requirements.txt
  apt-get install -y -q --no-install-recommends python3-pip >/dev/null \
    && python3 -m pip install -q --no-cache-dir --require-hashes --only-binary :all: -r /tmp/sqlite-requirements.txt >/dev/null \
    || { echo "a SQLite that reads STRICT tables could not be installed for the check" >&2; exit 100; }
  echo "== the system's SQLite $(python3 -c 'import sqlite3; print(sqlite3.sqlite_version)') cannot read STRICT tables; the check reads with pysqlite3-binary 0.5.4 (SQLite $(python3 -c 'import pysqlite3; print(pysqlite3.sqlite_version)'))"
fi
id rb >/dev/null 2>&1 || useradd -m -s /bin/bash rb
data=/home/rb/.local/share/researchbase/data
rb_log=/home/rb/.local/share/researchbase/logs/researchbase.log
# This release's version as its start line names it (the .deb's version, with ~ written as -).
new_version=$(dpkg-deb -f "$new_deb" Version | tr '~' '-')

# Writes rc.6's data folder where a person's installation keeps it, as the person's own files: the library, a group on
# a server and a group in a shared folder, whose folder is put in the person's home. The fixture names the folder
# group's two folders by placeholders (docs/evidence/RUN7_RC6_FIXTURE_GROUPS.md); they are set here. The group's keys, which
# the main process keeps in the system's keyring, are not put anywhere: a container has no keyring.
shared=/home/rb/ResearchBase-group/Group
put_library() {
  rm -rf /home/rb/.local/share/researchbase /home/rb/ResearchBase-group
  python3 - "$library" "$data" "$shared" <<'PY'
import base64, gzip, json, os, sys
try:
    import pysqlite3 as sqlite3  # installed above where the system's SQLite cannot read STRICT tables
except ImportError:
    import sqlite3
library, data, shared = sys.argv[1:4]
files = json.loads(gzip.decompress(open(library, "rb").read()))
for name, b64 in files.items():
    if name.startswith("@host/"):
        continue
    path = os.path.join(shared, name[len("@shared/"):]) if name.startswith("@shared/") else os.path.join(data, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "wb").write(base64.b64decode(b64))
c = sqlite3.connect(os.path.join(data, "app.db"))
row = c.execute("select value from setting where key = 'folder-groups'").fetchone()
if row:
    v = json.loads(row[0])
    for g in v["groups"]:
        g["folder"] = shared
        g["dir"] = g["dir"].replace("@DATA-DIR@", data)
    c.execute("update setting set value = ? where key = 'folder-groups'", (json.dumps(v),))
    c.commit()
c.close()
PY
  chown -R rb:rb /home/rb/.local /home/rb/ResearchBase-group
  # The data format of each database as rc.6 left it, to know which must have been copied before a migration.
  python3 - "$data" > /tmp/formats-before.json <<'PY'
import glob, json, os, sys
try:
    import pysqlite3 as sqlite3  # installed above where the system's SQLite cannot read STRICT tables
except ImportError:
    import sqlite3
data = sys.argv[1]
out = {}
for db in [os.path.join(data, "app.db")] + glob.glob(os.path.join(data, "workspaces", "*", "workspace.db")) + glob.glob(os.path.join(data, "groups", "*", "workspace.db")) + glob.glob(os.path.join(data, "folder-groups", "*", "workspace", "workspace.db")):
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    out[os.path.relpath(db, data)] = c.execute("pragma user_version").fetchone()[0]
    c.close()
print(json.dumps(out))
PY
}

# Starts a program as the ordinary user under Xvfb; prints what linux-start-check.sh measured. RB_OLD=1 for rc.6, which
# does not log the core's opening.
start_as_rb() { su rb -s /bin/bash -c "RB_LOG='$rb_log' RB_OLD='${RB_OLD:-0}' RB_PRESS='${RB_PRESS:-}' xvfb-run -a -s '-screen 0 1280x800x24' bash '$here/linux-start-check.sh' $*" 2>&1; }
# rc.6 started: its shell shown, and no failure. Said, not counted (see above).
old_started() { grep -q '^window: ' <<<"$1" && ! grep -q '^fatal: ' <<<"$1"; }
say_old() { if old_started "$2"; then echo "rc.6: $1 starts on its own library"; else echo "rc.6: $1 did NOT start on its own library here (not counted: a published version; the upgrade is checked all the same)"; fi; }
# This release started on the library: its own version, the core's opening, the window, no failure.
new_started() { grep -qF "started: ResearchBase $new_version " <<<"$1 " && grep -q '^opened: ' <<<"$1" && grep -q '^window: ' <<<"$1" && ! grep -q '^fatal: ' <<<"$1"; }
# The data formats this release said it writes, from its log: "app N, library M".
formats_of() { sed -nE 's/^opened: .*data formats: app ([0-9]+), library ([0-9]+).*/\1 \2/p' <<<"$1" | head -1; }

# Reads the library as the new version left it: every paper, the note, the wiki page, the stored PDFs; every database at
# the data format the new version said it writes (app, library), with a copy made first of each that was migrated; and
# each group's database and record kept.
read_library() {
  python3 - "$data" "${1:-}" "${2:-}" <<'PY'
import glob, hashlib, json, os, sys
try:
    import pysqlite3 as sqlite3  # installed above where the system's SQLite cannot read STRICT tables
except ImportError:
    import sqlite3
data, app_format, library_format = sys.argv[1], int(sys.argv[2] or -1), int(sys.argv[3] or -1)
expected = json.load(open(os.path.join(data, "expected.json")))
before = json.load(open("/tmp/formats-before.json"))
bad = []
for rel, was in sorted(before.items()):
    db = os.path.join(data, rel)
    if not os.path.exists(db):
        bad.append(f"{rel} is gone")
        continue
    c0 = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    now = c0.execute("pragma user_version").fetchone()[0]
    c0.close()
    want = app_format if rel == "app.db" else library_format
    if now != want: bad.append(f"{rel} is at data format {now}, not {want}")
    label = "app" if rel == "app.db" else ("workspace" if rel.startswith("workspaces") else "group")
    copies = glob.glob(os.path.join(os.path.dirname(db), "backups", f"{label}-schema{was}-*.db"))
    if was < want and not copies: bad.append(f"{rel} was migrated from {was} with no copy made first")
    print(f"== {rel}: data format {was} before, {now} now; copies made before: {len(copies)}")
for g in expected.get("groups", []):
    db = os.path.join(data, g["database"])
    if not os.path.exists(db):
        bad.append(f"the group {g['name']}'s database")
        continue
    cg = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    for title in g["works"]:
        if cg.execute("select count(*) from record where type = 'work' and data like ?", (f"%{title}%",)).fetchone()[0] != 1:
            bad.append(f"the paper {title} of the group {g['name']}")
    cg.close()
app = sqlite3.connect(f"file:{os.path.join(data, 'app.db')}?mode=ro", uri=True)
kept = app.execute("select value from setting where key = 'folder-groups'").fetchone()
for g in expected.get("groups", []):
    if g["kind"] == "folder" and (not kept or g["workspaceId"] not in kept[0]): bad.append(f"the setting of the group {g['name']}")
app.close()

db = glob.glob(os.path.join(data, "workspaces", "*", "workspace.db"))[0]
c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
titles = sorted(r[0] for r in c.execute("select title from work_fts"))
if titles != sorted(expected["works"].values()): bad.append(f"titles {titles}")
def record(kind, rid):
    r = c.execute("select * from record where type = ? and id = ?", (kind, rid)).fetchone()
    return str(r) if r else ""
if expected["mark"]["body"] not in record("annotation", expected["mark"]["id"]): bad.append("the note")
if expected["page"]["title"] not in record("wiki", expected["page"]["id"]): bad.append("the wiki page")
if not record("project", expected["project"]["id"]): bad.append("the project")
files = [f for f in glob.glob(os.path.join(os.path.dirname(db), "files", "*", "*"))]
whole = [f for f in files if hashlib.sha256(open(f, "rb").read()).hexdigest() == os.path.basename(f)]
if len(whole) != len(expected["works"]): bad.append(f"{len(whole)} stored PDFs whole of {len(files)}")
print("library: whole" if not bad else "library: NOT whole: " + "; ".join(bad))
PY
}

# ---- the .deb: rc.6, then this release over it with apt
if apt-get install -y -q "$old_deb" > /tmp/apt-old.log 2>&1; then shown "rc.6's .deb installed with apt"; else not_shown "rc.6's .deb installed with apt"; tail -20 /tmp/apt-old.log; fi
echo "== installed: $(dpkg-query -W -f='${Version}' researchbase 2>/dev/null)"
put_library
out=$(RB_OLD=1 start_as_rb researchbase); echo "$out" | sed 's/^/   /'
say_old "its .deb" "$out"
if apt-get install -y -q "$new_deb" > /tmp/apt-new.log 2>&1; then shown "this release's .deb installed over rc.6 with apt, nothing removed first"; else not_shown "this release's .deb installed over rc.6 with apt"; tail -30 /tmp/apt-new.log; fi
version=$(dpkg-query -W -f='${Version}' researchbase 2>/dev/null || echo none)
echo "== installed now: $version"
check "the installed version is this release's, above 1.0.0~rc.6" dpkg --compare-versions "$version" gt 1.0.0~rc.6
check "dpkg has it installed and configured" bash -c "dpkg-query -W -f='\${Status}' researchbase | grep -qx 'install ok installed'"
check "researchbase on the path is still the installed program (rc.6's update-alternatives entry gone)" bash -c '[ "$(readlink -f "$(command -v researchbase)")" = /opt/ResearchBase/researchbase ] && ! update-alternatives --query researchbase >/dev/null 2>&1'
check "/opt/ResearchBase is 755 after the upgrade over rc.6's private folder (K-119)" bash -c '[ "$(stat -c %a /opt/ResearchBase)" = 755 ]'
check "chrome-sandbox is root's and set-uid (4755) after the upgrade" bash -c '[ "$(stat -c "%U:%G %a" /opt/ResearchBase/chrome-sandbox)" = "root:root 4755" ]'
check "the menu entry's StartupWMClass is researchbase after the upgrade" grep -qx 'StartupWMClass=researchbase' /usr/share/applications/researchbase.desktop
out=$(start_as_rb researchbase); echo "$out" | sed 's/^/   /'
if new_started "$out"; then shown "this release ($new_version) starts on the library rc.6 left: its log says the core opened the data folder, with no failure"; else not_shown "this release ($new_version) starts on the library rc.6 left"; fi
said=$(read_library $(formats_of "$out")); echo "$said" | sed 's/^/   /'
check "the library is whole after the .deb's upgrade: every database at this release's data format, a copy of each made first, papers, note, page, project, PDFs, groups" bash -c "grep -q '^library: whole' <<<\"\$0\"" "$said"
# Removing the package keeps the person's library, and takes the command and the profile away (reviews R7-4-10,
# R7-4b-05). A link left behind dangles once the program is gone, so -L as well as -e.
profile_was=""; [ -f /etc/apparmor.d/researchbase ] && profile_was=1
profile_loaded=""; grep -qE '^researchbase \(' /sys/kernel/security/apparmor/profiles 2>/dev/null && profile_loaded=1
apt-get remove -y -q researchbase >/tmp/apt-remove.log 2>&1 || tail -10 /tmp/apt-remove.log
check "apt remove takes the program, its command and its menu entry away" bash -c '! [ -e /opt/ResearchBase/researchbase ] && ! [ -e /usr/bin/researchbase ] && ! [ -L /usr/bin/researchbase ] && ! [ -e /usr/share/applications/researchbase.desktop ]'
if [ -n "$profile_was" ]; then check "apt remove takes the AppArmor profile's file away" bash -c '! [ -e /etc/apparmor.d/researchbase ]'; fi
if [ -n "$profile_loaded" ]; then check "apt remove unloads the AppArmor profile" bash -c "! grep -qE '^researchbase \\(' /sys/kernel/security/apparmor/profiles"; fi
check "apt remove keeps the person's library" bash -c "grep -q '^library: whole' <<<\"\$0\"" "$(read_library $(formats_of "$out"))"

# ---- the AppImage: rc.6's file, then this one in its place, on a fresh copy of the library
if [ -n "$old_image" ] && [ -n "$new_image" ]; then
  put_library
  install -m 0755 -o rb -g rb "$(abs "$old_image")" /home/rb/ResearchBase.AppImage
  flag=""; [ -e /dev/fuse ] || { flag="--appimage-extract-and-run"; echo "== no FUSE here: the AppImages are started with --appimage-extract-and-run"; }
  out=$(RB_OLD=1 start_as_rb /home/rb/ResearchBase.AppImage $flag); echo "$out" | sed 's/^/   /'
  say_old "its AppImage" "$out"
  mv /home/rb/ResearchBase.AppImage /home/rb/ResearchBase.AppImage.previous
  install -m 0755 -o rb -g rb "$(abs "$new_image")" /home/rb/ResearchBase.AppImage
  # Where the system refuses the AppImage its sandbox (a 24.04 machine), this release asks first (D-242): the question
  # is answered here, and said, so that the library is still checked; linux-container-check.sh checks the question.
  out=$(RB_PRESS=start-without start_as_rb /home/rb/ResearchBase.AppImage $flag); echo "$out" | sed 's/^/   /'
  grep -q '^pressed: ' <<<"$out" && echo "== the AppImage asked before starting without the sandbox here; Start without the sandbox was pressed to go on"
  if new_started "$out"; then shown "this release's AppImage starts on the library rc.6's left: the core opened it, with no failure"; else not_shown "this release's AppImage starts on the library rc.6's left"; fi
  said=$(read_library $(formats_of "$out")); echo "$said" | sed 's/^/   /'
  check "the library is whole after the AppImage was replaced" bash -c "grep -q '^library: whole' <<<\"\$0\"" "$said"
fi

echo "== $missing claim(s) not shown on $PRETTY_NAME"
exit $(( missing > 100 ? 100 : missing ))
