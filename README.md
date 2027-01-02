# ResearchBase

ResearchBase is a personal research library and collaborative workspace for research groups. Organize papers, annotate PDFs, explore citation networks, develop research ideas and share knowledge with your group. Work offline, with optional AI assistance and group synchronization.

**[Download](#download)** · **[Watch the walkthrough](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-walkthrough.mp4)** · **[Getting started](#the-first-ten-minutes)** · **[Documentation](#guides)** · **[Create a research group](#create-a-research-group)** · **[GitHub source](https://github.com/Gursimran15/ResearchBase)**

> **1.0.0-rc.7 is being prepared.** Until [its release page](https://github.com/Gursimran15/ResearchBase/releases/tag/v1.0.0-rc.7) exists, the latest release is [1.0.0-rc.6](https://github.com/Gursimran15/ResearchBase/releases/tag/v1.0.0-rc.6), and the download links below do not work yet.

**Status: release candidate 1.0.0-rc.7.** Free and open source under the [Apache License 2.0](LICENSE). The packages are not code-signed: each system warns before the first start (below). What was and was not tried is listed under [What was tested](#what-was-tested), and what does not work yet under [Known limitations](#known-limitations). Earlier candidates, and what changed in each: [docs/CHANGELOG.md](docs/CHANGELOG.md).

No account, no statistics, and nothing is sent unless you ask for it: [privacy](docs/PRIVACY.md).

![Home, with the invented example project](site/img/light-home.png)

## Download

From the [release page](https://github.com/Gursimran15/ResearchBase/releases/tag/v1.0.0-rc.7). Download `SHA256SUMS.txt` with your file, and compare the two before the first start. No account is needed, at GitHub or anywhere else, to download, install or use ResearchBase.

| System | File | First start |
|---|---|---|
| Windows 10 or 11, x64 | `ResearchBase-1.0.0-rc.7-windows-x64-setup.exe` (installs for you alone, no administrator), or `…-windows-x64.zip` (unpack and start `ResearchBase.exe`) | Windows says the publisher is unknown: *More info › Run anyway* |
| macOS, Apple silicon | `ResearchBase-1.0.0-rc.7-mac-arm64.dmg` (or `.zip`) | macOS refuses at first: *System Settings › Privacy & Security › Open Anyway* |
| macOS, Intel | `ResearchBase-1.0.0-rc.7-mac-x64.dmg` (or `.zip`) | as above |
| Debian, Ubuntu (recommended on Linux) | `ResearchBase-1.0.0-rc.7-linux-amd64.deb`: `sudo apt install ./ResearchBase-1.0.0-rc.7-linux-amd64.deb` | none |
| Other Linux, x64 | `ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage`: `chmod +x`, then start it | none, but it needs FUSE 2. Where the system refuses Chromium's sandbox to it (Ubuntu 24.04 and later by default), it says so before starting and recommends the `.deb` |

Compare the checksum:

```powershell
# Windows (PowerShell)
Get-FileHash .\ResearchBase-1.0.0-rc.7-windows-x64-setup.exe
```

```sh
# macOS
shasum -a 256 ResearchBase-1.0.0-rc.7-mac-arm64.dmg
# Linux
sha256sum ResearchBase-1.0.0-rc.7-linux-amd64.deb
```

The value must be the one `SHA256SUMS.txt` gives for that file.

## Install

The packages are not code-signed yet, so each system warns once before the first start. Compare the checksum before you go past the warning.

**Windows 10 or 11**

1. Start `ResearchBase-1.0.0-rc.7-windows-x64-setup.exe`. It installs for your account only, into `%LOCALAPPDATA%\Programs\ResearchBase`, without administrator rights.
2. If Windows says the publisher is unknown, choose *More info › Run anyway*. With *Smart App Control* on, Windows refuses unsigned applications without that choice: see [INSTALL.md](docs/INSTALL.md#windows).
3. Or, without installing: unpack the `.zip` into a folder of its own and start `ResearchBase.exe`.

**Linux (x64)**

1. Debian, Ubuntu and their relatives: `sudo apt install ./ResearchBase-1.0.0-rc.7-linux-amd64.deb`, then start *ResearchBase* from the applications menu (under *Science*) or with `researchbase`, as yourself: no `sudo`, `chmod`, `gtk-launch` or `--no-sandbox`. It installs over an earlier version without removing it first, and keeps your library: the release's checks install it over rc.6 before the release is made. This is the package we recommend: it keeps Chromium's sandbox on, also where the system refuses user namespaces to ordinary programs.
2. Other distributions: `chmod +x ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage`, then `./ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage`. It needs FUSE 2, and offers to add itself to the applications menu. Where the system does not let it use Chromium's sandbox, it never starts without it in silence: it explains why, recommends the `.deb`, and starts without the sandbox only if you choose so, each time.
3. A desktop keyring (GNOME Keyring or KWallet) keeps sign-ins and keys between starts.

**macOS (Apple silicon or Intel)**

1. Open the `.dmg` for your Mac (`mac-arm64` for M1 and later, `mac-x64` for Intel) and drag ResearchBase to *Applications*.
2. Open it once. macOS refuses it because it is not signed by a registered Apple developer: choose *System Settings › Privacy & Security › Open Anyway*, and confirm.
3. If macOS says the application "is damaged", do not go around it: download it again and compare the checksum.

**What was tried where.** The release's packages are built by GitHub's machines, each on its own system, and the release is made only after the checks there pass: window tests against each package's own files; on Linux, installing and starting the `.deb` and the AppImage on Ubuntu 20.04, 22.04 and 24.04, and installing them over rc.6. [What was tested](#what-was-tested) says more. **By hand, only rc.6 was tried: the author installed it on Windows, and reported that on an Ubuntu 20.04 computer it did not start normally without `sudo`, `chmod`, `gtk-launch` or turning Chromium's sandbox off, which this version was made to remove. Nobody has installed this version by hand, or any version on a Mac.** Every step, with what to do when something differs, and how to upgrade and uninstall: [docs/INSTALL.md](docs/INSTALL.md).

At the first start, choose to use ResearchBase **on this computer**. Your library stays in your account's folder (Windows `%LOCALAPPDATA%\ResearchBase`), apart from the application. **Never put it in a folder that OneDrive, Dropbox or a similar service synchronizes;** use backups for copies.

## The first ten minutes

1. **Look around:** *Look at an example* on Home adds a project with four invented papers, notes, a graph and an idea. *Remove the example* takes it away.
2. **Your own papers:** *Import PDFs* on Home, or *Import* in the Library: PDFs, a folder, BibTeX, RIS, CSL-JSON, CSV, a DOI or an arXiv ID, or your Zotero library.
3. **Read and mark:** double-click a paper. Highlight, underline, notes, regions, an eraser, and *Undo* and *Redo* for each paper. A guided mode reads in three passes, after S. Keshav's *How to Read a Paper*.
4. **Help** is in the left bar, with a search. `Ctrl+K` finds any action, setting, paper or page; `?` shows the keyboard shortcuts.

![A paper in the reader, dark theme](site/img/dark-reader.png)

## What it does

- **Library:** import, check and complete details (from the PDF, and from Crossref, arXiv and OpenAlex if you ask), duplicates, projects with folders, tags, search in the full text and your notes, Trash.
- **Reading:** marks of kinds you choose (research question, claim, evidence, assumption, note), a wiki of your own pages with links and formulas, ideas and comparison tables, a graph of who cites whom.
- **Citing:** BibTeX, BibLaTeX and TeX with keys that stay the same, a passage copied with its key and page.
- **AI, if you want it:** off until you turn it on. A model on your computer (Ollama, LM Studio), your institution's server, or a cloud service with your own key. You see the exact text before anything is sent.
- **Claude Desktop and ChatGPT desktop:** *Settings › AI applications* lets an AI application on your computer read the papers you share with it, while ResearchBase is open. Claude Desktop gets an extension to install; ChatGPT desktop and Codex get a script to add, where their settings offer a local server.
- **Updates:** *Settings › Updates*, or *Help › Check for updates*, finds a newer release on GitHub, shows what is new, and installs it once its signature and its file check. A backup of your library is made first. With the Windows installer, the AppImage and the `.deb` it installs itself (the `.deb` through your system's password prompt); on macOS, and for the Windows zip, it checks the file and then guides you. Automatic checks are off until you turn them on. Versions before rc.7 are upgraded once by hand: [INSTALL.md](docs/INSTALL.md#upgrade).
- **Groups:** see [Create a research group](#create-a-research-group). Each member chooses what is kept on their computer and can ask *Why is it here?*. Work goes on offline; when two people changed the same thing, both are kept and you decide.
- **Backups:** encrypted copies to a folder of your choice; a reminder after 14 days without one.

![The Library](site/img/light-library.png)

## Create a research group

A group shares projects, papers, PDFs, shared notes, discussions, wiki pages, ideas and reading sessions. Several PDFs can be shared at once, with one confirmation and a report of what was shared, skipped or failed. A project's owner or an administrator can turn on **internal research group reading**: members may then share PDFs they hold under an institutional licence with that project's members, to be read inside ResearchBase only, without *Save a copy* or printing, on a confirmation that every member who can open the project is an authorized user under the licence. Your own library, private notes and reading status stay yours. There are two ways, and both can be used side by side.

**In a folder you already share (no server).** Google Drive, OneDrive, SharePoint, another synchronized folder or a network folder carries the group's encrypted files between its computers. You need no server, Node.js, domain, certificate, sign-in provider or API key. *Sync and storage › Create a group in a shared folder* guides you, step by step, for your provider; others join with an invitation code and a check code they read to you. This is **trusted shared-folder mode**: each computer checks what the others wrote, and there is no server to refuse a change. Guide: [docs/SHARED_FOLDER_GROUPS.md](docs/SHARED_FOLDER_GROUPS.md).

![Create a group in a shared folder: trusted shared-folder mode, its limits, and the steps for Google Drive](site/img/folder-create.png)

**On a group server.** A server of the group's own, run by ResearchBase on one of the group's computers, by you, or at Cloudflare, with sign-in through your institution's provider, invitation links and approval by administrators. Its files can be kept in a folder the group already synchronizes. Choose it for a server's check of every change, project rules for files and AI, and an access log. Guides: [running a group](docs/GROUP_ADMIN_GUIDE.md), a server [of your own](docs/SELF_HOSTING.md) or [at Cloudflare](docs/CLOUDFLARE_SETUP.md).

## Guides

| For | Read |
|---|---|
| Everyone | [Install](docs/INSTALL.md), [quick start](docs/USER_QUICKSTART.md), [user guide](docs/USER_GUIDE.md), [backup and recovery](docs/BACKUP_AND_RECOVERY.md), [privacy](docs/PRIVACY.md), [troubleshooting](docs/TROUBLESHOOTING.md), [Zotero](docs/ZOTERO.md) |
| Groups | [A group in a shared folder](docs/SHARED_FOLDER_GROUPS.md), [running a group on a server](docs/GROUP_ADMIN_GUIDE.md), a server [of your own](docs/SELF_HOSTING.md) or [at Cloudflare](docs/CLOUDFLARE_SETUP.md), [OneDrive and SharePoint](docs/MICROSOFT_SETUP.md) |
| Developers | [Contributing](CONTRIBUTING.md), [how it is built and tested](docs/DEVELOPMENT.md), [the portable format](docs/PORTABLE_FORMAT.md), [dependencies](docs/DEPENDENCIES.md), [security](docs/SECURITY.md) |

The website: <https://gursimran15.github.io/ResearchBase/>.

## Videos

Short narrated tutorials, with captions and chapters inside each file, recorded from the application with invented data. They are files of the release; your browser plays or downloads them.

| Video | Length | What it shows |
|---|---|---|
| [The whole walkthrough](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-walkthrough.mp4) | 58:25 | All twenty-three videos in one file, with a chapter for each. |
| [ResearchBase in three minutes](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-00-overview.mp4) | 2:43 | What ResearchBase is, where your papers live, and a first look at each area: the library, the reader, projects, the graph, the wiki, ideas, Discover, groups, Settings and Help. |
| [The first start](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-01-first-start.mp4) | 1:12 | What ResearchBase asks when it starts the first time, starting on your own without an account, the example project, the first steps, where your library is kept, and the first backup. Installing it is described in INSTALL.md. |
| [Bring in papers](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-02-import.mp4) | 2:49 | Import PDF files and a whole folder, import references from a BibTeX file, see what happens to a file that is not a PDF and to a paper you already have, and where DOI lookup and Zotero fit in. |
| [Check what was read](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-03-details.mp4) | 2:02 | After an import, compare what ResearchBase read from each PDF with the paper, correct it in one table, and save it as checked. Then a paper’s details, citation key and reading status. |
| [Reading and marking](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-04-reading.mp4) | 2:49 | Open a paper, mark passages by kind, write notes beside them, erase marks and undo or redo each step, bring back a mark erased earlier, find words, zoom, read in focus, and read in three passes with the reading guide. |
| [Citations and export](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-05-citations.mp4) | 1:40 | Copy a \cite command, export BibTeX or BibLaTeX for LaTeX, other formats for other programs, a portable archive and a report. |
| [Finding new papers](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-06-discover.mp4) | 1:38 | Discover looks for papers you do not have yet: around papers of yours, or by words. You see what would be sent before the first request. In this video one search by words goes to the real scholarly services. |
| [Graphs](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-07-graphs.mp4) | 1:48 | The graph of your library: which papers cite each other, what the links mean, layouts, filters, the list view for the keyboard and screen readers, and a graph of the papers you selected. Drawn from your library on this computer; nothing is sent. |
| [Wiki and ideas](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-08-wiki-ideas.mp4) | 1:54 | Small linked wiki pages for concepts, methods and meetings; links to other pages and to papers; and research ideas on a board, open problems, and a comparison of papers. |
| [AI, if you want it](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-09-ai.mp4) | 1:46 | AI is off until you turn it on. Where content may go, choosing a model (one on your computer, your institution’s, or a cloud service with your own key), what the check says when no model answers, seeing each request before it is sent. AI applications such as Claude Desktop have a video of their own. No model runs in this video: nothing is shown answering. |
| [Working as a group](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-10-group-work.mp4) | 2:51 | Share a paper and its PDF with your group, open it on another member’s computer, choose what each computer keeps, and keep working when the group’s server cannot be reached. The group’s server runs on this computer for the video. |
| [Every setting, section by section](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-11-settings.mp4) | 3:46 | A tour of Settings: your name, theme and density, the colours and kinds of marks, AI and where content may go, sharing papers with AI applications on this computer, Zotero and OneDrive, the scholarly services and their keys, backups, updates, diagnostics, and About. |
| [Backups, restoring, and moving to a new computer](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-12-backups.mp4) | 2:37 | Make a backup, keep encrypted copies in another place with their key apart, restore a backup, and bring the whole library to a new computer. In the video the “other place” is a folder on the same disk, which ResearchBase warns about. |
| [Run a group: the administrator’s tasks](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-13-group-admin.mp4) | 4:39 | For the person who sets up the group: prepare its server with the wizard, create the group, invite a member, approve them with the check code they read out, give roles, make a project and allow files in it, and end someone’s access. The server runs on this computer for the video, not at Cloudflare. |
| [When something goes wrong](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-14-recovery.mp4) | 1:43 | Getting back what was deleted, taking the wrong PDF off a paper, what a damaged backup looks like and what to do, and where to look for help. One backup in this video was damaged on purpose. |
| [Claude Desktop, ChatGPT desktop and your papers](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-15-ai-applications.mp4) | 2:45 | Let an AI application on this computer, such as Claude Desktop or ChatGPT desktop, read the papers you choose: setting each one up, sharing papers from the library, testing the connection, and seeing what was read. No AI application runs in this video, and nothing is shown answering. |
| [A group’s files in your own shared storage](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-16-shared-storage.mp4) | 2:35 | A group server that keeps the group’s files in a folder your group already shares, through Google Drive, OneDrive, Dropbox or SharePoint: what the set-up asks, what is kept there and how, and a file shared by one member and saved by another. In this video the folder is an ordinary folder, and no storage provider takes part. |
| [What this computer keeps, and why a paper is here](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-17-keep-and-why.mp4) | 1:43 | Each computer chooses what it keeps of a group: for the whole group, a project, a folder or one paper, from every file offline to nothing at all. Why is it here? says which setting decides for a paper, and lets you change it. Nobody else is affected. |
| [Joining a group from your computer](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-18-joining.mp4) | 1:26 | For a member: join a group with the invitation you were sent, read the check code to the person who invited you, and find the group’s projects in your library once you are approved. Also: adding your groups on another computer of yours. |
| [A group in Google Drive, OneDrive or SharePoint](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-19-folder-group.mp4) | 4:51 | Make a group in a folder that Google Drive, OneDrive or SharePoint keeps on your computer: no server, no account with us. Keep the recovery code, invite someone, read them the check code, approve them, and add another computer of your own. In this video a small program stands in for the provider’s application: nothing goes to Google or Microsoft. |
| [Working in a group in a shared folder](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-20-folder-group-work.mp4) | 3:25 | In a group in Google Drive, OneDrive or SharePoint: share a PDF, choose what your computer keeps, read offline, settle a page two people changed at once, give people roles, and keep backups. In this video a small program stands in for the provider’s application: nothing goes to Google or Microsoft. |
| [Sharing PDFs for internal reading](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-21-internal-reading.mp4) | 2:41 | Share the PDFs of several papers with a group project at once, including ones you read through your institution’s licence, with one confirmation and a report of what was shared, skipped or failed. Members read them in ResearchBase, offline too, and cannot save them outside it. In this video a small program stands in for the provider; the papers are invented. |
| [Keeping ResearchBase up to date](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-22-updates.mp4) | 3:02 | Check for a new version from Help or Settings, read its notes, download it, and install it: what ResearchBase checks first, the backup it makes, stable and prerelease versions, automatic checks, and upgrading once by hand from a version without this. In this video a small server on this computer stands in for GitHub, and nothing is installed. |

All were recorded on 2027-01-02 (UTC) from a test build of this version made from a clean copy of development commit `77aa52a`, so *Settings › About* in them reads "1.0.0-rc.7 · built from 77aa52a2fe", not this release's commit. Twenty-two come from the packaged program. *Keeping ResearchBase up to date* was recorded from the development build of the same commit: a packaged build accepts only releases signed with the project's own keys, and the video's example release is signed with a key made for the video. A small server on the computer stands in for GitHub in that video. A small program stands in for the provider's application in *A group in Google Drive, OneDrive or SharePoint*, *Working in a group in a shared folder* and *Sharing PDFs for internal reading*, and an ordinary folder for the shared storage in *A group's files in your own shared storage*: nothing goes to GitHub, Google or Microsoft. The walkthrough joins all twenty-three.

## What was tested

- **Windows:** the whole window suite on the unpacked application of this version (development commit `fdb73c8`, with the update keys), on Windows 11, on 2027-01-02: 212 tests passed, none failed, and 32 were skipped (tests only for a packaged build, which run on GitHub's machines, measurements, and tests of the system's key store). On GitHub's Windows machine a chosen set of window tests runs against the very files of the release, among them one showing that the released program trusts only the project's update keys.
- **Linux:** the packages are built on GitHub's Ubuntu machine, and a chosen set of window tests runs against them there, with Chromium's sandbox on and with GNOME Keyring started and checked before any test, so that a test that needs a keyring fails instead of being skipped (B-96, below). The `.deb` and the AppImage are then installed and started as an ordinary user in Ubuntu 20.04, 22.04 and 24.04 containers and on GitHub's Ubuntu 22.04 and 24.04 machines, there also with user namespaces refused. The check reads the menu entry, the icons, the files' owners and permissions, whether Chromium's sandbox is on, and the program's own record of its start. Each is also installed over rc.6, with a library and two groups that rc.6 made, which must open unchanged. This version was not tried on a Linux desktop by hand.
- **macOS:** built on GitHub's Apple silicon and Intel machines, where the same checks and window tests run. **Not installed on a Mac by hand.**
- **The updater:** on Windows, both Macs and Linux (the AppImage), GitHub's machines install a build made for the purpose, which then updates itself to the release's very files through its window (on the Macs, through the guided steps); the library must be intact afterwards. The `.deb`'s helper is tried as the administrator, without the password prompt, which no test answers.
- **Groups in a shared folder:** three computers' worth of ResearchBase on one machine, each with its own data folder and its own synchronized folder, kept in step by a stand-in that delays, repeats, cuts short and renames deliveries the way synchronizing applications do: create, join as a member and as a reader, share a PDF, read offline, private and shared notes, one page changed on two computers while offline, a restricted project the reader cannot see, a removal and a restored backup, and every folder and data folder searched afterwards for anything readable. This test is part of the Windows suite above, and uses no real provider.
- **By hand, with rc.6 only:** the author installed rc.6 with the Windows installer, and created a group in a shared Google Drive folder on one Windows computer and joined it from a second. The author also reported that rc.6 on an Ubuntu 20.04 computer did not start normally without `sudo`, `chmod`, `gtk-launch` or turning Chromium's sandbox off. Nothing was tried by hand with this version, and nothing on a Mac.
- **Only with stand-ins, not with the real services:** Zotero, the scholarly services, AI models, Claude Desktop and ChatGPT desktop, OneDrive, SharePoint, Cloudflare and sign-in providers; Google Drive only as the point above says; GitHub, in the updater's tests on this computer and in the video. A group was tried with several ResearchBase windows and a server on one computer, not on two computers over a network.
- Whether ChatGPT desktop accepts a local server at all was not confirmed; Codex documents it.

[docs/CHANGELOG.md](docs/CHANGELOG.md) says what changed.

## Known limitations

- **Not code-signed.** Windows and macOS warn before the first start (the release's list of files is signed for the updater, which does not stop these warnings); the steps above say what to choose. Compare the checksum first.
- **Tried by hand only with rc.6:** the author installed rc.6 with the Windows installer, and on an Ubuntu 20.04 computer rc.6 did not start normally without workarounds (above). Nobody has installed this version by hand, or any version on a Mac, and upgrading and uninstalling were not tried by hand. On Windows and macOS the automatic tests start the packaged program from its folder; on Linux they install it.
- **The updater has not yet installed a real release.** This is the first version with it, so its first real use will be the update to a later version. It is tried with a build made for the purpose, which GitHub's machines update to this release's own files before the release is made, and with stand-ins for GitHub. No test answers the `.deb`'s password prompt: its helper is tried as the administrator.
- **The AppImage where user namespaces are refused.** Where the system does not let ordinary programs use user namespaces (Ubuntu 24.04 and later by default), the AppImage cannot use Chromium's sandbox. It asks before it starts without it, each time; the `.deb` keeps the sandbox there.
- **B-96, a keyring on Linux.** Before rc.5, no automatic run showed on Linux that group sign-ins and keys are kept between starts by a desktop keyring: on GitHub's Ubuntu machine the keyring the tests started could not be used, and the two group tests that need one were skipped. Since rc.5 the runs start GNOME Keyring there and check that it keeps a secret before any test, and those tests must pass rather than skip; the release is made only from a run in which they passed. A keyring on a Linux desktop (GNOME Keyring or KWallet) was not tried by hand. Without a keyring ResearchBase works, but it keeps sign-ins and keys only until it closes: a sign-in or an AI key is asked for again after a restart, and joining a group without a sign-in provider is refused, as are creating, joining and recovering a group in a shared folder.
- **A Mac may ask about the keychain** when one unsigned build replaces another: macOS can ask whether the new program may read what the old one kept, before the first window. This was not seen on a Mac; it is what unsigned programs may meet. Allow it only for a ResearchBase whose checksum you compared.
- **macOS: the eraser and a scroll bar over the page.** When the annotation eraser is on, dragging a scroll bar that macOS draws over the PDF page (the usual setting with a trackpad) may not scroll, and the press may erase a mark under it (⌘Z brings it back). Switch to the *Select* tool (`Esc`) before dragging the bar, or scroll with the trackpad, wheel or keys. Separately, an automated test of dragging the scroll bar failed at times on GitHub's Apple silicon machine. Its cause is still being investigated, and neither has been checked on a Mac by hand yet.
- **Real services were not tried:** Zotero, the scholarly services, AI models, Claude Desktop and ChatGPT desktop, OneDrive, SharePoint, Dropbox, Cloudflare and sign-in providers were tried only with stand-ins. Google Drive was tried by hand only for a group in a shared folder, on Windows, with rc.6. Whether ChatGPT desktop accepts a local server is not confirmed.
- **A group on a server was tried on one computer** (several windows and a server), not on two computers over a network.
- **Groups in a shared folder were tried by hand only with Google Drive, between two Windows computers, with rc.6: the author created a group on one and joined it from the other.** OneDrive, SharePoint, other synchronized folders and network shares were tried only with stand-ins (an ordinary folder, or a program that copies files the way a provider's application does, with three computers' worth of ResearchBase on one machine). No group in a shared folder was tried by hand on a Mac or Linux, or with more than two computers.
- **What trusted shared-folder mode does not do:** there is no server to refuse a change, so each computer checks what the others wrote. Anyone who has the folder and a member's computer can read what that member reads; removing someone or cutting a lost computer does not take back what it already received; also stop sharing the folder with them in your provider, and sign a lost computer out of the storage account. Not in this version: invitations that expire, taking back what a cut set aside, a group's own backup (your backup holds your library; the group is kept by the folder and its members), and the owner's settling of a contested computer key. The full list is in the guide.
- **Not in this version:** recognising text in pictures (OCR).

## Build it yourself

You need Node.js 22.13 or later, and Git:

```sh
npm ci
npm run electron:install -w @researchbase/desktop
npm run start -w @researchbase/desktop
```

Set `RB_DATA_DIR` to an empty folder first if you do not want to work on your own library. Making the packages: [docs/INSTALL.md](docs/INSTALL.md#make-the-installer).

## Security problems

Please do not open a public issue. Use *Security › Report a vulnerability* on this repository, which reaches the maintainers privately: [docs/SECURITY.md](docs/SECURITY.md).

## Licence and credits

Apache License 2.0: [LICENSE](LICENSE), [NOTICE](NOTICE). The parts made by others keep their own licences, listed in the application under *Settings › About › Licences* and in [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md).

Inspired by [Paperbraid](https://github.com/HongyuHe/Paperbraid) and [Scholaris](https://scholaris.study/). No code or assets are copied from either.

ResearchBase was written with Claude Opus 5.5 as the implementer and reviewed by a separate, read-only Claude Fable 5.2 reviewer.
