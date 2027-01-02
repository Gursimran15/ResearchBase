# Install and update

Download from the release page, <https://github.com/Gursimran15/ResearchBase/releases>: the file for your system and `SHA256SUMS.txt`. Version 1.0.0-rc.7 is a **release candidate**: try it with papers you also keep elsewhere. No account is needed, at GitHub or anywhere else, to download, install or use it.

**The packages are not code-signed.** A code signature costs money each year, and ResearchBase has none yet. So each system warns before the first start, as described below. Compare the file's SHA-256 with `SHA256SUMS.txt` before you go past that warning; that is how you know the file is the one GitHub built. (From 1.0.0-rc.7 the release's list of files is also signed for the updater, see [Upgrade](#upgrade); that does not stop these warnings.)

Each package is built by GitHub from the public repository. On each system, a chosen set of window tests runs against that build before the release is made, and each download is then checked to unpack to exactly the files tested. The author has run the Windows installer by hand for 1.0.0-rc.6. Nobody has installed the macOS packages on a Mac by hand. The author reported that rc.6, on an Ubuntu 20.04 computer, did not start normally without `sudo`, `chmod`, `gtk-launch` or turning Chromium's sandbox off; this version was made to remove that and has not been tried on a Linux desktop by hand. Upgrading and uninstalling were not tried by hand. What was tested, system by system: [RELEASE_STATUS.md](RELEASE_STATUS.md).

## Windows

**With the installer:** `ResearchBase-<version>-windows-x64-setup.exe`. Not yet run by hand for 1.0.0-rc.7 (see above); the steps below were written from the installer's settings and contents, which were checked against the tested files.

1. Start it. Windows may say that the publisher is unknown. Compare the file's SHA-256 with `SHA256SUMS.txt` first, then choose *More info › Run anyway*:

   ```powershell
   Get-FileHash .\ResearchBase-1.0.0-rc.7-windows-x64-setup.exe
   ```

2. It installs for your account only and needs no administrator. The application goes to `%LOCALAPPDATA%\Programs\ResearchBase`. There is no choice of folder. Another one can be given on the command line (`/D=C:\Apps\ResearchBase`, as the last word); it must be new or empty, because uninstalling removes the whole folder.

**Without installing:** unpack `ResearchBase-<version>-windows-x64.zip` into a folder of its own and start `ResearchBase.exe`. Windows gives the same warning about the publisher the first time. Running it from a USB stick or a network folder was not tried.

**If Windows refuses with no *Run anyway*:** on a Windows 11 computer with *Smart App Control* on, Windows blocks applications that are not signed, and gives no way past it. ResearchBase cannot be installed or started on such a computer until it is signed. Smart App Control can be turned off in *Windows Security › App & browser control*. On many versions of Windows it cannot be turned on again without reinstalling Windows, so do not turn it off for ResearchBase alone. Use another computer, or wait for a signed version.

Both bring the group server's files in `resources\server` (`server.mjs`, `trial.mjs`, `worker.mjs`, the wizard's `cloudflare` folder and their licences), for running a group server: [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md), [SELF_HOSTING.md](SELF_HOSTING.md).

At the first start choose *Continue locally*. It needs no account, no network and no AI. *Look at an example* on Home adds a small invented project, and one button removes it again.

## Linux

Built on GitHub's Ubuntu machines; each package unpacks to exactly the files the tests ran on, and since 2026-12-28 the Linux tests run with Chromium's sandbox on (earlier versions were also checked on Ubuntu 22.04 in WSL 2, with the sandbox off). Not yet tried on a Linux desktop by hand (see above).

First compare the file's SHA-256 with `SHA256SUMS.txt`:

```sh
sha256sum ResearchBase-1.0.0-rc.7-linux-amd64.deb
```

**Debian, Ubuntu and their relatives:** `ResearchBase-<version>-linux-amd64.deb`

```sh
sudo apt install ./ResearchBase-1.0.0-rc.7-linux-amd64.deb
```

