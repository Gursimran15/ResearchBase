# Development

How ResearchBase is put together, and the commands to build and test it. You need Node.js 22.13 or later and Git; Python 3.10 or later for the package scan.

```sh
npm ci
npm run electron:install -w @researchbase/desktop   # once: Electron's own binary
npm run start -w @researchbase/desktop
```

`RB_DATA_DIR` points the application at another data folder. Set it to an empty folder while you work, so that you do not change your own library.

## How it is built

```mermaid
flowchart LR
  subgraph Device["Your computer"]
    UI["Window: React, TypeScript, PDF.js; sandboxed, no network"] -- "MessagePort brokered by main" --> Core["Core (TypeScript) in a utility process"]
    UI -- "preload API" --> Main["Electron main: windows, dialogs, OS key protection"]
    Main -- "creates and brokers" --> Core
    Core --> Ext["Extractor process: PDF parsing, no data or keys"]
    Core --> DB[("SQLite databases (node:sqlite, full-text search)")]
    Core --> Files["Files by SHA-256"]
    Core --> Out["Outbound gateway: privacy rules, request log"]
  end
  Out -. optional .-> Sync["Group server: Node or Cloudflare Workers"]
  Out -. optional .-> AI["AI provider, local or remote"]
  Out -. optional .-> Disc["OpenAlex, Crossref, arXiv"]
  Out -. optional .-> Zot["Zotero's local API"]
  Out -. optional .-> MS["OneDrive, SharePoint"]
```

- **The window** never touches files, the network or keys. It talks to the core through one validated channel.
- **The core** owns the library: storage, search, imports, synchronization with a group, AI requests. Every request that leaves the computer goes through its gateway, which applies the privacy rules and records it.
- **PDFs** are read in a process of their own, without the database, keys or network.
- **Services** (AI, discovery, Zotero, Microsoft, the group server) sit behind interfaces that can be replaced, and tests use stand-ins for each.

| Path | What is there |
|---|---|
| `apps/desktop/` | The application: the window (`src/`), Electron main and preload (`electron/`), packaging, the window tests (`tests/electron/`), the tutorial recorder (`tutorials/`) |
| `packages/domain/` | Pure rules and types shared by everything |
| `packages/core/` | The core: storage, services, the gateway, the connection for AI applications (`src/mcp/`) |
| `packages/server/` | The group server for Node and for Cloudflare, its operator's commands, its tests |
| `packages/adapters-microsoft/` | OneDrive and SharePoint, outside the core |
| `tools/` | Licence texts (`notices.mjs`), the package scan (`scan_package.py`), the Linux and macOS packaging script (`platforms/`), the tutorials' voice |
| `site/` | The website |
| `docs/` | The guides |

## Commands

From the repository root:

| Command | What it does |
|---|---|
| `npm run verify` | Every package's typecheck and tests, the production build and its check, the browser tests, the Electron bundles and the window tests (development build) |
| `npm run start -w @researchbase/desktop` | Builds and starts the application |
| `npm run package -w @researchbase/desktop` | Packages `release/release` (the release build) and `release/test` (the same, open to the window tests). Build the server first: `npm run build -w @researchbase/server` |
| `npm run installer -w @researchbase/desktop` | Makes the installer and the ZIP (Windows), the AppImage and `.deb` (Linux) or the `.dmg` and ZIP (macOS) in `release/installer`, with `SHA256SUMS.txt`, and compares each with the package file by file |
| `RB_PACKAGED=1 npx playwright test -c playwright.electron.config.ts` (in `apps/desktop`) | The window tests against the packaged test build |
| `npm run scan:package -w @researchbase/desktop` | Scans the packaged release build: nothing in it looks like a credential, a home folder path or your Git identity; no source maps or tests |
| `tools/platforms/verify-package.sh` | On Linux or macOS: all of the above from a clean copy, in a temporary folder |
| `node tools/notices.mjs` | Writes the licence texts and `docs/DEPENDENCIES.md` after a dependency changed; `npm run check:notices -w @researchbase/desktop` says whether they are up to date |
| `npm run demo:group -w @researchbase/desktop` | A group to look at on one computer: a server, a stand-in sign-in service with three invented people, and the application twice |

The window tests measure time: run nothing beside them, and one worker (`--workers=1`).

**On Linux the window tests start the program in Chromium's sandbox** (`chromiumSandbox: true` in `tests/electron/launch.ts`; Playwright would otherwise add `--no-sandbox`), and `app.spec.ts` fails if it is not sandboxed. On Ubuntu 23.10 and later, which restrict unprivileged user namespaces through AppArmor, the development build's `node_modules/electron/dist/electron` then needs a profile that allows them, as `tools/platforms/ci-linux-setup.sh` loads on GitHub's runner, or Chromium's setuid helper; the packaged `.deb` brings its own. Not tried on such a desktop.

## The group server

| Command | What it does |
|---|---|
| `npm run build -w @researchbase/server` | Bundles the server to `packages/server/dist/server.mjs` |
| `npm run test -w @researchbase/server` | Its tests, with a local OpenID provider on a free port, no network |
| `npm run test:hosted -w @researchbase/server` | The same on Cloudflare's emulator (about four minutes, no account) |
| `node packages/server/dist/server.mjs` | Starts it on `127.0.0.1:8787` (`RB_SERVER_PORT`) |

Running a server for a group: [SELF_HOSTING.md](SELF_HOSTING.md) and [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md). Its backups: `node server.mjs backup-key`, `backup`, `verify-backup` and `restore`, described in [SELF_HOSTING.md](SELF_HOSTING.md).

## Releases

`.github/workflows/release.yml` builds and tests the packages of every system on GitHub's machines. Started by hand it keeps them as the run's files; on a tag `v*` it also makes a draft prerelease with one `SHA256SUMS.txt`, which a maintainer checks and publishes. The packages are not code-signed. From 1.0.0-rc.7 the release's list of files is signed for the updater by the project's owner, with `tools/public/sign_release.mjs` and a key that never enters the repository; `node tools/public/sign_release.mjs verify --manifest FILE --signature FILE --keys packages/core/src/update/updateKeys.ts` checks a release's signature.
