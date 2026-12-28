# Contributing

Thank you for looking. ResearchBase is under the Apache License 2.0 ([LICENSE](LICENSE)); a contribution is given under the same licence.

This repository is published from the project's development repository, one release at a time. Issues are welcome: a mistake, something unclear in a guide, a paper whose details are read wrongly (describe it, or use an openly licensed one), a system where it does not start. Pull requests are read, and a change that is taken is carried into the next release by hand, with credit in the changelog.

## Start

You need Node.js 22.13 or later and Git; Python 3.10 or later for the package scan.

```sh
npm ci
npm run electron:install -w @researchbase/desktop
npm run start -w @researchbase/desktop
```

Set `RB_DATA_DIR` to an empty folder first, so that you do not work on your own library.

- What is where, commands, tests and the group server: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)

## Rules

- **No private material.** Use invented or openly licensed papers. No names of people or groups, no credentials, no paths of your computer, in code, tests, issues or screenshots.
- **Local work needs no account, network or AI.** Services stay behind interfaces that can be replaced.
- **No test asks a real service.** Use the stand-ins that are there.
- **A correction comes with a test** that fails without it. Try that once: take the correction out and see the test fail.
- **Say what you did not check.** "Implemented" and "seen working" are two things.
- A new dependency needs a reason. `npm run check:notices -w @researchbase/desktop` fails until its licence is in the list.

## Before you hand it in

```sh
npm run verify
```

The window tests (`npx playwright test -c playwright.electron.config.ts` in `apps/desktop`) measure time: run nothing beside them.

## Security problems

Not in a public issue: see [docs/SECURITY.md](docs/SECURITY.md).
