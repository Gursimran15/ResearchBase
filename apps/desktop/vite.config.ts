import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const version = (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }).version;
/** The commit built, for About and reports (Run 4 W10); "+changes" when the working tree differed from it. */
const commit = (() => {
  try {
    const head = execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== '';
    return /^[0-9a-f]{7,40}$/.test(head) ? `${head}${dirty ? '+changes' : ''}` : 'unknown';
  } catch {
    return 'unknown';
  }
})();

// The simulated core and synthetic data ship only in demo, development and test
// builds. A plain production build (`npm run build`) compiles them out, so a
// shipped application can never present simulated services as real (REQ-GEN-11).
export default defineConfig(({ mode }) => {
  const demo = mode === 'demo' || mode === 'development' || mode === 'test';
  return {
    plugins: [
      react(),
      {
        // KaTeX names each font in three forms. The window needs one, and no more of them ships.
        name: 'rb-katex-fonts',
        enforce: 'pre' as const,
        transform: (code: string, id: string) => (/katex[^/]*\.css/.test(id) ? code.replace(/,\s*url\([^)]*\.(?:woff|ttf)\)\s*format\([^)]*\)/g, '') : undefined),
      },
      {
        // Built pages allow no network origin at all: the prototype makes no
        // external request, and the desktop app will route all traffic through
        // the core's gateway (D-21). Dev mode needs inline HMR scripts, so the
        // policy is injected into builds only. The application's build may fetch from its own origin (app://rb),
        // for PDF.js's character maps, fonts and WebAssembly (D-53); the demonstration's may fetch nothing.
        name: 'rb-csp',
        apply: 'build',
        transformIndexHtml: (html) =>
          html.replace(
            '<head>',
            `<head>\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src ${demo ? "'none'" : "'self'"}; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'" />`,
          ),
      },
    ],
    define: { __RB_DEMO__: JSON.stringify(demo), __RB_VERSION__: JSON.stringify(version), __RB_COMMIT__: JSON.stringify(commit) },
    base: './',
    // A font written into the style sheet would be refused by the policy above (`font-src 'self'`).
    build: { sourcemap: true, chunkSizeWarningLimit: 1500, assetsInlineLimit: (file: string) => (file.endsWith('.woff2') ? false : undefined) },
    server: { host: '127.0.0.1' },
    preview: { host: '127.0.0.1' },
    test: {
      environment: 'jsdom',
      globals: true,
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'electron/**/*.test.ts', 'tutorials/**/*.test.ts'],
      setupFiles: ['./src/test-setup.ts'],
      // The limit only ends a test that hangs. The usual five seconds are too short for the first run on a clean copy, when nothing is in the system's memory yet.
      testTimeout: 60_000,
      hookTimeout: 60_000,
    },
  };
});
