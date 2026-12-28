import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { codeHash, fingerprint } from '@researchbase/domain/keyAccounts';
import { formatInvitation, invitationLink, parseInvitation } from '@researchbase/domain/policy/membership';
import { Gateway, type FetchLike } from '../../core/src/net/gateway';
import { APP_MIGRATIONS, migrate } from '../../core/src/db/migrations';
import { openDatabase } from '../../core/src/db/sqlite';
import { Groups, type GroupsHost } from '../../core/src/service/groups';
import { LocalCore } from '../../core/src/service/localCore';
import { dispatch } from '../../core/src/service/rpc';
import { KEY_WAY, KEYS_UNREADABLE, type DeviceKeyHost } from '../../core/src/service/keySignIn';
import type { GatewayFor } from '../../core/src/service/signIn';
import { DeviceKeys } from '../../../apps/desktop/electron/deviceKeys';
import { answerHost, HostClient } from '../../../apps/desktop/electron/hostRequests';
import { SecretVault, type Protector } from '../../../apps/desktop/electron/secretVault';
import { openServer } from './bootstrap';
import { generateKeys, type ServerKeys } from './keys';
import { KEY_OWNER, reconcileRestored } from './ledger';
import { SCHEMA_VERSION } from './schema';
import { sha256 } from './keySignIn';
import { FileBlobs } from './node/fileBlobs';
import { SqliteDb } from './node/sqliteDb';
import { memoryRateLimiter } from './rateLimit';

/**
 * A desktop joins a group whose server has no sign-in provider (ADR 0052 §1, §2; TC-SYN-06): the core's `Groups` with
 * the main process's own key file (`deviceKeys.ts`) behind the host channel, against the server's application. Only the
 * network between the gateway and the application is replaced by a direct call.
 */
const ORIGIN = 'https://group.example.org';
const RELAY = 'https://relay.example.org';
/** Where the group's server answers after a move (ADR 0038): the same data and keys, another address. */
const MOVED = 'https://moved.example.org';
let moved: Hono | null = null;
const CREATOR_CODE = 'c'.repeat(43);
let keys: ServerKeys;
let dir: string;
let db: SqliteDb;
let app: Hono;
const seen: { origin: string; path: string }[] = [];
/** Answers lost on the way back, by path, once each. */
const lose = new Set<string>();
/** Answers a hostile server would change, by path: the JSON body as the server gave it, changed. */
const rewrite = new Map<string, (body: Record<string, unknown>) => Record<string, unknown>>();
const running: { groups: Groups; close: () => void }[] = [];

const protector: Protector = {
  available: () => true,
  encrypt: (t) => Buffer.from('k1:' + Buffer.from(t).toString('base64')),
  decrypt: (d) => {
    const s = d.toString();
    if (!s.startsWith('k1:')) throw new Error('not ours');
    return Buffer.from(s.slice(3), 'base64').toString();
  },
};

const network: FetchLike = async (url, init) => {
  const { origin, pathname } = new URL(url);
  // The relay passes every request on to the real server, which signs its proof for its own address.
  if (origin !== ORIGIN && origin !== RELAY && origin !== MOVED) return fetch(url, init as RequestInit);
  seen.push({ origin, path: pathname });
  if (origin === MOVED && !moved) throw new TypeError('nothing answers there yet');
  const answer = await (origin === MOVED ? moved! : app).request(`${origin === MOVED ? MOVED : ORIGIN}${pathname}`, { method: init.method, headers: init.headers, ...(init.body ? { body: init.body as Uint8Array<ArrayBuffer> } : {}) });
  if (lose.delete(pathname)) throw new TypeError('the connection was cut');
  const change = rewrite.get(pathname);
  if (change && answer.ok) return new Response(JSON.stringify(change((await answer.json()) as Record<string, unknown>)), { status: answer.status, headers: answer.headers });
  return answer;
};
const gateway: GatewayFor = (routes) => new Gateway({
  routes, policy: (c) => (c.startsWith('group:') ? { routes: new Set(['sync'] as const) } : null), personalPolicy: () => ({ routes: new Set(['sync', 'identity'] as const) }), offline: () => false, log: () => {},
  fetch: network,
});

/** The main process's keys, reached as the core reaches them: asynchronously, refusals with their code. */
function hostOf(k: DeviceKeys): DeviceKeyHost {
  // Through the two processes' own channel, as the desktop does (review R4-W5S2-07): each question becomes a message,
  // main answers it, and a refusal arrives with its code only.
  const client: HostClient = new HostClient((m) => {
    void answerHost(m, { secrets: { get: () => null, set: () => {}, delete: () => {} }, openBrowser: async () => false, chooseFolder: async () => null, log: () => {}, keys: k })
      .then((a) => { client.take(JSON.parse(JSON.stringify(a))); });
  });
  return client.deviceKey;
}

