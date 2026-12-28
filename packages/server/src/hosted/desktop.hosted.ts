import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import type { FetchLike } from '../../../core/src/net/gateway';
import { InProcessExtractor } from '../../../core/src/pdf/inProcess';
import { LocalCore } from '../../../core/src/service/localCore';
import { syntheticPdf } from '../../../core/src/testing';
import { generateKeys } from '../keys';
import { DESKTOP_CLIENT_ID, startTestIdp, type TestIdp } from '../testing/idp';

/**
 * Two people's computers with the server as it is deployed, in Cloudflare's own runtime with its emulated D1 and R2
 * (TC-HOST-04, REQ-HOST-01): whole desktop cores, the built worker, a real sign-in. Only the address is stood in for.
 */
const ORIGIN = 'http://127.0.0.1:8787';
const RESOURCES = path.dirname(createRequire(path.resolve('../core/package.json')).resolve('pdfjs-dist/package.json'));
let [idp, mf, dir]: [TestIdp, Miniflare, string] = [null!, null!, ''];
const open: LocalCore[] = [];
const said: string[] = [];

beforeAll(async () => {
  idp = await startTestIdp();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-hosted-desktop-'));
  mf = new Miniflare(convertV4MiniflareOptions({
    cf: false, telemetry: { enabled: false }, handleStructuredLogs: (l) => { said.push(l.message); }, modules: true, compatibilityDate: '2026-12-01', d1Databases: ['DB'], r2Buckets: ['FILES'],
    script: fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'dist', 'worker.mjs'), 'utf8'),
    bindings: { RB_SERVER_PUBLIC_ORIGIN: ORIGIN, RB_SERVER_OIDC_ISSUER: idp.issuer, RB_SERVER_OIDC_CLIENT_ID: DESKTOP_CLIENT_ID, RB_WORKSPACE_CREATORS: 'ada@example.org', RB_SERVER_KEY: JSON.stringify((await generateKeys()).privateJwk) },
  }));
  await mf.ready;
});
afterAll(async () => {
  for (const c of open) c.close();
  await mf?.dispose();
  await idp.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const network: FetchLike = async (url, init) => {
  if (new URL(url).origin !== ORIGIN) return fetch(url, init as RequestInit);
  const r = await mf.dispatchFetch(url, { method: init.method, headers: { ...init.headers, 'cf-connecting-ip': '192.0.2.1' }, redirect: 'manual', ...(init.body ? { body: init.body } : {}) } as never);
  return r as unknown as Response;
};
async function person(who: string): Promise<LocalCore> {
  const mine = new Map<string, string>();
  const core = await LocalCore.open({
    dataDir: path.join(dir, who), network: { fetch: network }, extractor: new InProcessExtractor(RESOURCES),
    host: {
      secrets: { get: async (k) => mine.get(k) ?? null, set: async (k, v) => { mine.set(k, v); }, delete: async (k) => { mine.delete(k); } },
      openBrowser: async (url) => { await fetch(await idp.browse(url, who)); return true; },
    },
  });
  open.push(core);
  return core;
}

it('a group is made, joined and used from two computers, and what one may no longer see is gone there', async () => {
  const ada = await person('ada');
  const { workspaceId: ws } = await ada.groupCreate(ORIGIN, 'Synthetic lab', idp.issuer);
  await ada.groupSetSchedule({ frequency: 'manual', minutes: 15 });
  await ada.groupAdminChange(ws, { do: 'create-project', name: 'Shared', visibility: 'group' });
  const projectId = (await ada.groupAdmin(ws)).projects[0]!.id;
  await ada.groupAdminChange(ws, { do: 'file-policy', projectId, policy: 'any-audience' });
  // More papers than the server takes in one request.
  const own: string[] = [];
  for (let i = 0; i < 24; i++) {
    const { workId } = await ada.importPdf(syntheticPdf([[`Paper ${i}`, `Text ${i}.`]]), `${i}.pdf`);
    await ada.updateWork(workId, { title: `Paper ${i}` });
    own.push(workId);
  }
  const { workId: withFile } = await ada.importPdf(syntheticPdf([['First paper', 'Words of the first paper.']]), 'first.pdf');
  await ada.whenTextReady();
  await ada.updateWork(withFile, { title: 'First paper' });
  await ada.groupAddPapers(ws, [...own, withFile], projectId, null);
  await ada.groupExchange();

  const { invitation } = await ada.groupInvite(ws, { role: 'researcher', days: 1, email: 'ben@example.org' });
  const ben = await person('ben');
  await ben.groupJoin(invitation, idp.issuer);
  await ben.groupSetSchedule({ frequency: 'manual', minutes: 15 });
  await ben.groupExchange();
  const papers = (await ben.groupLibrary(ws)).papers;
  expect(papers.map((p) => p.title).sort()).toEqual([...own.map((_, i) => `Paper ${i}`), 'First paper'].sort());

  const workId = papers.find((p) => p.title === 'First paper')!.id;
  const version = ada.getSnapshot().works.find((w) => w.work.id === withFile)!.versions[0]!.version;
  expect(await ada.groupShareVersion(ws, version.id, { workId, projectId, kind: 'pdf', label: 'First paper', rights: { basis: 'own-work', licence: '', unpublished: false, institutionApproved: false }, confirmed: true })).toMatchObject({ shared: true });
  await ben.groupExchange();
  const { versions } = await ben.groupVersions(ws, workId, true);
  expect((await ben.groupText(ws, workId, versions[0]!.id)).pages[0]!.text).toContain('Words of the first paper.');
  expect(versions[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect((await (await mf.getR2Bucket('FILES')).list({ prefix: 'files/' })).objects).toHaveLength(1);

  // Ben is taken out: with the next exchange the group's papers are gone from that computer.
  const { members } = await ada.groupAdmin(ws);
  await ada.groupAdminChange(ws, { do: 'remove-member', memberId: members.find((m) => m.role === 'researcher')!.id } as never);
  await ben.groupExchange().catch(() => undefined);
  expect(await ben.groupLibrary(ws).then((l) => l.papers.length, () => 0)).toBe(0);
  expect(said.filter((l) => /cannot|error/i.test(l))).toEqual([]);
});
