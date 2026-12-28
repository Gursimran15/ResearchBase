import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codeHash } from '@researchbase/domain/keyAccounts';
import { openServer } from './bootstrap';
import { generateKeys } from './keys';
import { sha256 } from './keySignIn';
import { JOIN_SCRIPT } from './joinPage';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';

/**
 * The page an invitation link opens (ADR 0052 §2, security row 3, TC-SYN-06; review R4-W5S2-02): static, its one script
 * named by hash, nothing read or written whoever opens it, a mail scanner included.
 */
let dir: string;
let db: SqliteDb;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-join-page-'));
  db = new SqliteDb(path.join(dir, 's.sqlite'));
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
const server = async () => (await openServer({
  db, blobs: new FileBlobs(path.join(dir, 'files')), keys: (await generateKeys()).keys, origin: 'https://rb.example.org',
  signIn: { provider: false, key: true }, creatorCodeHash: await codeHash(sha256, 'a-creator-code-for-the-test-only'),
})).app;

/** Every table and its rows, to compare before and after. */
async function everything(): Promise<string> {
  const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
  const out: string[] = [];
  for (const { name } of tables) out.push(name, JSON.stringify(await db.all(`SELECT * FROM "${name}"`)));
  return out.join('\n');
}

describe('the page an invitation link opens', () => {
  it('says what to do, runs only its own script, and is served with a strict policy', async () => {
    const app = await server();
    const r = await app.request('https://rb.example.org/join');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/html; charset=utf-8/i);
    const html = await r.text();
    expect(html).toContain('Sync and storage › Join with an invitation');
    expect(html).toContain('This page cannot see your invitation');
    // One script, the one named in the policy by its hash; nothing loaded from anywhere.
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts).toEqual([JOIN_SCRIPT]);
    expect(html).not.toMatch(/<script[^>]*src=|<link |<img |<iframe|<form|https?:\/\/(?!rb\.example\.org)/);
    const hash = createHash('sha256').update(JOIN_SCRIPT).digest('base64');
    expect(r.headers.get('content-security-policy')).toBe(`default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('cache-control')).toBe('no-store');
    // The script checks the fragment, copies the link and then takes the invitation out of the address bar.
    expect(JOIN_SCRIPT).toMatch(/location\.hash/);
    expect(JOIN_SCRIPT).toMatch(/history\.replaceState\(null, '', location\.pathname\)/);
    // The link copied is the page's address without a query a mail tool may add (review R4-W5S2b-03).
    expect(JOIN_SCRIPT).toContain('var link = location.origin + location.pathname + location.hash;');
    expect(JOIN_SCRIPT).not.toContain('location.href');
    expect(JOIN_SCRIPT).not.toMatch(/fetch|XMLHttpRequest|sendBeacon|WebSocket|import\(|eval|innerHTML/);
  });

  it('GET and HEAD, with any query, change no row (security row 3)', async () => {
    const app = await server();
    const before = await everything();
    for (const method of ['GET', 'HEAD']) {
      for (const at of ['/join', '/join?x=1', '/join?invitation=researchbase-invite%2F1', '/join?utm_source=mail-scanner']) {
        const r = await app.request(`https://rb.example.org${at}`, { method });
        expect([method, at, r.status]).toEqual([method, at, 200]);
        if (method === 'HEAD') expect(await r.text()).toBe('');
      }
    }
    expect(await everything()).toBe(before);
    // Only the page: another path under it is not found, and other methods change nothing either.
    expect((await app.request('https://rb.example.org/join/x')).status).toBe(404);
    expect((await app.request('https://rb.example.org/join', { method: 'POST', body: '{}' })).status).toBe(404);
    expect(await everything()).toBe(before);
  });
});
