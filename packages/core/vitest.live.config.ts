import { defineConfig } from 'vitest/config';

// Checks against the real public services, run on purpose only (tools/live_discovery_check.mjs; Run 4 W3). Not part of `npm test`.
export default defineConfig({ test: { environment: 'node', globals: true, include: ['live/**/*.live.ts'], testTimeout: 180_000 } });
