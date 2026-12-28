import { defineConfig } from 'vitest/config';

// Measurements that are not part of `npm test` (TC-PERF-02): `npm run perf`.
export default defineConfig({ test: { environment: 'node', globals: true, include: ['src/perf/**/*.perf.ts'], testTimeout: 600_000 } });
