import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { Gateway, type FetchLike } from '../../../core/src/net/gateway';
import { APP_MIGRATIONS, migrate } from '../../../core/src/db/migrations';
import { openDatabase } from '../../../core/src/db/sqlite';
import { Groups, type GroupsHost } from '../../../core/src/service/groups';
import { KEY_WAY } from '../../../core/src/service/keySignIn';
import { PreparedServers } from '../../../core/src/service/serverFolder';
import type { GatewayFor } from '../../../core/src/service/signIn';
import { DeviceKeys } from '../../../../apps/desktop/electron/deviceKeys';
import { answerHost, HostClient } from '../../../../apps/desktop/electron/hostRequests';
import type { Protector } from '../../../../apps/desktop/electron/secretVault';

/**
 * What the administrator's wizard deploys, started in Cloudflare's own runtime on this computer (TC-HOST-05; review
 * R4-3-02): the bundled worker (`dist/worker.mjs`, built first), with the bindings, variables and compatibility date
 * that `deploy.mjs` writes into `wrangler.jsonc`, and the three secrets of a folder `PreparedServers` prepared. A desktop
 * core then creates the group as the wizard's *Create the group* does: with its computer's key, the creator's code, and
 * the server key pinned from the folder. Nothing reaches Cloudflare.
 */
const ORIGIN = 'https://reading-group.example-account.workers.dev';
const serverDir = path.resolve(import.meta.dirname, '..', '..');
const bundle = path.join(serverDir, 'dist', 'worker.mjs');

type Deploy = {
  readSettings(dir: string): { name: string; storageQuotaBytes: number; compatibilityDate: string };
  readSecrets(dir: string): Record<string, string>;
  wranglerConfig(s: unknown, state: Record<string, unknown>): string;
};

let root: string;
let mf: Miniflare | undefined;
const said: string[] = [];
const running: Array<() => void> = [];

const protector: Protector = {
  available: () => true,
  encrypt: (t) => Buffer.from('k1:' + Buffer.from(t).toString('base64')),
  decrypt: (d) => {
    const s = d.toString();
    if (!s.startsWith('k1:')) throw new Error('not ours');
    return Buffer.from(s.slice(3), 'base64').toString();
  },
};

/** Prepares a folder as the wizard does, from this build's server files. */
async function prepared() {
  const files = path.join(root, 'installation');
  fs.mkdirSync(path.join(files, 'cloudflare'), { recursive: true });
  for (const f of ['worker.mjs', 'THIRD_PARTY_NOTICES.txt']) fs.copyFileSync(path.join(serverDir, 'dist', f), path.join(files, f));
  for (const f of ['deploy.mjs', 'package.json', 'package-lock.json', 'README.txt']) fs.copyFileSync(path.join(serverDir, 'cloudflare', f), path.join(files, 'cloudflare', f));
  const place = path.join(root, 'servers');
  fs.mkdirSync(place);
  const vault = new Map<string, string>();
  const preps = new PreparedServers({ get: async (k) => vault.get(k) ?? null, set: async (k, v) => { vault.set(k, v); } }, { files, dataDir: path.join(root, 'library'), appVersion: 'test', home: os.homedir(), chooseFolder: async () => place });
  const s = (await preps.prepare({ kind: 'cloudflare', name: 'reading-group', storageGb: 9 }))!;
  return { preps, s, code: (await preps.code(s.id)).code };
}

/** Starts the folder's worker as `wrangler deploy` would run it, with these secrets. */
async function start(folder: string, secrets: Record<string, string>) {
  await mf?.dispose();
  said.length = 0;
  const d = (await import(pathToFileURL(path.join(folder, 'deploy.mjs')).href)) as Deploy;
  const text = d.wranglerConfig(d.readSettings(folder), { databaseId: '0b1c2d3e-0000-4000-8000-000000000001', bucket: 'reading-group-files', origin: ORIGIN });
  const config = JSON.parse(text.split('\n').slice(1).join('\n')) as {
    main: string; compatibility_date: string; vars: Record<string, string>;
    d1_databases: Array<{ binding: string }>; r2_buckets: Array<{ binding: string }>;
  };
  mf = new Miniflare(convertV4MiniflareOptions({
    cf: false, telemetry: { enabled: false }, resourcePersistencePath: path.join(root, 'cloudflare'), handleStructuredLogs: (l) => { said.push(l.message); },
    modules: true, script: fs.readFileSync(path.join(folder, config.main), 'utf8'), compatibilityDate: config.compatibility_date,
    d1Databases: config.d1_databases.map((x) => x.binding), r2Buckets: config.r2_buckets.map((x) => x.binding), unsafeTriggerHandlers: true,
    bindings: { ...config.vars, ...secrets },
  }));
  await mf.ready;
}

