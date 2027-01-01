# ResearchBase

ResearchBase is a personal research library and collaborative workspace for research groups. Organize papers, annotate PDFs, explore citation networks, develop research ideas and share knowledge with your group. Work offline, with optional AI assistance and group synchronization.

**[Download](#download)** · **[Watch the walkthrough](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-walkthrough.mp4)** · **[Getting started](#the-first-ten-minutes)** · **[Documentation](#guides)** · **[Create a research group](#create-a-research-group)** · **[GitHub source](https://github.com/Gursimran15/ResearchBase)**

**Status: release candidate 1.0.0-rc.6.** Free and open source under the [Apache License 2.0](LICENSE). Nothing is signed: each system warns before the first start (below). What was and was not tried is listed under [What was tested](#what-was-tested), and what does not work yet under [Known limitations](#known-limitations). Earlier candidates, and what changed in each: [docs/CHANGELOG.md](docs/CHANGELOG.md).

No account, no statistics, and nothing is sent unless you ask for it: [privacy](docs/PRIVACY.md).

![Home, with the invented example project](site/img/light-home.png)

## Download

From the [release page](https://github.com/Gursimran15/ResearchBase/releases/tag/v1.0.0-rc.6). Download `SHA256SUMS.txt` with your file, and compare the two before the first start. No account is needed, at GitHub or anywhere else, to download, install or use ResearchBase.

| System | File | First start |
|---|---|---|
| Windows 10 or 11, x64 | `ResearchBase-1.0.0-rc.6-windows-x64-setup.exe` (installs for you alone, no administrator), or `…-windows-x64.zip` (unpack and start `ResearchBase.exe`) | Windows says the publisher is unknown: *More info › Run anyway* |
| macOS, Apple silicon | `ResearchBase-1.0.0-rc.6-mac-arm64.dmg` (or `.zip`) | macOS refuses at first: *System Settings › Privacy & Security › Open Anyway* |
| macOS, Intel | `ResearchBase-1.0.0-rc.6-mac-x64.dmg` (or `.zip`) | as above |
| Debian, Ubuntu | `ResearchBase-1.0.0-rc.6-linux-amd64.deb`: `sudo apt install ./ResearchBase-1.0.0-rc.6-linux-amd64.deb` | none |
| Other Linux, x64 | `ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage`: `chmod +x`, then start it | none, but it needs FUSE 2; on Ubuntu 24.04 and later the system may refuse its sandbox: use the `.deb` there |

Compare the checksum:

```powershell
# Windows (PowerShell)
Get-FileHash .\ResearchBase-1.0.0-rc.6-windows-x64-setup.exe
```

```sh
# macOS
shasum -a 256 ResearchBase-1.0.0-rc.6-mac-arm64.dmg
# Linux
sha256sum ResearchBase-1.0.0-rc.6-linux-amd64.deb
```

The value must be the one `SHA256SUMS.txt` gives for that file.

## Install

Nothing is signed yet, so each system warns once before the first start. Compare the checksum before you go past the warning.

**Windows 10 or 11**

1. Start `ResearchBase-1.0.0-rc.6-windows-x64-setup.exe`. It installs for your account only, into `%LOCALAPPDATA%\Programs\ResearchBase`, without administrator rights.
2. If Windows says the publisher is unknown, choose *More info › Run anyway*. With *Smart App Control* on, Windows refuses unsigned applications without that choice: see [INSTALL.md](docs/INSTALL.md#windows).
3. Or, without installing: unpack the `.zip` into a folder of its own and start `ResearchBase.exe`.

**Linux (x64)**

1. Debian, Ubuntu and their relatives: `sudo apt install ./ResearchBase-1.0.0-rc.6-linux-amd64.deb`, then start *ResearchBase* from the applications menu or with `researchbase`.
2. Other distributions: `chmod +x ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage`, then `./ResearchBase-1.0.0-rc.6-linux-x86_64.AppImage`. It needs FUSE 2; on Ubuntu 24.04 and later use the `.deb`.
3. A desktop keyring (GNOME Keyring or KWallet) keeps sign-ins and keys between starts.

**macOS (Apple silicon or Intel)**

1. Open the `.dmg` for your Mac (`mac-arm64` for M1 and later, `mac-x64` for Intel) and drag ResearchBase to *Applications*.
2. Open it once. macOS refuses it because it is not signed by a registered Apple developer: choose *System Settings › Privacy & Security › Open Anyway*, and confirm.
3. If macOS says the application "is damaged", do not go around it: download it again and compare the checksum.

**What was tried where.** The release's packages are built by GitHub's machines, each on its own system, and a chosen set of window tests runs against each there before the release is made. The unpacked Windows program ran the whole window suite on Windows 11, and the Linux package a chosen set in WSL 2. **The author has run the Windows installer by hand; nobody has installed by hand on a Linux desktop or a Mac yet.** Every step, with what to do when something differs, and how to upgrade and uninstall: [docs/INSTALL.md](docs/INSTALL.md).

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
- **Groups:** see [Create a research group](#create-a-research-group). Each member chooses what is kept on their computer and can ask *Why is it here?*. Work goes on offline; when two people changed the same thing, both are kept and you decide.
- **Backups:** encrypted copies to a folder of your choice; a reminder after 14 days without one.

![The Library](site/img/light-library.png)

## Create a research group

A group shares projects, papers, PDFs, shared notes, discussions, wiki pages, ideas and reading sessions. Your own library, private notes and reading status stay yours. There are two ways, and both can be used side by side.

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
| [The whole walkthrough](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-walkthrough.mp4) | 52:31 | All twenty-one videos in one file, with a chapter for each. |
| [ResearchBase in three minutes](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-00-overview.mp4) | 2:42 | What ResearchBase is, where your papers live, and a first look at each area: the library, the reader, projects, the graph, the wiki, ideas, Discover, groups, Settings and Help. |
| [The first start](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-01-first-start.mp4) | 1:13 | What ResearchBase asks when it starts the first time, starting on your own without an account, the example project, the first steps, where your library is kept, and the first backup. Installing it is described in INSTALL.md. |
| [Bring in papers](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-02-import.mp4) | 2:48 | Import PDF files and a whole folder, import references from a BibTeX file, see what happens to a file that is not a PDF and to a paper you already have, and where DOI lookup and Zotero fit in. |
| [Check what was read](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-03-details.mp4) | 2:02 | After an import, compare what ResearchBase read from each PDF with the paper, correct it in one table, and save it as checked. Then a paper’s details, citation key and reading status. |
| [Reading and marking](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-04-reading.mp4) | 2:48 | Open a paper, mark passages by kind, write notes beside them, erase marks and undo or redo each step, bring back a mark erased earlier, find words, zoom, read in focus, and read in three passes with the reading guide. |
| [Citations and export](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-05-citations.mp4) | 1:40 | Copy a \cite command, export BibTeX or BibLaTeX for LaTeX, other formats for other programs, a portable archive and a report. |
| [Finding new papers](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-06-discover.mp4) | 1:38 | Discover looks for papers you do not have yet: around papers of yours, or by words. You see what would be sent before the first request. In this video one search by words goes to the real scholarly services. |
| [Graphs](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-07-graphs.mp4) | 1:49 | The graph of your library: which papers cite each other, what the links mean, layouts, filters, the list view for the keyboard and screen readers, and a graph of the papers you selected. Drawn from your library on this computer; nothing is sent. |
| [Wiki and ideas](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-08-wiki-ideas.mp4) | 1:54 | Small linked wiki pages for concepts, methods and meetings; links to other pages and to papers; and research ideas on a board, open problems, and a comparison of papers. |
| [AI, if you want it](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-09-ai.mp4) | 1:46 | AI is off until you turn it on. Where content may go, choosing a model (one on your computer, your institution’s, or a cloud service with your own key), what the check says when no model answers, seeing each request before it is sent. AI applications such as Claude Desktop have a video of their own. No model runs in this video: nothing is shown answering. |
| [Working as a group](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-10-group-work.mp4) | 2:51 | Share a paper and its PDF with your group, open it on another member’s computer, choose what each computer keeps, and keep working when the group’s server cannot be reached. The group’s server runs on this computer for the video. |
| [Every setting, section by section](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-11-settings.mp4) | 3:29 | A tour of Settings: your name, theme and density, the colours and kinds of marks, AI and where content may go, sharing papers with AI applications on this computer, Zotero and OneDrive, the scholarly services and their keys, backups, diagnostics, and About. |
| [Backups, restoring, and moving to a new computer](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-12-backups.mp4) | 2:38 | Make a backup, keep encrypted copies in another place with their key apart, restore a backup, and bring the whole library to a new computer. In the video the “other place” is a folder on the same disk, which ResearchBase warns about. |
| [Run a group: the administrator’s tasks](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-13-group-admin.mp4) | 4:41 | For the person who sets up the group: prepare its server with the wizard, create the group, invite a member, approve them with the check code they read out, give roles, make a project and allow files in it, and end someone’s access. The server runs on this computer for the video, not at Cloudflare. |
| [When something goes wrong](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-14-recovery.mp4) | 1:44 | Getting back what was deleted, taking the wrong PDF off a paper, what a damaged backup looks like and what to do, and where to look for help. One backup in this video was damaged on purpose. |
| [Claude Desktop, ChatGPT desktop and your papers](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-15-ai-applications.mp4) | 2:45 | Let an AI application on this computer, such as Claude Desktop or ChatGPT desktop, read the papers you choose: setting each one up, sharing papers from the library, testing the connection, and seeing what was read. No AI application runs in this video, and nothing is shown answering. |
| [A group’s files in your own shared storage](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-16-shared-storage.mp4) | 2:37 | A group server that keeps the group’s files in a folder your group already shares, through Google Drive, OneDrive, Dropbox or SharePoint: what the set-up asks, what is kept there and how, and a file shared by one member and saved by another. In this video the folder is an ordinary folder, and no storage provider takes part. |
| [What this computer keeps, and why a paper is here](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-17-keep-and-why.mp4) | 1:43 | Each computer chooses what it keeps of a group: for the whole group, a project, a folder or one paper, from every file offline to nothing at all. Why is it here? says which setting decides for a paper, and lets you change it. Nobody else is affected. |
| [Joining a group from your computer](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-18-joining.mp4) | 1:27 | For a member: join a group with the invitation you were sent, read the check code to the person who invited you, and find the group’s projects in your library once you are approved. Also: adding your groups on another computer of yours. |
| [A group in Google Drive, OneDrive or SharePoint](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-19-folder-group.mp4) | 4:52 | Make a group in a folder that Google Drive, OneDrive or SharePoint keeps on your computer: no server, no account with us. Keep the recovery code, invite someone, read them the check code, approve them, and add another computer of your own. In this video a small program stands in for the provider’s application: nothing goes to Google or Microsoft. |
| [Working in a group in a shared folder](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.6/tutorial-20-folder-group-work.mp4) | 3:27 | In a group in Google Drive, OneDrive or SharePoint: share a PDF, choose what your computer keeps, read offline, settle a page two people changed at once, give people roles, and keep backups. In this video a small program stands in for the provider’s application: nothing goes to Google or Microsoft. |

Twenty were recorded on 2026-12-30 and 2026-12-31 (UTC) from a packaged test build of this version, made from a clean copy of a development commit, so *Settings › About* in them names version 1.0.0-rc.6 and that commit, not this release's. *Claude Desktop, ChatGPT desktop and your papers* is rc.5's video, recorded on 2026-12-28 from rc.4's build: nothing it shows has changed since. In the two videos on groups in a shared folder, a small program stands in for the provider's application, and nothing goes to Google or Microsoft. The walkthrough joins all twenty-one.

## What was tested

- **Windows:** the whole window suite on the packaged application of this version, on Windows 11, on 2026-12-30: 192 tests passed, none failed, and 45 were skipped (measurements, tests only for the unpacked build or earlier builds, the Linux sandbox test, tests that use stand-ins for the scholarly services or OneDrive, which a packaged build does not take, Zotero's, which do not run while a Zotero of this computer holds their port, and ones for printing or system keys). It was built, in the release's own steps, from a clean copy of the development commit that set this version's number; and a chosen set of window tests runs on GitHub's Windows machine against the very files of the release. Three files of the application changed after that run: the eraser's handling of the scroll bar (below), the wording of a message when this computer cannot keep a group's keys, and *Exchange now* in a shared-folder group telling its result at once. The whole suite was not run again after them. The chosen window tests, which include the scroll bar with the eraser and the groups in a shared folder, passed against the release's own files on all four systems.
- **Linux:** the packages are built on GitHub's Ubuntu machine, each unpacked and compared file by file with what was tested, and a chosen set of window tests runs against them there, with Chromium's sandbox on and with GNOME Keyring started and checked before any test, so that a test that needs a keyring fails instead of being skipped (B-96, below). For this version the packages were also built on Ubuntu 22.04 in WSL from a clean copy and compared file by file, and 74 window tests passed there, none failed, 13 were skipped. That run, too, came before the three changes named under Windows. WSL has no keyring, so the tests that need one, those of groups in a shared folder among them, did not run there: on Linux they run on GitHub's Ubuntu machine only. Not on a Linux desktop by hand.
- **macOS:** built on GitHub's Apple silicon and Intel machines, where the same checks and the chosen window tests run. **Not installed on a Mac by hand.**
- **Groups in a shared folder:** three computers' worth of ResearchBase on one machine, each with its own data folder and its own synchronized folder, kept in step by a stand-in that delays, repeats, cuts short and renames deliveries the way synchronizing applications do: create, join as a member and as a reader, share a PDF, read offline, private and shared notes, one page changed on two computers while offline, a restricted project the reader cannot see, a removal and a restored backup, and every folder and data folder searched afterwards for anything readable. This test is part of the Windows packaged suite above, and uses no real provider.
- **By hand, on Windows, after the release:** the author installed this version with the Windows installer, and created a group in a shared Google Drive folder on one Windows computer and joined it from a second. OneDrive, SharePoint and network shares were not tried by hand, and nothing was tried by hand on a Mac or Linux.
- **Only with stand-ins, not with the real services:** Zotero, the scholarly services, AI models, Claude Desktop and ChatGPT desktop, OneDrive, SharePoint, Cloudflare and sign-in providers; Google Drive only as the point above says. A group was tried with several ResearchBase windows and a server on one computer, not on two computers over a network.
- Whether ChatGPT desktop accepts a local server at all was not confirmed; Codex documents it.

[docs/CHANGELOG.md](docs/CHANGELOG.md) says what changed.

## Known limitations

- **Not signed.** Windows and macOS warn before the first start; the steps above say what to choose. Compare the checksum first.
- **Installed by hand on Windows only:** the author installed this version with the Windows installer; nobody has installed it by hand on a Mac or a Linux desktop, and upgrading from rc.5 and uninstalling were not tried by hand. The automatic tests on GitHub's machines start the packaged program from its folder; they do not install it.
- **B-96, a keyring on Linux.** Before rc.5, no automatic run showed on Linux that group sign-ins and keys are kept between starts by a desktop keyring: on GitHub's Ubuntu machine the keyring the tests started could not be used, and the two group tests that need one were skipped. Since rc.5 the runs start GNOME Keyring there and check that it keeps a secret before any test, and those tests must pass rather than skip; the release is made only from a run in which they passed. A keyring on a Linux desktop (GNOME Keyring or KWallet) was not tried by hand. Without a keyring ResearchBase works, but it keeps sign-ins and keys only until it closes: a sign-in or an AI key is asked for again after a restart, and joining a group without a sign-in provider is refused, as are creating, joining and recovering a group in a shared folder.
- **A Mac may ask about the keychain** when one unsigned build replaces another: macOS can ask whether the new program may read what the old one kept, before the first window. This was not seen on a Mac; it is what unsigned programs may meet. Allow it only for a ResearchBase whose checksum you compared.
- **macOS: the eraser and a scroll bar over the page.** When the annotation eraser is on, dragging a scroll bar that macOS draws over the PDF page (the usual setting with a trackpad) may not scroll, and the press may erase a mark under it (⌘Z brings it back). Switch to the *Select* tool (`Esc`) before dragging the bar, or scroll with the trackpad, wheel or keys. Separately, an automated test of dragging the scroll bar failed at times on GitHub's Apple silicon machine. Its cause is still being investigated, and neither has been checked on a Mac by hand yet.
- **Real services were not tried:** Zotero, the scholarly services, AI models, Claude Desktop and ChatGPT desktop, OneDrive, SharePoint, Dropbox, Cloudflare and sign-in providers were tried only with stand-ins. Google Drive was tried by hand only for a group in a shared folder, on Windows. Whether ChatGPT desktop accepts a local server is not confirmed.
- **A group on a server was tried on one computer** (several windows and a server), not on two computers over a network.
- **Groups in a shared folder were tried by hand only with Google Drive, between two Windows computers: the author created a group on one and joined it from the other.** OneDrive, SharePoint, other synchronized folders and network shares were tried only with stand-ins (an ordinary folder, or a program that copies files the way a provider's application does, with three computers' worth of ResearchBase on one machine). No group in a shared folder was tried by hand on a Mac or Linux, or with more than two computers.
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
