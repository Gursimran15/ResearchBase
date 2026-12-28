import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The release build runs `npm run verify` on a clean copy, where `dist/` does not exist yet.
// cloudflareDeploy.test.ts starts the built `dist/server.mjs`, so verify must build the server
// before it tests it. On 2026-12-25 the clean copy of 986c72b failed here, because the order was
// the other way round and a working copy's old `dist/` had hidden it.
describe('npm run verify, from a clean copy', () => {
  it('builds the server before it runs the server tests that start the built file', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const root = JSON.parse(fs.readFileSync(path.resolve(here, '..', '..', '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    const verify = root.scripts.verify;
    expect(verify).toBeTypeOf('string');
    const steps = (verify ?? '').split('&&').map((s) => s.trim());
    const build = steps.indexOf('npm run build -w @researchbase/server');
    const test = steps.indexOf('npm run test -w @researchbase/server');
    expect(build).toBeGreaterThanOrEqual(0);
    expect(test).toBeGreaterThanOrEqual(0);
    expect(build).toBeLessThan(test);
    const deploy = fs.readFileSync(path.join(here, 'cloudflareDeploy.test.ts'), 'utf8');
    expect(deploy).toContain("path.join(serverDir, 'dist', 'server.mjs')");
  });
});
