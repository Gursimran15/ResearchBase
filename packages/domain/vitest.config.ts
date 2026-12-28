import { defineConfig } from 'vitest/config';

// The limit only ends a test that hangs. The usual five seconds are too short for the first run on a clean copy, when nothing is in the system's memory yet.
export default defineConfig({ test: { environment: 'node', globals: true, include: ['src/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000 } });
