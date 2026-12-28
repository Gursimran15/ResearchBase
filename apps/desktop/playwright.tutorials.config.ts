/// <reference types="node" />
import { defineConfig } from '@playwright/test';

// The tutorial videos (docs/TUTORIAL_PRODUCTION_PLAN.md): each script records the real application, driven like the window
// tests, with narration and captions made from the same script. `npm run tutorials`; tools in tutorials/README.md.
export default defineConfig({
  testDir: './tutorials/scripts',
  testMatch: '*.tutorial.ts',
  timeout: 30 * 60_000,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results/tutorials',
  use: { actionTimeout: 15_000, trace: 'off' },
});
