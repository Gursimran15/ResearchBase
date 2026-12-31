import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Architecture rules of D-49 and ADR 0008, checked on the source: the domain is pure (no I/O, no Node, no DOM,
 * no Electron); the core uses Node but never Electron, Microsoft adapters, the interface or the demo.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(p));
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * Module specifiers of static imports and re-exports (also across lines, bare `import 'x'` and `export * from`),
 * dynamic imports and require calls (review M1-09). A statement is not followed past a semicolon or a quote, so
 * ordinary `export const x = 'a'` is not read as an import.
 */
const importsOf = (file: string) =>
  [...fs.readFileSync(file, 'utf8').matchAll(/(?:^|[;\n}])\s*(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\bfrom\s*)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)|\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)]
    .map((m) => m[1] ?? m[2] ?? m[3]!);

describe('dependency rules', () => {
  it('keeps packages/domain free of I/O, Node, DOM and Electron', () => {
    const files = sources(path.join(root, 'packages/domain/src'));
    expect(files.length).toBeGreaterThan(10);
    // Test code (test files and `testing/` folders, D-174) may use the test libraries; shipped code imports only its own
    // modules, and never test code.
    const isTestCode = (f: string) => f.endsWith('.test.ts') || f.includes(`${path.sep}testing${path.sep}`);
    for (const f of files) {
      for (const spec of importsOf(f)) {
        const allowed = spec.startsWith('.') || (isTestCode(f) && (spec === 'vitest' || spec === 'fast-check'));
        expect(allowed ? 'allowed' : spec, `${path.relative(root, f)} imports ${spec}`).toBe('allowed');
        if (!isTestCode(f)) expect(/(^|\/)testing(\/|$)/.test(spec), `${path.relative(root, f)} imports test code ${spec}`).toBe(false);
      }
      if (!f.endsWith('.test.ts')) expect(fs.readFileSync(f, 'utf8'), path.relative(root, f)).not.toMatch(/\b(process\.|window\.|globalThis\.document|localStorage)/);
    }
  });

  it('keeps packages/core free of Electron, Microsoft adapters, the interface and the demo', () => {
    const files = sources(path.join(root, 'packages/core/src'));
    for (const f of files) {
      for (const spec of importsOf(f)) {
        // The vetted third-party runtime dependencies of the core: pdfjs-dist (ADR 0008, extractor only), and the OpenID
        // client oauth4webapi (D-41), in the sign-in only and with the gateway as its fetch.
        const signIn = spec === 'oauth4webapi' && path.basename(f) === 'signIn.ts';
        const ok = signIn || spec.startsWith('.') || spec.startsWith('node:') || spec.startsWith('@researchbase/domain/') || spec === 'vitest' || /^pdfjs-dist(\/build\/pdf\.worker\.mjs)?$/.test(spec);
        expect(ok, `${path.relative(root, f)} imports ${spec}`).toBe(true);
      }
    }
  });

  it('the Microsoft adapter is joined to the rest only where a program starts, and has no network of its own (REQ-MS-03)', () => {
    const mine = 'packages/adapters-microsoft/src';
    for (const f of sources(path.join(root, mine))) {
      for (const spec of importsOf(f)) expect(/^(\.\/|node:(fs|os|path|http|crypto)$|@researchbase\/core\/|oauth4webapi$)/.test(spec) && !(spec === 'node:http' && !f.endsWith('.test.ts')), `${path.basename(f)} imports ${spec}`).toBe(true);
      if (!f.endsWith('.test.ts')) expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/(?<!async\s+)\b(fetch|WebSocket)\s*\(/);
      const text = fs.readFileSync(f, 'utf8');
      if (importsOf(f).includes('oauth4webapi')) expect(text.match(/oauth\.customFetch\]/g)?.length).toBe(text.match(/oauth\.\w+Request\(/g)?.length);
    }
    const users = ['packages/core/src', 'packages/server/src', 'packages/domain/src', 'apps/desktop/src', 'apps/desktop/electron'].flatMap((d) => sources(path.join(root, d)))
      .filter((f) => importsOf(f).some((s) => s.includes('adapters-microsoft'))).map((f) => path.relative(root, f).split(path.sep).join('/'));
    expect(users.filter((u) => !u.endsWith('.test.ts'))).toEqual(['packages/server/src/node/fileStore.ts', 'apps/desktop/electron/coreHost.ts']);
    // Of the core, the server uses the form of an encrypted file and, for its files elsewhere, the gateway; nothing that knows a library.
    // Tests on the emulator end in `.hosted.ts` (vitest.hosted.config.ts); no file that is shipped uses one.
    const shipped = sources(path.join(root, 'packages/server/src')).filter((f) => !/\.(test|hosted)\.ts$/.test(f) && !f.includes(`${path.sep}testing${path.sep}`));
    for (const f of shipped) for (const s of importsOf(f)) expect(/\.(test|hosted)$|\/testing(\/|$)/.test(s), `${path.relative(root, f)} imports ${s}`).toBe(false);
    const ofCore = shipped.flatMap((f) => importsOf(f).filter((s) => s.startsWith('@researchbase/core') || s.includes('core/src')));
    expect([...new Set(ofCore)].sort()).toEqual(['net/gateway', 'net/publicFetch', 'service/backupPlace', 'store/sealedFile'].map((m) => `@researchbase/core/${m}`));
    // One place of the server gives the gateway its network.
    for (const f of shipped) if (importsOf(f).some((s) => /net\/(gateway|publicFetch)$/.test(s))) expect(path.basename(f)).toBe('fileStore.ts');
  });

  it('sends over the network only through the gateway (SECURITY "Privacy gateway")', () => {
    const net = /^node:(http|https|http2|net|tls|dgram|dns)$|^(undici|axios|node-fetch|ws)$/;
    for (const f of sources(path.join(root, 'packages/core/src'))) {
      const rel = path.relative(root, f).split(path.sep).join('/');
      // Tests may start loopback servers to receive what the gateway sends.
      if (rel === 'packages/core/src/net/gateway.ts' || rel.endsWith('.test.ts')) continue;
      // The stand-in for Zotero answers tests and is part of nothing else.
      if (importsOf(f).some((s) => s.endsWith('fixtures/zotero'))) expect.fail(`${rel} uses the stand-in for Zotero`);
      if (rel === 'packages/core/src/fixtures/zotero.ts') continue;
      // The one listener: it waits on 127.0.0.1 for the browser to come back from a sign-in, and sends nothing.
      const listener = rel === 'packages/core/src/net/loopback.ts';
      if (listener) {
        const text = fs.readFileSync(f, 'utf8');
        expect([...text.matchAll(/\bhttp\.(\w+)/g)].map((m) => m[1])).toEqual(['createServer']);
        expect([...text.matchAll(/\.listen\(([^)]*)\)/g)].map((m) => m[1])).toEqual(["0, '127.0.0.1', ok"]);
      }
      // The pipe for an AI application on this computer (ADR 0051): a named pipe or socket, never a port; it sends nothing of itself.
      const pipe = rel === 'packages/core/src/net/pipe.ts';
      if (pipe) {
        const text = fs.readFileSync(f, 'utf8');
        expect([...text.matchAll(/\bnet\.(\w+)/g)].map((m) => m[1])).toEqual(['createServer']);
        expect([...text.matchAll(/\.listen\(([^)]*)\)/g)].map((m) => m[1])).toEqual(['pipe, ok']);
      }
      if (importsOf(f).some((s) => s.endsWith('net/pipe'))) expect(rel).toBe('packages/core/src/mcp/serving.ts');
      // *Test connection* (ADR 0057): joins the pipe that ResearchBase itself listens on, from the name the connection file
      // gives after `readConnection` checked it to be a named pipe or a socket of this computer, never a port.
      const selfTest = rel === 'packages/core/src/mcp/selfTest.ts';
      if (selfTest) {
        const text = fs.readFileSync(f, 'utf8');
        expect([...text.matchAll(/\bnet\.(\w+)\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`)).toEqual(['connect(info.pipe)']);
        expect(text).toMatch(/const info = readConnection\(text\);\s*if \(!info\)/);
      }
      // As the listener is started only by serving, the test is started only by the core (review R5-3-13).
      if (importsOf(f).some((s) => s.endsWith('mcp/selfTest') || s === './selfTest')) expect(rel).toBe('packages/core/src/service/localCore.ts');
      // The connection for PDFs, which goes to the internet only: it is the fetch of a gateway and is used by nothing else.
      const files = rel === 'packages/core/src/net/publicFetch.ts';
      if (files) expect([...fs.readFileSync(f, 'utf8').matchAll(/\b(?:https|dns)\.(\w+)/g)].map((m) => m[1]).sort()).toEqual(['lookup', 'lookup', 'request', 'request']);
      if (importsOf(f).some((s) => s.endsWith('/publicFetch'))) {
        expect(rel).toBe('packages/core/src/service/localCore.ts');
        expect(fs.readFileSync(f, 'utf8').match(/publicFetch\b(?!')/g)).toHaveLength(2);
      }
      for (const spec of importsOf(f)) expect(net.test(spec) && !(listener && /^node:(http|net)$/.test(spec)) && !((pipe || selfTest) && spec === 'node:net') && !(files && /^node:(https|net|dns)$/.test(spec)), `${rel} imports ${spec}`).toBe(false);
      // The library would use the global fetch for any request that is not given the gateway's.
      if (importsOf(f).includes('oauth4webapi')) {
        const text = fs.readFileSync(f, 'utf8');
        expect(text.match(/oauth\.customFetch\]/g)?.length, 'each request of the OpenID library goes through the gateway').toBe(text.match(/oauth\.\w+Request\(/g)?.length);
      }
      // Calls and constructions; a method definition such as pdf.js's local `async fetch({ kind, filename })` is not one.
      expect(fs.readFileSync(f, 'utf8'), rel).not.toMatch(/(?<!async\s+)\b(fetch|WebSocket|EventSource|XMLHttpRequest)\s*\(/);
    }
  });

  it('recognises the import forms it checks (self-test)', () => {
    const tmp = path.join(root, 'packages/core/src/__probe.tmp.ts');
    const q = "'";
    // Assembled from pieces so that this test's own source contains no import or require literal.
    fs.writeFileSync(
      tmp,
      [
        'imp' + 'ort a from ' + q + 'electron' + q + ';',
        'exp' + 'ort { b } from "x";',
        'const c = req' + 'uire(' + q + 'y' + q + '); const d = imp' + 'ort(' + q + 'z' + q + ');',
        'imp' + 'ort {',
        '  e,',
        '  f,',
        '} from ' + q + 'multi' + q + ';',
        'imp' + 'ort ' + q + 'bare' + q + ';',
        'exp' + 'ort * from ' + q + 'star' + q + ';',
        'imp' + 'ort type { G } from ' + q + 'typed' + q + ';',
        'exp' + 'ort const notAnImport = ' + q + 'value' + q + ';',
        '',
      ].join('\n'),
    );
    try { expect(importsOf(tmp)).toEqual(['electron', 'x', 'y', 'z', 'multi', 'bare', 'star', 'typed']); } finally { fs.rmSync(tmp); }
  });
});
