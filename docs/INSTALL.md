# Install ResearchBase

Download from the release page, <https://github.com/Gursimran15/ResearchBase/releases>: the file for your system and `SHA256SUMS.txt`. Version 1.0.0-rc.6 is a **release candidate**: try it with papers you also keep elsewhere. No account is needed, at GitHub or anywhere else, to download, install or use it.

**Nothing is signed.** A signature costs money each year, and ResearchBase has none yet. So each system warns before the first start, as described below. Compare the file's SHA-256 with `SHA256SUMS.txt` before you go past that warning; that is how you know the file is the one GitHub built.

Each package is built by GitHub from the public repository. On each system, a chosen set of window tests runs against that build before the release is made, and each download is then checked to unpack to exactly the files tested. The author has run the Windows installer by hand for 1.0.0-rc.6. Nobody has installed the macOS packages on a Mac by hand, or the Linux packages on a Linux desktop outside a test, and upgrading and uninstalling were not tried by hand.

## Windows

**With the installer:** `ResearchBase-<version>-windows-x64-setup.exe`. The author ran it by hand for 1.0.0-rc.6. The steps below were written from its settings and its contents, which were checked against the tested files; upgrading and uninstalling have not been tried by hand.

1. Start it. Windows may say that the publisher is unknown. Compare the file's SHA-256 with `SHA256SUMS.txt` first, then choose *More info › Run anyway*:

   ```powershell
   Get-FileHash .\ResearchBase-1.0.0-rc.6-windows-x64-setup.exe
   ```

2. It installs for your account only and needs no administrator. The application goes to `%LOCALAPPDATA%\Programs\ResearchBase`. There is no choice of folder. Another one can be given on the command line (`/D=C:\Apps\ResearchBase`, as the last word); it must be new or empty, because uninstalling removes the whole folder.

**Without installing:** unpack `ResearchBase-<version>-windows-x64.zip` into a folder of its own and start `ResearchBase.exe`. Windows gives the same warning about the publisher the first time. Running it from a USB stick or a network folder was not tried.

**If Windows refuses with no *Run anyway*:** on a Windows 11 computer with *Smart App Control* on, Windows blocks applications that are not signed, and gives no way past it. ResearchBase cannot be installed or started on such a computer until it is signed. Smart App Control can be turned off in *Windows Security › App & browser control*. On many versions of Windows it cannot be turned on again without reinstalling Windows, so do not turn it off for ResearchBase alone. Use another computer, or wait for a signed version.

Both bring the group server's files in `resources\server` (`server.mjs`, `trial.mjs`, `worker.mjs`, the wizard's `cloudflare` folder and their licences), for running a group server: [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md), [SELF_HOSTING.md](SELF_HOSTING.md).

At the first start choose to use ResearchBase on this computer. It needs no account, no network and no AI. *Look at an example* on Home adds a small invented project, and one button removes it again.

## Linux

Built on GitHub's Ubuntu machines; each package unpacks to exactly the files the tests ran on. Earlier versions were also checked on Ubuntu 22.04 in WSL 2, with the whole window suite, while the test tool switched Chromium's sandbox off; since 2026-12-28 the Linux tests run with the sandbox on. A Linux desktop outside WSL, and installing with root, were not tried.

First compare the file's SHA-256 with `SHA256SUMS.txt`:

```sh
sha256sum ResearchBase-1.0.0-rc.6-linux-amd64.deb
```

**Debian, Ubuntu and their relatives:** `ResearchBase-<version>-linux-amd64.deb`

```sh
sudo apt install ./ResearchBase-1.0.0-rc.6-linux-amd64.deb
```

This puts the application in `/opt/ResearchBase`, a `researchbase` command on the path and an entry in the applications menu. It also sets up Chromium's sandbox, and on Ubuntu 24.04 and later its AppArmor profile. `sudo apt remove researchbase` removes it again and leaves your library.

**Any other distribution, without installing:** `ResearchBase-<version>-linux-x86_64.AppImage`

```sh
chmod +x ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage
./ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage
```

An AppImage needs FUSE 2 (`libfuse2`, on Ubuntu 24.04 `libfuse2t64`); without it, start it with `--appimage-extract-and-run`. On Ubuntu 24.04 and later the system may refuse its sandbox: use the `.deb` there, which brings the profile that allows it.

**Keys and group joining need a keyring.** ResearchBase keeps tokens and the key of a group membership with the desktop's keyring (GNOME Keyring or KWallet), which every usual desktop has. Without one, for example in WSL or a bare window manager, it keeps them only until it closes: a sign-in or an AI key is asked for again after a restart, and joining a group without a sign-in provider is refused. ResearchBase says so each time. This computer's keys for groups in a shared folder are kept with the same protection, and without a keyring a group in a shared folder can be neither created, joined nor recovered: ResearchBase says so before you choose a folder.

## macOS

`ResearchBase-<version>-mac-arm64.dmg` is for Apple silicon (M1 and later), `-mac-x64.dmg` for Intel; each is also a `.zip`. Each is built on its own kind of Mac at GitHub: Apple silicon on `macos-latest`, Intel on `macos-15-intel`, GitHub's last Intel image, which GitHub keeps until autumn 2027. **Not installed on a Mac by hand yet.**

1. Compare the SHA-256 with `SHA256SUMS.txt`: `shasum -a 256 ResearchBase-1.0.0-rc.6-mac-arm64.dmg`.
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

1. Make a backup: *Settings › Backup and restore › Back up now*.
2. Close ResearchBase. An installer that finds it open ends it at once, and the last words you typed can be lost.
3. Start the new installer, or unpack the new zip into a new folder.

Your library stays where it is. The new version brings it up to date when it opens it. **An older version does not open it afterwards:** it stops at the start and asks for the newer one. Make a backup with the older version before you upgrade (*Settings › Backup and restore › Back up now*); a backup made by the newer one is too new for the older one. Before the change, the newer version also keeps a copy of the old database beside it, in `%LOCALAPPDATA%\ResearchBase\data\workspaces\<number>\backups\workspace-schema…db`.

To go back: close ResearchBase; rename the folder `%LOCALAPPDATA%\ResearchBase` (for example to `ResearchBase newer`), so that nothing is lost; install the older version, which then starts with an empty library; and restore with it the backup you made before upgrading, from the renamed folder or wherever you kept it. While the newer version made no change to the library's structure, as from 1.0.0-rc.2 to 1.0.0-rc.3, the older version opens the library again without going through a backup: the packaged test build of rc.2 opened a library that packaged rc.3 had used, kept its papers and changes, and restored its own backup, and rc.3 then found its own settings, pages and choices as it had left them (2026-12-23). That was tried with the packaged test builds, **not yet with the installers**. Going back to rc.2 can forget the keys for OpenAlex and Semantic Scholar entered in rc.3, and the creator's code of a server prepared in rc.3 and not yet used to create its group: create the group, and note the keys, before going back.

ResearchBase does not look for new versions and does not update itself.

## Uninstall

Close ResearchBase first. *Windows Settings › Apps › ResearchBase › Uninstall* then removes the application. Your library stays: it is in another folder, which the uninstaller refuses to remove. Nobody has tried this yet. Delete the folder above yourself if you no longer want it. The backups are inside it.

## Make the installer

You need Node.js 22.13 or later. On Windows:

```powershell
npm install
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
npm install
npm run electron:install -w @researchbase/desktop
npm run start -w @researchbase/desktop
```

This uses the same library as the installed application. To try something out, set `RB_DATA_DIR` to an empty folder first.
