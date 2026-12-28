// @vitest-environment node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error a script without types
import { commonJsCache } from './builderCache.mjs';

// The first macOS run on GitHub stopped in electron-builder's icon tool, a CommonJS script in the cache folder under
// apps/desktop, whose package.json says "type": "module" (2026-12-28).
let root: string;
const tool = (dir: string) => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'icon-tool.js');
  fs.writeFileSync(file, "const p = require('node:path'); process.stdout.write(p.basename('a/ok'));\n");
  return file;
};
const run = (file: string) => execFileSync(process.execPath, [file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-builder-cache-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'app', type: 'module' }));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the electron-builder cache folder', () => {
  it('without its own package.json, a CommonJS tool in it fails under a "type": "module" package', () => {
    const file = tool(path.join(root, 'build', 'electron-builder', 'icons', 'bundle'));
    expect(() => run(file)).toThrow(/require is not defined in ES module scope/);
  });

  it('with it, the same tool runs, at any depth below the folder', () => {
    const cache = path.join(root, 'build', 'electron-builder');
    expect(commonJsCache(cache)).toBe(path.join(cache, 'package.json'));
    expect(run(tool(path.join(cache, 'icons', 'bundle')))).toBe('ok');
  });

  it('keeps a folder that already says commonjs, and refuses one that says otherwise or cannot be read', () => {
    const cache = path.join(root, 'cache');
    commonJsCache(cache);
    expect(() => commonJsCache(cache)).not.toThrow();
    fs.writeFileSync(path.join(cache, 'package.json'), JSON.stringify({ type: 'module' }));
    expect(() => commonJsCache(cache)).toThrow(/does not say "type": "commonjs"/);
    fs.writeFileSync(path.join(cache, 'package.json'), '{ not json');
    expect(() => commonJsCache(cache)).toThrow(/does not say/);
  });
});
