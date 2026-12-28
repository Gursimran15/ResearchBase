import { createHash, randomBytes } from 'node:crypto';
import { BlobCorruptError } from '../blobs';
import { files } from '../files';
import { migrate } from '../schema';
import { newD1, newR2, stopEmulator } from '../testing/hosted/emulator';
import { D1Db } from './d1Db';

import { R2Blobs } from './r2Blobs';
import { R2Ledger } from './r2Ledger';

// R2 under the server's two stores, where the suites that run on both hosts do not reach (ADR 0038, TC-HOST-04).
afterAll(stopEmulator);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

it('of two places that read the same access ledger only the first one writes, also at the very beginning and from one place at once', async () => {
  const bucket = await newR2();
  const [a, b] = [new R2Ledger(bucket), new R2Ledger(bucket)];
  expect([await a.read(), await b.read()]).toEqual([null, null]);
  expect([await a.write('1', null), await b.write('2', null)]).toEqual([true, false]);
  const [one, two] = [await a.read(), await b.read()];
  expect([one?.text, two?.text]).toEqual(['1', '1']);
  expect([await b.write('3', two), await a.write('4', one)]).toEqual([true, false]);
  // Two requests of one place: what the later one read does not let the earlier one write (review M45-06).
  const early = await a.read();
  await b.write('5', await b.read());
  const late = await a.read();
  expect([early?.text, late?.text]).toEqual(['3', '5']);
  expect([await a.write('from 3', early), await a.write('from 5', late)]).toEqual([false, true]);
  expect((await a.read())?.text).toBe('from 5');
});

it('a damaged object is refused, and repaired by the right bytes alone', async () => {
  const bucket = await newR2();
  const blobs = new R2Blobs(bucket);
  const [good, bad] = [new Uint8Array([1, 2, 3]), new Uint8Array([9, 9, 9])];
  const key = `u/x/0/${sha(good)}`;
  await bucket.put(`files/${key}`, bad, { sha256: sha(bad) });
  await expect(blobs.get(key, { sha256: sha(good) })).rejects.toBeInstanceOf(BlobCorruptError);
  await expect(blobs.put(key, bad, { sha256: sha(good) })).rejects.toBeInstanceOf(BlobCorruptError);
  await blobs.put(key, good, { sha256: sha(good) });
  expect(await blobs.get(key, { sha256: sha(good) })).toEqual(good);
  await expect(blobs.put(key, bad, { sha256: sha(good) })).rejects.toBeInstanceOf(BlobCorruptError);
  expect(await blobs.get(key, { sha256: sha(good) })).toEqual(good);
});

it('lists every object, however many pages there are, and none beside the files', async () => {
  const bucket = await newR2();
  const blobs = new R2Blobs(bucket);
  await bucket.put('access-ledger.json', '{}');
  const names = Array.from({ length: 1_050 }, (_, i) => `u/${i % 2 ? 'one' : 'onex'}/${String(i).padStart(4, '0')}`);
  for (let i = 0; i < names.length; i += 50) await Promise.all(names.slice(i, i + 50).map((n) => blobs.put(n, new Uint8Array([1]))));
  expect(await blobs.list('')).toEqual([...names].sort());
  expect(await blobs.list('u/one')).toHaveLength(525);
});

it('removes parts that nothing names once no database can be taken back or forth to one that does, and no others (review M45-07)', async () => {
  const db = new D1Db(await newD1());
  await migrate(db);
  const blobs = new R2Blobs(await newR2());
  const day = (n: number) => () => new Date(Date.now() + n * 24 * 60 * 60_000).toISOString();
  const [at, later] = [day(0)(), day(400)()];
  await db.batch([
    { sql: "INSERT INTO account (id, issuer, subject, created_at) VALUES ('acc', 'https://id.example', 's', ?)", params: [at] },
    { sql: "INSERT INTO workspace (id, name, created_at) VALUES ('ws', 'Lab', ?)", params: [at] },
    { sql: "INSERT INTO workspace_member (id, workspace_id, account_id, role, status, created_at) VALUES ('mem', 'ws', 'acc', 'owner', 'active', ?)", params: [at] },
    { sql: "INSERT INTO file_object (workspace_id, sha256, size, parts, part_digests, upload_id, created_at) VALUES ('ws', 'a', 1, 1, '[]', 'published', ?)", params: [at] },
    {
      sql: `INSERT INTO file_upload (id, workspace_id, member_id, work_id, version_id, project_id, sha256, size, kind, label, file_name, rights, parts, digest_state, created_at, expires_at)
            VALUES ('underway', 'ws', 'mem', 'w', 'v', 'p', 'b', 1, 'pdf', '', '', '{}', 1, '{}', ?, ?)`, params: [at, later],
    },
  ]);
  const names = ['published', 'underway', ...Array.from({ length: 35 }, (_, i) => `left${i}`)];
  const bytes = new Uint8Array([1]);
  for (const n of names) await blobs.put(`u/${n}/0/${sha(bytes)}`, bytes, { sha256: sha(bytes) });
  const clean = async (n: number) => { await files(db, blobs, day(n), { quotaBytes: 1_000 }).sweep(); return (await blobs.list('u')).map((k) => k.split('/')[1]!); };
  expect(await clean(30)).toHaveLength(37);
  // Only so many at a time.
  expect(await clean(32)).toHaveLength(7);
  expect(await clean(32)).toEqual(['published', 'underway']);
});

it('looks for such parts in at most two pages of the store, however many files there are, and comes round to all (review M46-A02)', async () => {
  const bucket = await newR2();
  let asked = 0;
  const blobs = new R2Blobs(new Proxy(bucket, { get: (t, k) => (...a: unknown[]) => { if (k === 'list') asked++; return (t as unknown as Record<PropertyKey, (...x: unknown[]) => unknown>)[k]!(...a); } }));
  const names = Array.from({ length: 2_300 }, () => `u/${randomBytes(16).toString('hex')}/0/a`);
  for (let i = 0; i < names.length; i += 50) await Promise.all(names.slice(i, i + 50).map((n) => blobs.put(n, new Uint8Array([1]))));
  const seen = new Set<string>();
  let rounds = 0;
  for (; seen.size < names.length && rounds < 200; rounds++) {
    asked = 0;
    const some = await blobs.someOlder('u', Infinity);
    expect(asked).toBeLessThanOrEqual(2);
    expect(some.length).toBeLessThanOrEqual(2_000);
    expect(new Set(some).size).toBe(some.length);
    for (const k of some) seen.add(k);
  }
  expect([...seen].sort()).toEqual([...names].sort());
  expect(rounds).toBeGreaterThan(1);
  expect(await blobs.someOlder('u', 0)).toEqual([]);
});
