/// <reference types="node" />
import { defineConfig } from '@playwright/test';

// Tests of the real desktop application (owner condition 9 of D-49). Development build by default; RB_PACKAGED=1
// runs the same tests against the packaged test build (release/test).
export default defineConfig({
  testDir: './tests/electron',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results/electron',
  use: { actionTimeout: 15_000, trace: 'off' },
});
