# ResearchBase

**Read, understand and connect your research.** Organize papers, annotate PDFs, see how they connect, and read together with your research group. Your library stays on your own computer, and you share only what you choose.

[![Version 1.0.0-rc.7, a release candidate](https://img.shields.io/badge/version-1.0.0--rc.7-4c6a92)](https://github.com/Gursimran15/ResearchBase/releases)
[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-4c6a92)](LICENSE)
![Windows · macOS · Linux](https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-4c6a92)

**[Download](#download)** · **[Website](https://gursimran15.github.io/ResearchBase/)** · **[Guides](https://gursimran15.github.io/ResearchBase/docs/)** · **[Videos](https://gursimran15.github.io/ResearchBase/tutorials.html)** · **[Report a problem](https://github.com/Gursimran15/ResearchBase/issues/new)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/img/reader-dark.webp">
  <img src="site/img/reader-light.webp" width="1600" alt="A paper open in ResearchBase: highlights of three kinds in the text, a note beside a passage, and the paper's notes listed on the right.">
</picture>

> **1.0.0-rc.7 is being prepared.** Until [its release page](https://github.com/Gursimran15/ResearchBase/releases/tag/v1.0.0-rc.7) exists, the latest release is [1.0.0-rc.6](https://github.com/Gursimran15/ResearchBase/releases/tag/v1.0.0-rc.6), and the download links below do not work yet. The website's guides and videos appear with the release; until then the guides are in [docs](docs/).

ResearchBase is free and open source. It works without an account, a network or AI, and sends nothing unless you ask ([privacy](docs/PRIVACY.md)).

**This is a release candidate.** It is tested automatically on Windows, macOS and Linux, but this version has not yet been tried by hand, and no version has been tried by hand on a Mac. Keep copies of your papers elsewhere too. [Known limitations](docs/RELEASE_STATUS.md#known-limitations).

## Download

| System | Download | At the first start |
|---|---|---|
| **Windows** 10 or 11 (tried on 11) | [**Installer**](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/ResearchBase-1.0.0-rc.7-windows-x64-setup.exe) · [ZIP](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/ResearchBase-1.0.0-rc.7-windows-x64.zip) | Windows warns that the publisher is unknown: *More info › Run anyway* |
| **macOS** 13 or later, Apple silicon | [**Disk image**](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/ResearchBase-1.0.0-rc.7-mac-arm64.dmg) | macOS refuses it at first: *System Settings › Privacy & Security › Open Anyway* |
| **macOS** 13 or later, Intel | [**Disk image**](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/ResearchBase-1.0.0-rc.7-mac-x64.dmg) | as above |
| **Ubuntu, Debian** and related | [**.deb package**](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/ResearchBase-1.0.0-rc.7-linux-amd64.deb) | `sudo apt install ./ResearchBase-1.0.0-rc.7-linux-amd64.deb`, then open it from the applications menu |
| **Other Linux** | [**AppImage**](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage) | Make it executable, then open it (needs FUSE 2) |

The packages are not code-signed by Apple or Microsoft yet, which is why the warnings appear. Before you go past one, you can check the file against [`SHA256SUMS.txt`](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/SHA256SUMS.txt). Step-by-step instructions for each system, updating and uninstalling: **[Install and update](docs/INSTALL.md)**. Coming from 1.0.0-rc.6 or earlier? Install this version once over it, [by hand](docs/INSTALL.md#by-hand-and-once-from-100-rc6-and-earlier); later versions install from within the app (*Help › Check for updates*).

## Getting started

1. At the first start, choose *Continue locally*. Keep your library out of folders that OneDrive, Dropbox or similar services synchronize; use backups for copies.
2. To look around first, choose *Look at an example* on Home. It adds four invented papers with notes, and *Remove the example* takes them away.
3. Bring in your papers with *Import*: PDFs, a folder, BibTeX or RIS files, a DOI or an arXiv ID, or your [Zotero](docs/ZOTERO.md) library.
4. Double-click a paper to read it, highlight passages and write notes.
5. *Help* in the left bar has the guides and guided tours; `Ctrl+K` finds any action, setting or paper.

More in the [quick start](docs/USER_QUICKSTART.md) and the [user guide](docs/USER_GUIDE.md).

## What it does

- **Keep a library that is yours:** import papers, check their details, find duplicates, and organize them in projects, folders and tags. Search the full text and your notes.
- **Read with purpose:** highlight passages by kind (question, claim, evidence, assumption), keep notes beside them, and follow a guided three-pass reading.
- **See how papers connect:** a citation graph of your papers, and *Discover* to find related papers in public scholarly services when you search.
- **Keep what you learn:** linked wiki pages, research ideas and comparison tables.
- **Cite without retyping:** BibTeX, BibLaTeX and other formats, with keys that stay the same.
- **Use AI only if you want to:** it is off until you turn it on. You choose the model, one on your own computer included, and can see each request before it is sent.
- **Stay safe:** backups with encrypted copies in a second place, and signed updates that make a backup first.

## Working with a group

Share projects, papers, notes, discussions and wiki pages with your group. Your own library and private notes stay yours, and work goes on offline. There are two ways:

- **In a folder you already share** (Google Drive, OneDrive, SharePoint or a network folder): no server to run. [A group in a shared folder](docs/SHARED_FOLDER_GROUPS.md).
- **Through a group server** that your group sets up, for an access log and stricter rules. [Running a group](docs/GROUP_ADMIN_GUIDE.md).

## Videos

Short narrated videos, with captions, recorded from the application with invented data: **[watch them on the website](https://gursimran15.github.io/ResearchBase/tutorials.html)**, or start with [ResearchBase in three minutes](https://github.com/Gursimran15/ResearchBase/releases/download/v1.0.0-rc.7/tutorial-00-overview.mp4). Each guide on the website shows its videos after its text.

## Guides

| | |
|---|---|
| Getting started | [Quick start](docs/USER_QUICKSTART.md) · [Install and update](docs/INSTALL.md) |
| Everyday use | [User guide](docs/USER_GUIDE.md) · [Zotero](docs/ZOTERO.md) · [Backups](docs/BACKUP_AND_RECOVERY.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) |
| Groups | [Shared folder](docs/SHARED_FOLDER_GROUPS.md) · [Group server](docs/GROUP_ADMIN_GUIDE.md) · [Hosting a server](docs/SELF_HOSTING.md) · [Cloudflare](docs/CLOUDFLARE_SETUP.md) · [Microsoft](docs/MICROSOFT_SETUP.md) |
| Trust | [Privacy](docs/PRIVACY.md) · [Security](docs/SECURITY.md) · [What was tested](docs/RELEASE_STATUS.md) · [Release notes](docs/CHANGELOG.md) |

## Help and problems

- Something not working? Look in [Troubleshooting](docs/TROUBLESHOOTING.md) first.
- **[Report a problem or ask a question](https://github.com/Gursimran15/ResearchBase/issues/new)** on GitHub. Say what you did, what you expected and what happened, and give the version from *Settings › About*. Please leave out your papers, notes and names.
- **A security problem:** don't open an issue. Report it privately with *Security › Report a vulnerability* on this repository ([how](docs/SECURITY.md)).

## For developers

Building, testing and contributing: [DEVELOPMENT.md](docs/DEVELOPMENT.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence and credits

Apache License 2.0: [LICENSE](LICENSE), [NOTICE](NOTICE). Other people's components keep their own licences ([DEPENDENCIES.md](docs/DEPENDENCIES.md)). Inspired by [Paperbraid](https://github.com/HongyuHe/Paperbraid) and [Scholaris](https://scholaris.study/); no code or assets are copied from either. ResearchBase was written with an AI model, Claude Opus 5.5, and reviewed by a separate Claude Fable 5.2 instance.