This is built to put the application in `/opt/ResearchBase`, a `researchbase` command on the path, and *ResearchBase* in the applications menu (under *Science*) with its icon. You start it from the menu or with `researchbase` in a terminal, as yourself: no `sudo`, no `chmod`, no `gtk-launch` and no `--no-sandbox`. The package sets up Chromium's sandbox, with the helper it needs where ordinary programs may not use user namespaces, and on Ubuntu 24.04 and later the AppArmor profile. It installs over an earlier version without removing it first, and keeps your library. `sudo apt remove researchbase` removes it again and leaves your library. **This is the package we recommend on Ubuntu:** it keeps the sandbox on, and it updates itself through your system's password prompt.

What of this is shown ([RELEASE_STATUS.md](RELEASE_STATUS.md)): the release's automatic checks install the package with `apt` and start it as an ordinary user in Ubuntu 20.04, 22.04 and 24.04 containers and on GitHub's Ubuntu 22.04 and 24.04 machines, with no desktop; the menu is checked through its files, and the password prompt is never answered by a test.

**Any other distribution, without installing:** `ResearchBase-<version>-linux-x86_64.AppImage`

```sh
chmod +x ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage
./ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage
```

An AppImage needs FUSE 2 (`libfuse2`, on Ubuntu 24.04 `libfuse2t64`); without it, start it with `--appimage-extract-and-run`. It also uses the system's own graphics and sound libraries, which every desktop has; on a minimal system without a desktop it ends at once, naming the missing library (for example `libgbm.so.1`), and the `.deb` brings them. A browser saves it without permission to run, hence the `chmod` once; a new version that ResearchBase downloads itself keeps it. At its first start it offers to add itself to your applications menu with its icon; *File › Add to the applications menu* or *Remove from the applications menu* does it at any time. If you move the file, start it once from its new place and the menu follows.

**The AppImage and Chromium's sandbox.** The sandbox needs either user namespaces for ordinary programs or a helper that belongs to the administrator. An AppImage cannot bring that helper. So where the system refuses user namespaces, as Ubuntu 24.04 and later do by default, an AppImage cannot use the sandbox. ResearchBase then does not start silently without it. It says why and recommends the `.deb`, with a button that opens the download page. You may also choose to start without the sandbox this time; it asks again at every start. On Ubuntu 20.04 and 22.04 the AppImage normally keeps the sandbox on.

**Keys and group joining need a keyring.** ResearchBase keeps tokens and the key of a group membership with the desktop's keyring (GNOME Keyring or KWallet), which every usual desktop has. Without one, for example in WSL or a bare window manager, it keeps them only until it closes: a sign-in or an AI key is asked for again after a restart, and joining a group without a sign-in provider is refused. ResearchBase says so each time. This computer's keys for groups in a shared folder are kept with the same protection, and without a keyring a group in a shared folder can be neither created, joined nor recovered: ResearchBase says so before you choose a folder.

## macOS

`ResearchBase-<version>-mac-arm64.dmg` is for Apple silicon (M1 and later), `-mac-x64.dmg` for Intel; each is also a `.zip`. Both need macOS 13 (Ventura) or later, as Electron, on which ResearchBase is built, does. Each is built on its own kind of Mac at GitHub: Apple silicon on `macos-latest`, Intel on `macos-15-intel`, GitHub's last Intel image, which GitHub keeps until autumn 2027. **Not installed on a Mac by hand yet.**

1. Compare the SHA-256 with `SHA256SUMS.txt`: `shasum -a 256 ResearchBase-1.0.0-rc.7-mac-arm64.dmg`.
2. Open the `.dmg` and drag ResearchBase to *Applications*.
3. The application is not signed by a registered Apple developer, so macOS refuses to open it at first. Try to open it once, then choose *System Settings › Privacy & Security › Open Anyway*, and confirm. macOS remembers the choice.

   If macOS says instead that the application "is damaged" and offers no *Open Anyway*, do not go around it: download it again, compare the checksum, and if it still says so, report it as an issue on GitHub.

