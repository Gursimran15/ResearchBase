// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error a script without types
import { noticesOf } from '../../../tools/notices.mjs';

// The tool that lists what ships must stop at whatever nobody has looked at (REQ-REL-02, TC-PKG-02, review M46-B04).
// A small repository is made for it: one bundle of each kind, two packages, and PDF.js's files as they are.
const repository = path.resolve(import.meta.dirname, '..', '..', '..');
let root: string;
const put = (file: string, text: string | Uint8Array) => { const at = path.join(root, file); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); };
const pack = (name: string, license: string, text: string | null = `Licence of ${name}`) => {
  put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', license }));
  if (text !== null) put(`node_modules/${name}/LICENSE`, text);
};
const bundle = (file: string, ...names: string[]) => { put(file, ''); put(`${file}.map`, JSON.stringify({ sources: ['../src/a.ts', ...names.map((n) => `../../node_modules/${n}/index.js`)] })); };
const desktop = () => (noticesOf(root) as { desktop: () => string }).desktop();
const server = () => (noticesOf(root) as { server: () => string }).server();

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-notices-'));
  pack('one', 'MIT');
  pack('@scope/two', 'Apache-2.0');
  bundle('apps/desktop/dist/assets/index.js', 'one');
  put('apps/desktop/dist/assets/KaTeX_Main-Regular-abc.woff2', '');
  bundle('apps/desktop/dist-electron/main.cjs', '@scope/two');
  bundle('packages/server/dist/server.mjs', 'one');
  bundle('packages/server/dist/worker.mjs', 'one');
  const fonts = path.join(repository, 'apps', 'desktop', 'electron', 'fonts');
  for (const f of fs.readdirSync(fonts)) {
    const bytes = fs.readFileSync(path.join(fonts, f));
    put(`apps/desktop/electron/fonts/${f}`, bytes);
    put(`apps/desktop/dist-electron/pdfjs/standard_fonts/${f}`, bytes);
  }
  const pdfjs = path.join(repository, 'node_modules', 'pdfjs-dist');
  for (const sub of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const f of fs.readdirSync(path.join(pdfjs, sub))) if (/^LICENSE/.test(f) && !/quickjs|liberation/i.test(f)) put(`apps/desktop/dist-electron/pdfjs/${sub}/${f}`, fs.readFileSync(path.join(pdfjs, sub, f)));
  }
  put('apps/desktop/dist-electron/pdfjs/wasm/openjpeg.wasm', '');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('the licence texts', () => {
  it('name every package that is in a bundle, with its text', () => {
    const text = desktop();
    for (const part of ['one 1.0.0 (MIT)\n\nLicence of one', '@scope/two 1.0.0 (Apache-2.0)\n\nLicence of @scope/two', 'with Reserved Font Names KaTeX_Main', 'For PDF.js: wasm/LICENSE_OPENJPEG']) expect(text).toContain(part);
    expect(server()).toContain('one 1.0.0');
  });

  it('a package that only the server for Cloudflare has is found too', () => {
    pack('three', 'ISC');
    bundle('packages/server/dist/worker.mjs', 'one', 'three');
    expect(server()).toContain('three 1.0.0 (ISC)');
  });

  it.each<[string, () => void, string]>([
    ['a licence that asks for more', () => pack('one', 'GPL-3.0'), 'one is under GPL-3.0'],
    ['a package without a licence text', () => { fs.rmSync(path.join(root, 'node_modules/one/LICENSE')); }, 'one has no licence file'],
    ['a script whose contents cannot be told', () => put('apps/desktop/dist/assets/more.js', ''), 'has no source map'],
    ['a build that is not there', () => fs.rmSync(path.join(root, 'apps/desktop/dist-electron'), { recursive: true }), 'is missing: build first'],
    ['another font in the interface', () => put('apps/desktop/dist/assets/Other-abc.woff2', ''), 'Other-abc.woff2: a font that nobody has looked at'],
    ['an interface without KaTeX’s fonts', () => fs.rmSync(path.join(root, 'apps/desktop/dist/assets/KaTeX_Main-Regular-abc.woff2')), 'no KaTeX font'],
    ['an Open Font License that moved', () => { for (const f of fs.readdirSync(path.join(root, 'apps/desktop/electron/fonts'))) if (/LICENSE|OFL/i.test(f)) put(`apps/desktop/electron/fonts/${f}`, 'Other words'); }, 'the Open Font License is no longer where it was'],
    ['a new licence text of PDF.js', () => put('apps/desktop/dist-electron/pdfjs/wasm/LICENSE_NEW', 'Free'), 'wasm/LICENSE_NEW: nobody has looked'],
    ['a changed licence text of PDF.js', () => put('apps/desktop/dist-electron/pdfjs/cmaps/LICENSE', 'Other terms'), 'cmaps/LICENSE: nobody has looked'],
    ['a licence text that is gone', () => fs.rmSync(path.join(root, 'apps/desktop/dist-electron/pdfjs/cmaps/LICENSE')), 'cmaps/LICENSE is no longer there'],
    ['a new decoder', () => put('apps/desktop/dist-electron/pdfjs/wasm/new.wasm', ''), 'wasm/new.wasm: nobody has looked'],
    ['a font that was exchanged', () => put('apps/desktop/dist-electron/pdfjs/standard_fonts/LiberationSans-Bold.ttf', 'x'), 'LiberationSans-Bold.ttf: nobody has looked'],
  ])('stops at %s', (_, change, why) => {
    change();
    expect(desktop).toThrow(why);
  });
});
