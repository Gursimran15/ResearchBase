import path from 'node:path';
import { defineConfig, type Plugin } from 'vitest/config';

/** The server's own tests once more, word for word, on Cloudflare's emulated D1 and R2 (docs/V02_PLAN.md, E10). */
const here = import.meta.dirname;
const stores: Plugin = {
  name: 'hosted-stores',
  enforce: 'pre',
  resolveId(id, from) {
    if (!from?.endsWith('.test.ts')) return null;
    const m = /^\.\/node\/(sqliteDb|fileBlobs)$/.exec(id);
    return m ? path.join(here, 'src', 'testing', 'hosted', `${m[1]}.ts`) : null;
  },
};
export default defineConfig({
  plugins: [stores],
  test: {
    globals: true, testTimeout: 120_000, hookTimeout: 120_000, setupFiles: ['src/testing/hosted/setup.ts'],
    // Each file runs its own emulator, heavy on memory: with one per core, a busy computer made tests that take a minute
    // alone run past two (2026-12-22). Three at a time keeps the times near those of one alone.
    maxWorkers: 3,
    include: ['src/hosted/*.hosted.ts', ...['records', 'recordRoutes', 'sharedRecords', 'workspaces', 'sessions', 'fileRoutes', 'keySignIn'].map((n) => `src/${n}.test.ts`)],
  },
});