On a Mac the keys are shown with ⌘, ⇧ and ⌥ (⌘K for the command palette). ⌘Delete moves papers to Trash. Keys and tokens are kept in the macOS Keychain.

## Where your library is

| System | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\ResearchBase` |
| macOS | `~/Library/Application Support/ResearchBase` |
| Linux | `~/.local/share/researchbase` |

The application and your library are in different folders. **Never put the library in a folder that OneDrive, Dropbox or a similar service synchronizes.** Such a service can damage an open database. For copies elsewhere use backups: [BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md).

To use another folder, set the environment variable `RB_DATA_DIR` before the start.

## Upgrade

### From the application (1.0.0-rc.7 and later)

*Settings › Updates*, or *Check for updates* in *Help*, asks GitHub whether a newer release exists. Nothing is asked until you press *Check for updates*, unless you turn on automatic checks there, which run at most once a day. Only which releases exist is asked; nothing of your library is sent.

- **Channels.** *Stable* offers finished versions only. *Prerelease* also offers release candidates, which may still change. A release candidate uses *Prerelease* until you choose otherwise.
- **Before anything is installed,** ResearchBase checks the release's signature against the two keys it carries. It then checks the downloaded file's size and SHA-256 against the signed list, twice: after the download and just before the file is used. A file that does not match is not used and nothing is installed; after the download it is also deleted, and just before use it is left for the next check to download anew.
- **Then it makes a backup of your library,** as *Back up now* does: a `backup-<time>` folder among your backups, with a file `update.json` that names the update. *Restore* lists it as any other backup. Your PDFs, annotations, settings, sign-ins, groups and synchronization settings are not touched by the update.

What happens next depends on how ResearchBase was installed:

- **Windows, with the installer:** ResearchBase closes, the installer replaces the old version without uninstalling it, and ResearchBase starts again. If the update did not take place, the next start says so. *Install* then uses the same checked file again.
- **Windows, from the zip:** the new version is shown in its folder. Close ResearchBase and put the new folder in place of the old one.
- **macOS:** the new version's disk image opens. Quit ResearchBase, drag ResearchBase into *Applications* and choose to replace it. Before its first window, macOS may ask whether the new ResearchBase may use the key the old one kept in the keychain. If it does, choose *Allow* or *Always Allow*, but only for a ResearchBase whose checksum you compared. Nobody has seen this question yet, on a Mac by hand or in the release's tests: it is what a test's log points to.
- **Linux, the AppImage:** the new AppImage takes the old one's place under the same name, and the old one is kept beside it as `.previous`. If the folder cannot be written, ResearchBase says so, and the downloaded file stays in its data folder for you to move.
- **Linux, the .deb:** your system asks for the administrator's password, then installs the new package over the old one, and ResearchBase starts again. If you cancel the password prompt, or another installation is running, ResearchBase says so and nothing is installed; choose *Install…* again later. It uses `pkexec`, which Ubuntu desktops have; without it, ResearchBase says so and you install the new `.deb` as below.

At its first start the new version brings every database up to date: the library, its settings and each group's copy. If one of them fails, every one is put back as it was, and the start says so. Install the version you used before; it opens your library as it is. If one could not be put back, for example because the disk is full, the start says which, and puts it back at the next start. Until then, do not install another version. If the next start cannot either, it names the copy to put in its place by hand.

### By hand, and once from 1.0.0-rc.6 and earlier

Versions before 1.0.0-rc.7 have no *Check for updates*. Install 1.0.0-rc.7 by hand once; later versions then come from the application. The same steps install any version by hand:

1. Make a backup: *Settings › Backup and restore › Back up now*.
2. Close ResearchBase. An installer that finds it open ends it at once, and the last words you typed can be lost.
3. Start the new installer, or unpack the new zip into a new folder.

You do not need to uninstall the older version first: the Windows installer replaces it, and the `.deb` is installed over it with `sudo apt install ./ResearchBase-….deb`.

Your library stays where it is. The new version brings it up to date when it opens it. **An older version does not open it afterwards:** it stops at the start and asks for the newer one. Make a backup with the older version before you upgrade (*Settings › Backup and restore › Back up now*); a backup made by the newer one is too new for the older one. Before the change, the newer version also keeps a copy of the old database beside it: in your library's folder ([Where your library is](#where-your-library-is)), under `data/workspaces/<number>/backups/`, named `workspace-schema…db`.

To go back: close ResearchBase; rename your library's folder ([Where your library is](#where-your-library-is)), for example to `ResearchBase newer`, so that nothing is lost; install the older version, which then starts with an empty library; and restore with it the backup you made before upgrading, from the renamed folder or wherever you kept it.

Where the newer version did not change the library's structure, as from 1.0.0-rc.2 to 1.0.0-rc.3, the older version opens the library again without a backup. Going back was tried only with packaged test builds (rc.3 to rc.2, 2026-12-23), **not yet with the installers**. Going back to rc.2 can forget the keys for OpenAlex and Semantic Scholar entered in rc.3, and the creator's code of a server prepared in rc.3 and not yet used to create its group: create the group, and note the keys, before going back.

## Uninstall

Close ResearchBase first.

- **Windows:** *Windows Settings › Apps › ResearchBase › Uninstall* removes the application. Your library stays: it is in another folder, which the uninstaller refuses to remove. Not tried by hand.
- **macOS:** drag ResearchBase from *Applications* to the Trash. Not tried by hand.
- **Linux, the `.deb`:** `sudo apt remove researchbase`. The release's automatic checks show that it removes the program, its command and its menu entry and keeps your library; not tried by hand.
- **Linux, the AppImage:** *File › Remove from the applications menu* in ResearchBase, then delete the file. Not tried by hand.

Your library is never removed with the application. Delete its folder ([Where your library is](#where-your-library-is)) yourself if you no longer want it. The backups are inside it.

## Make the installer

You need Node.js 22.13 or later. On Windows:

```powershell
npm ci
npm run electron:install -w @researchbase/desktop
npm run build -w @researchbase/desktop
npm run build:electron -w @researchbase/desktop
npm run build -w @researchbase/server
npm run package -w @researchbase/desktop
npm run installer -w @researchbase/desktop
```

The result is in `apps/desktop/release/installer/`, with `SHA256SUMS.txt`. The last command downloads the tools that build installers (NSIS and 7-Zip) into the project's own folder. It then tries the installer's rules about folders, without installing anything, unpacks each result and compares it, file by file, with the packaged application that the tests use.

**Linux and macOS.** Run the same commands on that system, or let one script do all of it from a clean copy of the repository:

```sh
tools/platforms/verify-package.sh            # the last commit
tools/platforms/verify-package.sh --worktree # with your changes
```

It builds the application and packages it. It then makes the AppImage and `.deb` on Linux, or the `.dmg` and `.zip` on macOS, and unpacks and compares each one, file by file. Last, it runs the window tests against the packaged application. It needs Node.js, Git and, on Linux, `dpkg-deb` and a display (or `xvfb-run -a -s "-screen 0 1920x1200x24"` around it: without that screen Xvfb's is 1280 × 1024, and the window tests expect the 1440 × 900 window a larger one gives). It installs nothing, and it works in a new temporary folder whose path it prints.

On a computer without a Mac, the workflow *Platforms* in `.github/workflows/platforms.yml` runs the same script on GitHub's Linux and macOS machines, but only when someone starts it by hand.

On Linux, set `RB_HOMEPAGE` to the address where ResearchBase is published, because a `.deb` must name one.

## Run it without packaging

```powershell
npm ci
npm run electron:install -w @researchbase/desktop
npm run start -w @researchbase/desktop
```

This uses the same library as the installed application. To try something out, set `RB_DATA_DIR` to an empty folder first.
