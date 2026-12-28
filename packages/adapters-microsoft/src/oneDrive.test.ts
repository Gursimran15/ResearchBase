import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PlaceTools } from '@researchbase/core/service/backupPlace';
import { oneDriveWith } from './oneDrive';
import { FakeGraph, someBytes } from './testing';

// The application's folder in OneDrive as a place for copies, with the stand-in for Graph. No service was asked.
const SESSION = 'cloud-session:https://login.microsoftonline.com';
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-onedrive-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const setUp = (fake = new FakeGraph()) => {
  const secrets = new Map([[SESSION, JSON.stringify({ refreshToken: 'refresh-1', account: 'ada@example.org' })]]);
  const g = fake.options();
  const tools: PlaceTools = {
    // The same gateway answers the request for a token.
    gateway: (routes) => (routes.identity ? ({ request: async () => ({ status: 200, contentType: 'application/json', headers: {}, body: new TextEncoder().encode(JSON.stringify({ token_type: 'Bearer', access_token: fake.token, expires_in: 3600, scope: 'Files.ReadWrite.AppFolder' })) }) } as never) : g.gateway(routes)),
    links: g.links, openBrowser: async () => false, registration: () => ({ clientId: '11111111-2222-3333-4444-555555555555', tenant: 'common' }),
    secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
  };
  return { fake, secrets, place: oneDriveWith(async () => undefined)(tools) };
};
const signal = new AbortController().signal;

it('a file goes to the application’s folder and comes back the same', async () => {
  const { fake, place } = setUp();
  const bytes = someBytes(11_000_000);
  fs.writeFileSync(path.join(dir, 'a'), bytes);
  const [sent, got]: [number[], number[]] = [[], []];
  const put = await place.put('copy.rbb', path.join(dir, 'a'), { signal, sent: (n) => sent.push(n) });
  expect(await place.list(signal)).toEqual([{ id: put.id, name: 'copy.rbb', size: bytes.byteLength }]);
  await place.get(put.id, path.join(dir, 'b'), { signal, got: (n) => got.push(n) });
  expect(Buffer.compare(fs.readFileSync(path.join(dir, 'b')), bytes)).toBe(0);
  expect([sent.length, got.at(-1)]).toEqual([1, bytes.byteLength]);
  await place.remove(put.id, signal);
  expect(await place.list(signal)).toEqual([]);
  const paths = fake.asked.filter((a) => a.url.startsWith('https://graph')).map((a) => decodeURIComponent(new URL(a.url).pathname));
  expect(paths.filter((p) => !/^\/v1\.0\/me\/drive\/(special\/approot$|items\/(app|id-\d+)(\/children|:\/copy\.rbb:\/createUploadSession)?$)/.test(p))).toEqual([]);
});

it('a file that is there already on this computer is not written over', async () => {
  const { fake, place } = setUp();
  const f = fake.put('x', someBytes(10));
  fs.writeFileSync(path.join(dir, 'b'), 'mine');
  await expect(place.get(f.id, path.join(dir, 'b'), { signal, got: () => undefined })).rejects.toThrow('EEXIST');
  expect(fs.readFileSync(path.join(dir, 'b'), 'utf8')).toBe('mine');
});

it('signed out, nothing is asked of Microsoft', async () => {
  const { fake, place, secrets } = setUp();
  expect(await place.signedIn()).toBe(true);
  await place.signOut();
  expect([await place.signedIn(), secrets.size]).toEqual([false, 0]);
  await expect(place.list(signal)).rejects.toMatchObject({ code: 'signed-out' });
  expect(fake.asked).toEqual([]);
  for (const kept of ['damaged', '5', '{"refreshToken":5}', '{}']) {
    secrets.set(SESSION, kept);
    expect(await place.signedIn(), kept).toBe(false);
  }
});
