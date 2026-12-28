import { defineConfig } from '@playwright/test';

// Run 2 section 5: interactive walkthrough of the prototype with screenshots, in a fresh, isolated browser
// context (no profile of the owner is used). Not part of `npm run verify`; run with
// `npx playwright test -c playwright.walkthrough.config.ts`. Screenshots and the observation log go to
// test-results/walkthrough/ (ignored).
export default defineConfig({
  testDir: './tests/walkthrough',
  timeout: 300_000,
  expect: { timeout: 5_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4173', channel: 'msedge', viewport: { width: 1440, height: 900 }, actionTimeout: 10_000 },
  webServer: { command: 'npm run preview', url: 'http://127.0.0.1:4173', reuseExistingServer: true, timeout: 60_000 },
});
