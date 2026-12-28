# ResearchBase desktop application

This folder holds the ResearchBase desktop application (Electron, D-49) and its interface. The same React interface runs in two ways:

- **The desktop application** (`electron/`): the interface on the real core (`packages/core`) in a utility process. Your library is stored on this computer. What an installation cannot do is explained in place and never simulated.
- **The interactive prototype** (`src/demo/`): the interface in a browser over a *simulated* core with *synthetic, fictional* data. Nothing is uploaded, no network request is made, and AI, synchronization, Zotero, Microsoft and discovery providers are simulated. A banner says so on every screen.

The interface talks to either core only through the `CoreClient` interface (`packages/domain/src/client.ts`).

## Run the desktop application

From the repository root, after `npm install` (and `npm run electron:install -w @researchbase/desktop` once if `node_modules/electron/dist` is missing):

```powershell
npm run start -w @researchbase/desktop     # builds and starts; data in %LOCALAPPDATA%\ResearchBase
npm run package -w @researchbase/desktop   # release/release and release/test
npm run installer -w @researchbase/desktop # release/installer: installer and zip
npm run demo:group -w @researchbase/desktop # a group on one computer, to look at
npm run scan:package -w @researchbase/desktop   # what ships: no secrets, home paths or private material (TC-SEC-01)
```

## Run the prototype

Requirements: Node.js 22.13 or later (tested with Node 26.15 and npm 11.21 on Windows 11).

```powershell
cd apps/desktop
npm install          # once, at the repository root (npm workspace)
npm run dev          # http://127.0.0.1:5173 with hot reload
```

Or a built version:

```powershell
npm run build:demo   # writes dist-demo/
npm run preview      # http://127.0.0.1:4173
```

The demo state is kept in the browser's local storage. **Reset demo** in the banner restores the synthetic starting state.

## Things to try

- **Viewing as** (banner): switch between Ada (researcher, full library), Ben (new contributor, empty library on a new laptop) and Chandra (workspace owner). Each persona stands for a different person on their own device.
- **Online / Offline** (banner): simulate losing the network on the current device.
- Library → select papers → *Export* (BibTeX, BibLaTeX, TeX); *Import* → PDFs, DOI, Zotero collections.
- Open *Lattice* (Home → Continue reading): Pass 1 / Pass 2 / Pass 3 / Critical review, selection menu, region tool (`R`), *Mark as read* (`M`).
- As Ada, share a file (paper → Sources → *Share file*) with different rights; watch Sync and storage. Switch to Ben and open it.
- Sync and storage → *Try the offline conflict* steps; simulate an interrupted upload; replay a lost acknowledgement.
- As Chandra, Settings → Members and access → revoke Ben's laptop; switch to Ben and synchronize.
- `Ctrl+K` command palette, `?` keyboard shortcuts, light and dark themes in Settings → Appearance.

## Scripts

| Script | What it does |
|---|---|
| `npm run typecheck` | Strict TypeScript check |
| `npm test` | Unit and component tests (Vitest, jsdom) |
| `npm run build` | Production build of the interface **without** the simulated core |
| `npm run check:prod` | Fails if the production build contains simulated core or synthetic data |
| `npm run build:demo` | Prototype build with the simulated core |
| `npm run test:e2e` | Browser tests with Playwright in the installed Microsoft Edge (Chromium), including accessibility checks with axe |
| `npm run verify` | All of the above in order |

## Layout

```
packages/domain/src/   domain types, CoreClient and the policy modules (moved here in Run 2; shared with the core and server)
  policy/      authorization (deny by default) and AI visibility per reading mode
  sync/        selective-sync resolution, server apply rule (versions, idempotency, conflicts), revocation
  sharing/     rights-aware file-sharing decision
  biblio/      BibTeX / BibLaTeX / TeX export with stable keys
  wiki/        [[links]], backlinks, rename
apps/desktop/src/demo/  SimulatedCore, simulated AI and synthetic fixtures (demo builds only)
apps/desktop/src/ui/    shell, screens, reader, dialogs, graph, wiki
apps/desktop/tests/e2e/ Playwright journeys and screenshots
apps/desktop/tests/walkthrough/  Run 2 interactive walkthrough with screenshots (not part of verify)
```

The repository root is an npm workspace: run `npm.cmd install` once at the root, then `npm.cmd run verify` at the root runs the domain package's typecheck and tests and this folder's full verification.