/** One person's ResearchBase: its data folder, its key folder beside it. */
async function desktop(who: string, keyDir = path.join(dir, `keys-${who}`), vault?: SecretVault) {
  const root = path.join(dir, `data-${who}`);
  fs.mkdirSync(root, { recursive: true });
  const appDb = openDatabase(path.join(root, 'app.db'));
  await migrate(appDb, APP_MIGRATIONS);
  const secrets = new Map<string, string>();
  const host: GroupsHost = {
    gateway, deviceName: `${who} computer`, log: () => {},
    secrets: vault
      ? { get: async (k) => vault.get(k), set: async (k, v) => { vault.set(k, v); }, delete: async (k) => { vault.delete(k); } }
      : { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
    openBrowser: async () => { throw new Error('no browser is opened for a key'); },
    deviceKey: hostOf(new DeviceKeys(keyDir, protector, () => {})),
  };
  const groups = Groups.start(appDb, root, host);
  groups.setSchedule({ frequency: 'manual', minutes: 15 });
  const d = { groups, close: () => { groups.close(); appDb.close(); }, keyDir };
  running.push(d);
  await groups.opened;
  return d;
}

beforeAll(async () => {
  keys = (await generateKeys()).keys;
});
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-key-join-'));
  db = new SqliteDb(path.join(dir, 'server.sqlite'));
  seen.length = 0;
  lose.clear();
  rewrite.clear();
  moved = null;
  app = (
    await openServer({
      db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now: () => new Date().toISOString(), origin: ORIGIN,
      signIn: { provider: false, key: true }, creatorCodeHash: await codeHash(sha256, CREATOR_CODE),
      limiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    })
  ).app;
});
afterEach(() => {
  for (const d of running.splice(0)) d.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** The organiser's group, made with the creator's code, and an invitation to it. */
async function lab() {
  const ada = await desktop('ada');
  const made = await ada.groups.create(ORIGIN, 'Synthetic lab', KEY_WAY, { creatorCode: CREATOR_CODE, personName: 'Ada' });
  expect(made).toMatchObject({ state: 'open', key: true });
  const { invitation } = await ada.groups.invite(made.workspaceId, { role: 'researcher', days: 7, email: null });
  return { ada, workspaceId: made.workspaceId, invitation };
}

describe('joining a group with this computer’s key (ADR 0052)', () => {
  it('looks, joins with a name, is pending with a check code, and is approved only with that code', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    expect(await ben.groups.look(l.invitation)).toEqual({ origin: ORIGIN, providers: [], key: true });
    const joined = await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    expect(joined).toMatchObject({ workspaceId: l.workspaceId, state: 'pending', key: true });
    const code = await ben.groups.checkCode(l.workspaceId);
    expect(code).toMatch(/^\d{4}-\d{4}-\d{4}-\d{4}$/);
    // The organiser sees a key member, ready to be approved.
    const admin = await l.ada.groups.admin(l.workspaceId);
    const pending = admin.members.find((m) => m.status === 'pending')!;
    // With the name the computer gave, for the approver (review R4-W5S2-04).
    expect(pending).toMatchObject({ name: 'Ben', kind: 'key', checkReady: true, device: 'ben computer' });
    await expect(l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: pending.id, checkCode: '0000-0000-0000-0000' })).rejects.toThrow(/not the check code/);
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: pending.id, checkCode: code! });
    await ben.groups.now();
    expect(ben.groups.forShow.groups.find((g) => g.workspaceId === l.workspaceId)?.state).toBe('open');
    // No browser was opened, and the key never left the key folder unencrypted.
    expect(fs.readFileSync(path.join(ben.keyDir, 'device-keys.bin'), 'utf8')).toMatch(/^k1:/);
  });

  it('a key owner set back to pending by a restore without the ledger sees the check code again, and is approved with it (review R4-W5S2-06)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const benId = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')!.id;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: benId, checkCode: (await ben.groups.checkCode(l.workspaceId))! });
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'set-role', memberId: benId, role: 'owner' });
    await ben.groups.now();
    const shown = () => ben.groups.forShow.groups.find((g) => g.workspaceId === l.workspaceId)!;
    expect(shown().state).toBe('open');
    // The server's administrator restores a backup without the ledger and names Ada's key: the restore's own step.
    const adaKey = new DeviceKeys(l.ada.keyDir, protector, () => {}).publicKey(keys.publicKey)!;
    const at = new Date().toISOString();
    expect(await reconcileRestored(db, { owners: [`${KEY_OWNER}${await fingerprint(sha256, adaKey)}`] }, { now: at, backupAt: at, schema: SCHEMA_VERSION })).toMatchObject({ toConfirm: 1 });
    for (const p of [l.ada, ben]) await p.groups.signInAgain(ORIGIN, KEY_WAY);
    await ben.groups.now();
    // Ben's computer was a member here; the server lists him as waiting, and his screen shows the code to read out.
    expect(shown()).toMatchObject({ state: 'pending', key: true });
    const code = await ben.groups.checkCode(l.workspaceId);
    expect(code).toMatch(/^\d{4}-\d{4}-\d{4}-\d{4}$/);
    expect((await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.id === benId)).toMatchObject({ status: 'pending', role: 'owner', checkReady: true });
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: benId, checkCode: code! });
    await ben.groups.now();
    expect(shown().state).toBe('open');
  });

  it('a hostile server that names the membership by other identifiers changes neither the check code nor what this computer keeps (ADR 0052 row 2, review R4-W5S2-07)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    const joined = await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const code = await ben.groups.checkCode(l.workspaceId);
    const memberId = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')!.id;
    // From now on the server lists Ben's membership under Ada's member and calls the group by another name.
    const ada = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ada')!.id;
    rewrite.set('/v1/workspaces', (b) => ({ workspaces: (b.workspaces as Record<string, unknown>[]).map((w) => ({ ...w, memberId: ada, name: 'Other lab' })) }));
    await ben.groups.now();
    expect(await ben.groups.checkCode(l.workspaceId)).toBe(code);
    expect(ben.groups.forShow.groups).toEqual([expect.objectContaining({ workspaceId: joined.workspaceId, name: 'Synthetic lab' })]);
    // Approved with the code it showed, under the member it joined as, it opens.
    rewrite.clear();
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId, checkCode: code! });
    await ben.groups.now();
    expect(ben.groups.forShow.groups.find((g) => g.workspaceId === l.workspaceId)?.state).toBe('open');
  });

  it('no method of the core’s channel to the window returns this computer’s private key or a check value (ADR 0052 row 6, review R4-W5S2-07)', async () => {
    const l = await lab();
    // Ben's whole core, as the window reaches it: every call through the dispatcher of the window's channel.
    const keyDir = path.join(dir, 'keys-ben-core');
    const core = await LocalCore.open({
      dataDir: path.join(dir, 'data-ben-core'), network: { fetch: network },
      host: { secrets: { get: async () => null, set: async () => {}, delete: async () => {} }, openBrowser: async () => false, deviceKey: hostOf(new DeviceKeys(keyDir, protector, () => {})) },
    });
    running.push({ groups: undefined as unknown as Groups, close: () => core.close() });
    const answers: string[] = [];
    let id = 0;
    const call = async (method: string, ...args: unknown[]) => {
      const r = await dispatch(core, { t: 'call', id: ++id, method, args });
      answers.push(JSON.stringify(r));
      if (!r || !r.ok) throw new Error(`${method}: ${JSON.stringify(r)}`);
      return r.value as never;
    };
    await call('groupKeysUnreadable');
    await call('groupLook', l.invitation);
    const joined: { workspaceId: string } = await call('groupJoinWithKey', l.invitation, 'Ben');
    const code: string = await call('groupCheckCode', joined.workspaceId);
    await call('groupList');
    await call('groupWays', ORIGIN);
    const ben = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')!;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: ben.id, checkCode: code });
    await call('groupExchange');
    await call('groupList');
    await call('groupAdmin', joined.workspaceId);
    await call('groupComputers', ORIGIN).catch(() => undefined);
    // What the key file holds, read before the key goes with the group.
    const file = JSON.parse(protector.decrypt(fs.readFileSync(path.join(keyDir, 'device-keys.bin')))) as { keys: Record<string, { privateKey: string; values: Record<string, { value: string }> }> };
    const secrets = Object.values(file.keys).flatMap((k) => [k.privateKey, ...Object.values(k.values).map((v) => v.value)]);
    expect(secrets.length).toBeGreaterThanOrEqual(2);
    await call('groupRemove', joined.workspaceId, true);
    expect(answers.length).toBeGreaterThan(10);
    const said = answers.join('\n');
    for (const secret of secrets) {
      const bytes = Buffer.from(secret, 'base64url');
      for (const form of [secret, bytes.toString('base64'), bytes.toString('hex')]) expect(said).not.toContain(form.slice(0, 32));
    }
  });

  it('a damaged vault of sign-ins does not stop joining and signing in with the key (ADR 0052 row 8, review R4-W5S2-07)', async () => {
    const l = await lab();
    // The vault of rc.2 in the key's own folder, its file damaged: the person signs in again where it held sessions.
    const keyDir = path.join(dir, 'keys-ben');
    fs.mkdirSync(keyDir, { recursive: true });
    const file = path.join(keyDir, 'secrets.json');
    fs.writeFileSync(file, '{"server-session:https://grou');
    const ben = await desktop('ben', keyDir, new SecretVault(file, protector, () => {}));
    const joined = await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    // The vault was used: it holds the session now, in a file written whole again.
    expect(Object.keys((JSON.parse(fs.readFileSync(file, 'utf8')) as { items: object }).items)).toContain(`server-session:${ORIGIN}`);
    const code = await ben.groups.checkCode(l.workspaceId);
    const id = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')!.id;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: id, checkCode: code! });
    await ben.groups.now();
    expect(ben.groups.forShow.groups.find((g) => g.workspaceId === joined.workspaceId)?.state).toBe('open');
    // Damaged again while signed in: the next sign-in is with the key, without a browser.
    fs.writeFileSync(file, 'not json at all');
    await ben.groups.signInAgain(ORIGIN, KEY_WAY);
    await ben.groups.now();
    expect(ben.groups.forShow.groups.find((g) => g.workspaceId === joined.workspaceId)?.state).toBe('open');
  });

  it('a group moved to another address is added there with the kept key, as the same member (TC-SYN-06, ADR 0052 §2, review R4-W5S2-07)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const memberId = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')!.id;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId, checkCode: (await ben.groups.checkCode(l.workspaceId))! });
    await ben.groups.now();
    const publicKey = new DeviceKeys(ben.keyDir, protector, () => {}).publicKey(keys.publicKey);
    // The administrator moves the server: its data and keys answer at a new address.
    moved = (await openServer({
      db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now: () => new Date().toISOString(), origin: MOVED, signIn: { provider: false, key: true },
      limiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
    })).app;
    // Ben follows it as the guide says: the copy removed here, the key kept, the group added at its new address.
    await ben.groups.remove(l.workspaceId);
    expect(await ben.groups.attach(MOVED, KEY_WAY)).toEqual(['Synthetic lab']);
    await ben.groups.now();
    expect(ben.groups.forShow.groups).toEqual([expect.objectContaining({ workspaceId: l.workspaceId, origin: MOVED, state: 'open', key: true })]);
    // The same key, so the same member: no second Ben, and nobody to approve again.
    expect(new DeviceKeys(ben.keyDir, protector, () => {}).publicKey(keys.publicKey)).toBe(publicKey);
    expect((await l.ada.groups.admin(l.workspaceId)).members.filter((m) => m.name === 'Ben')).toEqual([expect.objectContaining({ id: memberId, status: 'active' })]);
  });

  it('the wizard asks whether this computer can keep its key before the folder dialog, not at Create the group (review R4-3-06)', async () => {
    const asked: string[] = [];
    const open = async (who: string, deviceKey?: ReturnType<typeof hostOf>) => {
      const core = await LocalCore.open({
        dataDir: path.join(dir, `data-${who}-wizard`), network: { fetch: network },
        host: { secrets: { get: async () => null, set: async () => {}, delete: async () => {} }, openBrowser: async () => false, chooseFolder: async (purpose) => { asked.push(purpose); return null; }, ...(deviceKey ? { deviceKey } : {}) },
      });
      running.push({ groups: undefined as unknown as Groups, close: () => core.close() });
      return core;
    };
    const prepare = { kind: 'cloudflare' as const, name: 'reading-group', storageGb: 9 };
    const without = await open('ada', hostOf(new DeviceKeys(path.join(dir, 'keys-ada-wizard'), { ...protector, available: () => false }, () => {})));
    await expect(without.serverPrepare(prepare)).rejects.toThrow(/The group’s first owner will be this computer, by a key it keeps with .*, and that is not available here\. Set it up, or prepare the server on a computer where it is\. Nothing was prepared\./);
    const old = await open('ben');
    await expect(old.serverPrepare(prepare)).rejects.toThrow(/cannot create a group with this computer’s own key\. Update ResearchBase/);
    expect(asked).toEqual([]);
    // Where the key can be kept, it goes on to the next check (this test installation holds no server files).
    const able = await open('cleo', hostOf(new DeviceKeys(path.join(dir, 'keys-cleo-wizard'), protector, () => {})));
    await expect(able.serverPrepare(prepare)).rejects.toThrow(/does not hold the server’s files/);
  });

  it('the wizard’s pinned key: a server that cannot prove it gets no creator’s code; the right one makes the group (ADR 0052 §1, R4-W5S2’s note for R4-3)', async () => {
    const ada = await desktop('ada');
    const other = (await generateKeys()).keys.publicKey;
    seen.length = 0;
    await expect(ada.groups.create(ORIGIN, 'Synthetic lab', KEY_WAY, { creatorCode: CREATOR_CODE, personName: 'Ada', serverKey: other })).rejects.toThrow();
    // Nothing carried the code: no session was asked for, and the server-key route was not taken as the key.
    expect(seen.map((x) => x.path)).not.toContain('/v1/session');
    expect(ada.groups.forShow.groups).toEqual([]);
    // With the key the server holds, the same code makes the group: it was not spent.
    const made = await ada.groups.create(ORIGIN, 'Synthetic lab', KEY_WAY, { creatorCode: CREATOR_CODE, personName: 'Ada', serverKey: keys.publicKey });
    expect(made).toMatchObject({ state: 'open', key: true });
  });

  it('a refused redemption shows no check code (ADR 0052 row 2, review R4-W5S2-07)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    // The same invitation again, from another computer: refused, and that computer has no group and no code.
    const cyd = await desktop('cyd');
    await expect(cyd.groups.join(l.invitation, KEY_WAY, 'Cyd')).rejects.toThrow();
    expect(cyd.groups.forShow.groups).toEqual([]);
    expect(await cyd.groups.checkCode(l.workspaceId)).toBeNull();
  });

  it('a join whose answer was lost is done again with the same value, and its code still matches (ADR52R-07, ADR52S-02)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    lose.add('/v1/session');
    await expect(ben.groups.join(l.invitation, KEY_WAY, 'Ben')).rejects.toThrow();
    const joined = await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    expect(joined.state).toBe('pending');
    const code = await ben.groups.checkCode(l.workspaceId);
    const pending = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.status === 'pending')!;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: pending.id, checkCode: code! });
  });

  it('a computer that has an account there joins a second group by redeeming, with its own commitment (ADR52S-03)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const second = await l.ada.groups.create(ORIGIN, 'Second lab', KEY_WAY);
    const { invitation } = await l.ada.groups.invite(second.workspaceId, { role: 'viewer', days: 1, email: null });
    seen.length = 0;
    const joined = await ben.groups.join(invitation, KEY_WAY, 'Ben');
    expect(joined).toMatchObject({ workspaceId: second.workspaceId, state: 'pending', key: true });
    expect(seen.map((s) => s.path)).toContain('/v1/invitations/redeem');
    const code = await ben.groups.checkCode(second.workspaceId);
    const pending = (await l.ada.groups.admin(second.workspaceId)).members.find((m) => m.status === 'pending')!;
    await l.ada.groups.changeAdmin(second.workspaceId, { do: 'approve', memberId: pending.id, checkCode: code! });
    // The two memberships have two codes.
    expect(code).not.toBe(await ben.groups.checkCode(l.workspaceId));
  });

  it('the invitation is a link; its percent-encoded form and its text join too, and a link naming another address is refused before anything is sent (ADR 0052 §2, review R4-W5S2-02)', async () => {
    const l = await lab();
    expect(l.invitation.startsWith(`${ORIGIN}/join#rbi1.`)).toBe(true);
    // The link's address swapped, the invitation inside it unchanged.
    const swapped = l.invitation.replace(ORIGIN, RELAY);
    const ben = await desktop('ben');
    seen.length = 0;
    await expect(ben.groups.look(swapped)).rejects.toThrow(/names another server than the invitation inside it/);
    await expect(ben.groups.join(swapped, KEY_WAY, 'Ben')).rejects.toThrow(/names another server/);
    expect(seen).toEqual([]);
    expect(await ben.groups.look(encodeURIComponent(l.invitation))).toMatchObject({ origin: ORIGIN, key: true });
    expect(await ben.groups.join(encodeURIComponent(l.invitation), KEY_WAY, 'Ben')).toMatchObject({ workspaceId: l.workspaceId, state: 'pending' });
    // The text, as an older ResearchBase gave it, is still taken.
    const cyd = await desktop('cyd');
    const second = await l.ada.groups.invite(l.workspaceId, { role: 'viewer', days: 1, email: null });
    expect(await cyd.groups.join(formatInvitation(parseInvitation(second.invitation)!), KEY_WAY, 'Cyd')).toMatchObject({ state: 'pending' });
  });

  it('a relaying server gets no request carrying a key or a signature, and the person is told (ADR52R-04)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    // The invitation, made again as a whole link that names the relay in place of the server.
    const relayed = invitationLink({ ...parseInvitation(l.invitation)!, origin: RELAY });
    expect(relayed.startsWith(`${RELAY}/join#rbi1.`)).toBe(true);
    await expect(ben.groups.join(relayed, KEY_WAY, 'Ben')).rejects.toThrow(/did not prove/);
    expect(seen.filter((s) => s.origin === RELAY).map((s) => s.path)).not.toContain('/v1/session');
    expect(seen.filter((s) => s.origin === RELAY).map((s) => s.path)).not.toContain('/v1/invitations/redeem');
  });

  it('removing the group’s copy keeps the key: adding it again is the same member (ADR52R-02)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    const joined = await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    await ben.groups.remove(joined.workspaceId);
    expect(ben.groups.forShow.groups).toHaveLength(0);
    expect(await ben.groups.attach(ORIGIN, KEY_WAY)).toEqual(['Synthetic lab']);
    const members = (await l.ada.groups.admin(l.workspaceId)).members;
    expect(members.filter((m) => m.name === 'Ben')).toHaveLength(1);
    // And its check code is still the same, from the value kept beside the key.
    expect(await ben.groups.checkCode(l.workspaceId)).toMatch(/^\d{4}-/);
  });

  it('a copy of the key folder used elsewhere: this computer is signed out and told, and its next sign-in says when (ADR52S-01)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    const joined = await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const pending = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.status === 'pending')!;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: pending.id, checkCode: (await ben.groups.checkCode(l.workspaceId))! });
    await ben.groups.now();
    // The copy, with the session identifier beside the key, adds the group on another computer.
    const copyDir = path.join(dir, 'keys-copy');
    fs.cpSync(ben.keyDir, copyDir, { recursive: true });
    const copy = await desktop('copy', copyDir);
    await copy.groups.attach(ORIGIN, KEY_WAY);
    await copy.groups.now();
    // Ben's computer: its session renewed or not, it is signed out once its access ends; force that with a sign-in check.
    await ben.groups.signInAgain(ORIGIN, KEY_WAY);
    expect(ben.groups.forShow.groups.find((g) => g.workspaceId === joined.workspaceId)?.usedElsewhere).toMatchObject({ deviceName: 'copy computer' });
    // The approver still sees the computer Ben joined from, not the copy (review R4-W5S2-08; the renaming itself: keySignIn.test.ts W5S1-08).
    expect((await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')).toMatchObject({ device: 'ben computer' });
  });

  it('an owner made again by a recovery code: a new computer, once; the same code again is done; another computer is refused (ADR 0052 §3)', async () => {
    const l = await lab();
    // Ada's computer is lost. The administrator sets a recovery for the group and starts the server again.
    const RECOVERY = 'a-recovery-code-of-the-administrator';
    app = (
      await openServer({
        db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now: () => new Date().toISOString(), origin: ORIGIN,
        signIn: { provider: false, key: true }, creatorCodeHash: await codeHash(sha256, CREATOR_CODE), ownerRecovery: { hash: await codeHash(sha256, RECOVERY), workspaceId: l.workspaceId },
        limiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
      })
    ).app;
    const cyd = await desktop('cyd');
    // Its answer is lost once: the same code again is the same membership, not a second.
    lose.add('/v1/session');
    await expect(cyd.groups.recover(ORIGIN, RECOVERY, 'Cyd')).rejects.toThrow();
    const back = await cyd.groups.recover(ORIGIN, RECOVERY, 'Cyd');
    expect(back).toMatchObject({ workspaceId: l.workspaceId, state: 'open', key: true });
    const members = (await cyd.groups.admin(l.workspaceId)).members;
    expect(members.filter((m) => m.name === 'Cyd')).toEqual([expect.objectContaining({ role: 'owner', status: 'active' })]);
    // Cyd, as an owner, sees Ada and can approve others; another computer with the same code is refused.
    expect(members.some((m) => m.name === 'Ada')).toBe(true);
    const dan = await desktop('dan');
    await expect(dan.groups.recover(ORIGIN, RECOVERY, 'Dan')).rejects.toThrow(/already used/);
    // A code that is not the one set is refused, and makes nothing.
    const eve = await desktop('eve');
    await expect(eve.groups.recover(ORIGIN, 'not-the-recovery-code-at-all', 'Eve')).rejects.toThrow();
    expect((await cyd.groups.admin(l.workspaceId)).members.filter((m) => m.name === 'Dan' || m.name === 'Eve')).toEqual([]);
  });

  it('keys that cannot be read here: the groups are named, nothing is made or sent until the person starts again; then a new invitation and recovery work (review R4-W5S2-01)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const first = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')!;
    expect(await ben.groups.keysUnreadable()).toBeNull();
    // Both copies of the key file from another account of this computer.
    fs.writeFileSync(path.join(ben.keyDir, 'device-keys.bin'), 'k2:another account');
    fs.writeFileSync(path.join(ben.keyDir, 'device-keys.bin.prev'), 'k2:another account');
    expect(await ben.groups.keysUnreadable()).toEqual({ groups: ['Synthetic lab'], reason: 'unreadable' });
    const { invitation } = await l.ada.groups.invite(l.workspaceId, { role: 'researcher', days: 7, email: null });
    const RECOVERY = 'a-recovery-code-of-the-administrator';
    app = (
      await openServer({
        db, blobs: new FileBlobs(path.join(dir, 'files')), keys, now: () => new Date().toISOString(), origin: ORIGIN,
        signIn: { provider: false, key: true }, creatorCodeHash: await codeHash(sha256, CREATOR_CODE), ownerRecovery: { hash: await codeHash(sha256, RECOVERY), workspaceId: l.workspaceId },
        limiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }), redeemLimiter: memoryRateLimiter({ limit: 1_000, windowMs: 600_000 }),
      })
    ).app;
    seen.length = 0;
    await expect(ben.groups.join(invitation, KEY_WAY, 'Ben')).rejects.toThrow(KEYS_UNREADABLE);
    await expect(ben.groups.recover(ORIGIN, RECOVERY, 'Ben')).rejects.toThrow(KEYS_UNREADABLE);
    await expect(ben.groups.create(ORIGIN, 'Another lab', KEY_WAY)).rejects.toThrow(KEYS_UNREADABLE);
    // Nothing reached the server carrying a key, a commitment or a code.
    expect(seen.filter((x) => /session|redeem|reveal/.test(x.path))).toEqual([]);
    expect(fs.readFileSync(path.join(ben.keyDir, 'device-keys.bin'), 'utf8')).toBe('k2:another account');
    // The person chooses to start again: the files are set aside, not deleted.
    await ben.groups.startKeysAgain();
    expect(await ben.groups.keysUnreadable()).toBeNull();
    expect(fs.readdirSync(ben.keyDir).filter((f) => f.includes('.unreadable-')).map((f) => fs.readFileSync(path.join(ben.keyDir, f), 'utf8'))).toEqual(expect.arrayContaining(['k2:another account', 'k2:another account']));
    // Recovery works with the new key: an owner of that group, as a new member.
    const back = await ben.groups.recover(ORIGIN, RECOVERY, 'Ben');
    expect(back).toMatchObject({ workspaceId: l.workspaceId, key: true });
    // The earlier, pending membership is ended in the background; its exchange is over before this one.
    await ben.groups.now();
    const owner = (await l.ada.groups.admin(l.workspaceId)).members.filter((m) => m.name === 'Ben' && m.role === 'owner');
    expect(owner).toHaveLength(1);
    expect(owner[0]!.id).not.toBe(first.id);
  });

  it('after starting again, a new invitation makes a new pending member with a check code, approved with it (review R4-W5S2-01)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    fs.writeFileSync(path.join(ben.keyDir, 'device-keys.bin'), 'k2:damaged');
    fs.writeFileSync(path.join(ben.keyDir, 'device-keys.bin.prev'), 'k2:damaged');
    // A key that can be read is never set aside this way.
    const cyd = await desktop('cyd');
    await expect(cyd.groups.startKeysAgain()).rejects.toThrow();
    await ben.groups.startKeysAgain();
    await ben.groups.remove(l.workspaceId);
    const { invitation } = await l.ada.groups.invite(l.workspaceId, { role: 'researcher', days: 7, email: null });
    const joined = await ben.groups.join(invitation, KEY_WAY, 'Ben again');
    expect(joined).toMatchObject({ workspaceId: l.workspaceId, state: 'pending', key: true });
    const code = await ben.groups.checkCode(l.workspaceId);
    expect(code).toMatch(/^\d{4}-\d{4}-\d{4}-\d{4}$/);
    // Two requests now wait: the first, of the key that cannot be read, and this one.
    const waiting = (await l.ada.groups.admin(l.workspaceId)).members.filter((m) => m.status === 'pending');
    expect(waiting.map((m) => m.name).sort()).toEqual(['Ben', 'Ben again']);
    const pending = waiting.find((m) => m.name === 'Ben again')!;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: pending.id, checkCode: code! });
    await ben.groups.now();
    expect(ben.groups.forShow.groups.find((g) => g.workspaceId === l.workspaceId)?.state).toBe('open');
  });

  it('a member removed by an owner removes the copy with the key; a new invitation then makes a new member (review R4-W5S2-03)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const first = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')!;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: first.id, checkCode: (await ben.groups.checkCode(l.workspaceId))! });
    await ben.groups.now();
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'remove-member', memberId: first.id });
    await ben.groups.now();
    // A group not joined with the key cannot take it along; the key of this one can.
    const serverKey = keys.publicKey;
    const k = new DeviceKeys(ben.keyDir, protector, () => {});
    expect(k.publicKey(serverKey)).not.toBeNull();
    await ben.groups.remove(l.workspaceId, { forgetKey: true });
    expect(ben.groups.forShow.groups).toEqual([]);
    expect(k.publicKey(serverKey)).toBeNull();
    expect(k.lastSession(serverKey)).toBeNull();
    const { invitation } = await l.ada.groups.invite(l.workspaceId, { role: 'researcher', days: 7, email: null });
    const joined = await ben.groups.join(invitation, KEY_WAY, 'Ben');
    expect(joined.state).toBe('pending');
    const again = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.status === 'pending')!;
    expect(again.id).not.toBe(first.id);
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: again.id, checkCode: (await ben.groups.checkCode(l.workspaceId))! });
    await ben.groups.now();
    expect(ben.groups.forShow.groups.find((g) => g.workspaceId === l.workspaceId)?.state).toBe('open');
  });

  it('the key goes only with the last group that uses it, and only from a group joined with it (review R4-W5S2-03)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const second = await l.ada.groups.create(ORIGIN, 'Second lab', KEY_WAY);
    await ben.groups.join((await l.ada.groups.invite(second.workspaceId, { role: 'viewer', days: 1, email: null })).invitation, KEY_WAY, 'Ben');
    await expect(ben.groups.remove(l.workspaceId, { forgetKey: true })).rejects.toThrow(/Another group on this computer uses the same key/);
    expect(ben.groups.forShow.groups).toHaveLength(2);
    await ben.groups.remove(l.workspaceId);
    await ben.groups.remove(second.workspaceId, { forgetKey: true });
    expect(new DeviceKeys(ben.keyDir, protector, () => {}).publicKey(keys.publicKey)).toBeNull();
  });

  it('keys kept here while the system’s protection is locked: said as that, with no offer to start again, and they work once it is back (review R4-W5S2b-01)', async () => {
    const l = await lab();
    const ben = await desktop('ben');
    await ben.groups.join(l.invitation, KEY_WAY, 'Ben');
    const names = fs.readdirSync(ben.keyDir).sort();
    const before = names.map((f) => fs.readFileSync(path.join(ben.keyDir, f)));
    const host = (ben.groups as unknown as { host: GroupsHost }).host;
    const kept = host.deviceKey;
    host.deviceKey = hostOf(new DeviceKeys(ben.keyDir, { available: () => false, encrypt: () => { throw new Error('no protection'); }, decrypt: () => { throw new Error('no protection'); } }, () => {}));
    expect(await ben.groups.keysUnreadable()).toEqual({ groups: ['Synthetic lab'], reason: 'no-protection', message: expect.stringMatching(/not available now.*Nothing was changed\.$/) });
    await expect(ben.groups.startKeysAgain()).rejects.toThrow();
    expect(fs.readdirSync(ben.keyDir).sort()).toEqual(names);
    expect(names.map((f) => fs.readFileSync(path.join(ben.keyDir, f)))).toEqual(before);
    // The protection back: nothing to say, and the same key still has its group.
    host.deviceKey = kept;
    expect(await ben.groups.keysUnreadable()).toBeNull();
    const code = await ben.groups.checkCode(l.workspaceId);
    const id = (await l.ada.groups.admin(l.workspaceId)).members.find((m) => m.name === 'Ben')!.id;
    await l.ada.groups.changeAdmin(l.workspaceId, { do: 'approve', memberId: id, checkCode: code! });
    await ben.groups.signInAgain(ORIGIN, KEY_WAY);
    await ben.groups.now();
    expect(ben.groups.forShow.groups.find((g) => g.workspaceId === l.workspaceId)?.state).toBe('open');
  });

  it('without the operating system’s protection the key is not offered, and joining with it is refused', async () => {
    const l = await lab();
    const off = await desktop('off');
    (off.groups as unknown as { host: GroupsHost }).host.deviceKey = hostOf(new DeviceKeys(path.join(dir, 'keys-off'), { ...protector, available: () => false }, () => {}));
    // Looking says why, so a server without a provider is no dead end without a reason (review R4-W5S2-05).
    expect(await off.groups.look(l.invitation)).toEqual({ origin: ORIGIN, providers: [], key: false, keyProblem: expect.stringMatching(/cannot keep a key for the group safely/) });
    await expect(off.groups.join(l.invitation, KEY_WAY, 'Off')).rejects.toThrow(/cannot keep a key for the group safely/);
    expect(fs.existsSync(path.join(dir, 'keys-off'))).toBe(false);
    // Keys this computer cannot read: the way out is named.
    (off.groups as unknown as { host: GroupsHost }).host.deviceKey = { ...hostOf(new DeviceKeys(path.join(dir, 'keys-off'), protector, () => {})), readable: async () => false };
    expect(await off.groups.look(l.invitation)).toMatchObject({ key: false, keyProblem: expect.stringMatching(/Start again with a new key/) });
    // A host without a key at all, as an earlier version of the main process.
    (off.groups as unknown as { host: GroupsHost }).host.deviceKey = undefined;
    expect(await off.groups.look(l.invitation)).toMatchObject({ key: false, keyProblem: expect.stringMatching(/^This version of ResearchBase cannot join/) });
    expect(fs.existsSync(path.join(dir, 'keys-off'))).toBe(false);
  });
});