/** The network between the desktop's gateway and the emulated worker. */
const network: FetchLike = async (url, init) => {
  const { origin } = new URL(url);
  if (origin !== ORIGIN) throw new TypeError(`nothing answers at ${origin} here`);
  const r = await mf!.dispatchFetch(url, {
    method: init.method,
    headers: { ...(init.headers as Record<string, string>), 'cf-connecting-ip': '192.0.2.1' },
    ...(init.body ? { body: init.body as Uint8Array } : {}),
  });
  const body = r.status === 204 || r.status === 304 ? null : await r.arrayBuffer();
  return new Response(body, { status: r.status, headers: Object.fromEntries(r.headers) });
};
const gateway: GatewayFor = (routes) => new Gateway({
  routes, policy: (c) => (c.startsWith('group:') ? { routes: new Set(['sync'] as const) } : null), personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {},
  fetch: network,
});

/** The administrator's ResearchBase, with its computer's key behind the host channel as the desktop has it. */
async function desktop() {
  const data = path.join(root, 'data');
  fs.mkdirSync(data, { recursive: true });
  const appDb = openDatabase(path.join(data, 'app.db'));
  await migrate(appDb, APP_MIGRATIONS);
  const keys = new DeviceKeys(path.join(root, 'keys'), protector, () => {});
  const client: HostClient = new HostClient((m) => {
    void answerHost(m, { secrets: { get: () => null, set: () => {}, delete: () => {} }, openBrowser: async () => false, chooseFolder: async () => null, log: () => {}, keys })
      .then((a) => { client.take(JSON.parse(JSON.stringify(a))); });
  });
  const secrets = new Map<string, string>();
  const host: GroupsHost = {
    gateway, deviceName: 'Ada computer', log: () => {},
    secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
    openBrowser: async () => { throw new Error('no browser is opened for a key'); },
    deviceKey: client.deviceKey,
  };
  const groups = Groups.start(appDb, data, host);
  groups.setSchedule({ frequency: 'manual', minutes: 15 });
  running.push(() => { groups.close(); appDb.close(); });
  await groups.opened;
  return groups;
}

beforeAll(() => {
  if (!fs.existsSync(bundle)) throw new Error('build the server first: npm run build -w @researchbase/server');
});
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-wizard-hosted-'));
});
afterEach(async () => {
  for (const close of running.splice(0)) close();
  await mf?.dispose();
  mf = undefined;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe('the wizard’s folder in Cloudflare’s runtime', () => {
  it('starts with its own settings and secrets, signs in by key only, and creates the group with the creator’s code and the pinned key', async () => {
    const { preps, s, code } = await prepared();
    const d = (await import(pathToFileURL(path.join(s.folder, 'deploy.mjs')).href)) as Deploy;
    await start(s.folder, d.readSecrets(s.folder));
    const health = await mf!.dispatchFetch(`${ORIGIN}/v1/health`);
    expect(health.status, `${await health.clone().text()}; said: ${said.join(' | ')}`).toBe(200);
    // Key sign-in only, as the folder's settings say: no provider is offered.
    const ways = (await (await mf!.dispatchFetch(`${ORIGIN}/v1/identity/ways`)).json()) as { signIn?: string[] };
    expect(ways.signIn).toEqual(['key']);

    const groups = await desktop();
    const made = await groups.create(ORIGIN, 'Synthetic lab', KEY_WAY, { creatorCode: code, personName: 'Ada', serverKey: (await preps.pinnedKey(s.id))! });
    expect(made).toMatchObject({ state: 'open', key: true });
    expect(groups.forShow.groups).toHaveLength(1);
  });

  it('a creator’s code hash not of its form: every request answers not-ready, and the reason is in the log only', async () => {
    const { s } = await prepared();
    const d = (await import(pathToFileURL(path.join(s.folder, 'deploy.mjs')).href)) as Deploy;
    await start(s.folder, { ...d.readSecrets(s.folder), RB_CREATOR_CODE: 'not a hash' });
    const r = await mf!.dispatchFetch(`${ORIGIN}/v1/health`);
    const body = (await r.json()) as { code?: string; message?: string };
    expect(r.status).toBe(503);
    expect(body).toEqual(expect.objectContaining({ code: 'not-ready', message: 'This group server cannot start. Ask whoever runs it to read the reason in its log.' }));
    expect(JSON.stringify(body)).not.toMatch(/RB_CREATOR_CODE/);
    expect(said.join('\n')).toMatch(/the server cannot start: .*RB_CREATOR_CODE/);
  });
});
