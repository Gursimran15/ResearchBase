import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { judge, judgeReversed, judgeVariant, wellShaped, type Charter } from './charter';
import { isPack, replicaState } from './state';
import { GROUP_SCOPE, keyOf, RECOVERY, type Pack, type Statement } from './types';
import { attacks, attackWith, canon, FAMILIES, forge, forgeries, history, newTally, shuffle } from './testing/arbitraries';
import { run, World } from './testing/sim';

/**
 * Properties of the model (ADR 0062 §2, §3, §5, §15) over honest histories with forged statements added: drawn field
 * by field (`forge`) and as coherent attacks of one family (`attackWith`, R6-2-09). Seeds and run counts are fixed so
 * that every failure is reproduced exactly.
 */
const RUNS = { seed: 20261229, numRuns: 150 };
const T = 300_000;
/** Per directed move and family, how many plans produced a statement (R6-2b-05); checked at the end of the file. */
const tally = newTally();
const files = fc.tuple(history, forgeries, attacks, fc.nat()).map(([cmds, fs, as, seed]) => {
  const w = run(new World(), cmds);
  const forged = forge(w, fs);
  return { w, statements: [...w.statements, ...forged, ...attackWith(w, as, [...w.statements, ...forged], tally)], seed };
});
/**
 * Honest histories, half of them ending in J3's shape (R6-2d-03), which plain histories rarely reach: a person is
 * promoted, adds a further computer, that computer admits someone, and the owner promotes them, so the grant adopts
 * a statement a device no grant lists signed.
 */
const chained = fc.tuple(history, fc.nat(9), fc.boolean()).map(([cmds, i, chain]) => {
  const w = run(new World(), cmds);
  const people = w.people();
  const p = people.length ? people[i % people.length] : undefined;
  if (chain && p) {
    w.grantAdmin(p);
    const later = w.addDevice(p);
    const x = later ? w.addPerson(later, 'member') : false;
    if (x) w.grantAdmin(x);
  }
  return { w, statements: w.statements };
});
const charterOf = (statements: readonly Statement[], foundId: string) => canon({ ...judge(statements, foundId), rules: undefined });
const requestsIn = (s: Statement): { device: string }[] => (typeof (s.body as { device?: unknown }).device === 'object' && (s.body as { device?: unknown }).device !== null ? [(s.body as { device: { device: string } }).device] : []);
/**
 * A stratum's statements with the statements whose content theirs depend on (R6-2b-07): the person an admission's
 * request names (a person's identity is its request, so a grant or a cut naming a person needs that request's
 * content, not its validity), and the invite a request names. Nothing else: what they adopt, accept, confirm or
 * follow is judged on its own standing, and leaving it out is part of what the property checks.
 */
const withNamed = (top: readonly Statement[], all: readonly Statement[]): Statement[] => {
  const byId = new Map(all.map((s) => [s.id, s]));
  const persons = top.flatMap((s) => [(s.body as { person?: unknown }).person, s.under]).filter((x): x is string => typeof x === 'string');
  const named = new Set(persons.filter((id) => byId.get(id)?.body.kind === 'add-person'));
  const firstRound = [...named].map((id) => byId.get(id)!);
  for (const s of [...top, ...firstRound]) for (const r of requestsIn(s) as { invite?: unknown }[]) if (typeof r.invite === 'string') named.add(r.invite);
  const extra = [...named].map((id) => byId.get(id)).filter((s): s is Statement => s !== undefined && !top.includes(s));
  return [...top, ...extra];
};
const outcome = (c: Charter, devices: Iterable<string>, people: Iterable<string>) => canon({
  devices: [...devices].map((d) => [d, c.devices.get(d)?.state, c.devices.get(d)?.owner, c.devices.get(d)?.protected]),
  people: [...people].map((p) => [p, c.persons.get(p)?.removed, c.persons.get(p)?.admin, c.persons.get(p)?.protected]),
});
const authorized = (c: Charter, id: string) => c.valid.has(id) || c.void.has(id);
const allKeys = (packs: readonly Pack[]) => new Set(packs.map((p) => keyOf(p.scope, p.epoch)));

describe('the charter is a function of the set of statements', () => {
  it('whatever the order they are read in', async () => {
    await fc.assert(fc.property(files, ({ w, statements, seed }) => {
      expect(charterOf(shuffle(statements, seed), w.foundId)).toEqual(charterOf(statements, w.foundId));
    }), RUNS);
  }, T);

  it('whatever duplicates the folder holds', async () => {
    await fc.assert(fc.property(files, ({ w, statements, seed }) => {
      const again = shuffle(statements, seed).slice(0, seed % (statements.length + 1));
      expect(charterOf([...statements, ...again], w.foundId)).toEqual(charterOf(statements, w.foundId));
    }), RUNS);
  }, T);

  it('and the state of a replica too, whatever order packs arrive in', async () => {
    await fc.assert(fc.property(files, ({ w, statements, seed }) => {
      const keys = allKeys(w.packs);
      const a = replicaState({ statements, packs: w.packs }, keys, w.foundId);
      const b = replicaState({ statements: shuffle(statements, seed + 1), packs: shuffle([...w.packs, ...w.packs.slice(0, seed % 5)], seed) }, keys, w.foundId);
      expect(canon({ ...b, charter: undefined })).toEqual(canon({ ...a, charter: undefined }));
    }), RUNS);
  }, T);

  it('every statement is in exactly one of valid, void, set aside, unauthorized, malformed', async () => {
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      for (const s of new Set(statements.map((x) => x.id))) {
        const where = [c.valid, c.void, c.setAside, c.unauthorized, c.malformed].filter((set) => set.has(s)).length;
        expect(where, s).toBe(1);
      }
    }), RUNS);
  }, T);
});

describe('keys decide what a replica can read, never what is valid (R6-1-02, R6-1-03)', () => {
  it('any keyring: the same charter; no pack valid that a replica with every key sets aside; a scope held in full judged and merged alike', async () => {
    await fc.assert(fc.property(files, fc.nat(), ({ w, statements }, mask) => {
      const every = [...allKeys(w.packs)].sort();
      const some = new Set(every.filter((_, i) => (mask >> i) & 1));
      const full = replicaState({ statements, packs: w.packs }, new Set(every), w.foundId);
      const part = replicaState({ statements, packs: w.packs }, some, w.foundId);
      expect(canon({ ...part.charter, rules: undefined })).toEqual(canon({ ...full.charter, rules: undefined }));
      for (const id of part.validPacks) expect(full.validPacks.has(id)).toBe(true);
      const heldInFull = new Set([...new Set(w.packs.map((p) => p.scope))].filter((scope) => every.filter((k) => k.startsWith(`${scope}\u0000`)).every((k) => some.has(k))));
      for (const p of w.packs) if (heldInFull.has(p.scope)) expect(part.validPacks.has(p.id)).toBe(full.validPacks.has(p.id));
      for (const [key, r] of full.records) if (heldInFull.has(key.slice(0, key.indexOf('/')))) expect(canon(part.records.get(key))).toEqual(canon(r));
    }), RUNS);
  }, T);
});

describe('what no forger can do', () => {
  it('the founding statement and the recovery key’s statements stay valid, its device an owner device, even with its request replayed', async () => {
    const withRescue = fc.tuple(history, forgeries, attacks).map(([cmds, fs, as]) => {
      const w = run(new World(), cmds);
      const rescue = w.recover();
      const forged = forge(w, fs);
      // Everything forged is kept, the rescue device's own statements and second requests for any key included.
      return { w, rescue, statements: [...w.statements, ...forged, ...attackWith(w, as, [...w.statements, ...forged], tally)] };
    });
    await fc.assert(fc.property(withRescue, ({ w, rescue, statements }) => {
      const c = judge(statements, w.foundId);
      const rec = w.statements.filter((s) => s.signer === RECOVERY);
      expect(c.valid.has(w.foundId)).toBe(true);
      for (const s of rec) expect(c.valid.has(s.id)).toBe(true);
      expect(c.devices.get(rescue)?.owner).toBe(true);
      // Its own key may leave (R6-2b-07); nothing else removes it.
      expect(['active', 'left']).toContain(c.devices.get(rescue)?.state);
      expect(c.persons.get(w.foundId)?.removed).toBe(false);
    }), RUNS);
  }, T);

  it('S1 stands on its own: what the owner’s devices and the recovery key signed is judged alike without anyone else’s statements', async () => {
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const full = judge(statements, w.foundId);
      const owners = new Set([...full.devices.values()].filter((d) => d.owner).map((d) => d.id));
      const top = statements.filter((s) => s.signer === RECOVERY || owners.has(s.signer));
      const alone = judge(withNamed(top, statements), w.foundId);
      // A cut or an accept on someone else is judged with its target; only its standing as S1's is compared.
      for (const s of top) expect(authorized(alone, s.id), `${s.id} ${s.signer} ${s.body.kind}`).toBe(authorized(full, s.id));
      for (const d of owners) expect(alone.devices.get(d)?.state).toBe(full.devices.get(d)?.state);
    }), RUNS);
  }, T);

  it('S2 stands on its own: protection, administration and what protected people signed do not depend on anyone else', async () => {
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const full = judge(statements, w.foundId);
      const protectedPeople = new Set([...full.persons.values()].filter((p) => p.protected).map((p) => p.id));
      const theirs = new Set([...full.devices.values()].filter((d) => protectedPeople.has(d.person)).map((d) => d.id));
      const top = statements.filter((s) => s.signer === RECOVERY || theirs.has(s.signer));
      const alone = judge(withNamed(top, statements), w.foundId);
      for (const d of theirs) {
        if (!full.devices.get(d)!.protected) continue;
        expect(alone.devices.get(d)?.protected, d).toBe(true);
        expect(alone.devices.get(d)?.state, d).toBe(full.devices.get(d)?.state);
      }
      for (const p of protectedPeople) expect(alone.persons.get(p)?.admin, p).toBe(full.persons.get(p)?.admin);
      for (const s of top) if (full.devices.get(s.signer)?.protected || s.signer === RECOVERY) expect(authorized(alone, s.id), `${s.id} ${s.signer} ${s.body.kind}`).toBe(authorized(full, s.id));
    }), RUNS);
  }, T);

  const forgedBy = (pick: (c: Charter, signer: string) => boolean) => fc.tuple(history, forgeries, attacks).map(([cmds, fs, as]) => {
    const w = run(new World(), cmds);
    const honest = judge(w.statements, w.foundId);
    const drawn = forge(w, fs);
    // A request is signed by the device it names: a forger of the class keeps only the requests in the honest folder
    // and those for keys of its own class, not one an earlier forger of a higher class signed.
    const honestRequests = new Set(w.statements.flatMap((s) => requestsIn(s)).map((r) => JSON.stringify(r)));
    const forged = [...drawn, ...attackWith(w, as, [...w.statements, ...drawn], tally)].filter((s) => pick(honest, s.signer) && requestsIn(s).every((r) => honestRequests.has(JSON.stringify(r)) || pick(honest, r.device)));
    return { w, honest, forged };
  });

  it('forgers in S3 (stolen unprotected devices, left and removed ones included, and unadmitted keys) change nothing about owner or protected devices, protected people or administration', async () => {
    await fc.assert(fc.property(forgedBy((c, signer) => !c.devices.get(signer)?.protected), ({ w, honest, forged }) => {
      const after = judge([...w.statements, ...forged], w.foundId);
      const devices = [...honest.devices.values()].filter((d) => d.protected).map((d) => d.id);
      const people = [...honest.persons.values()].filter((p) => p.protected || p.admin).map((p) => p.id);
      expect(outcome(after, devices, people)).toEqual(outcome(honest, devices, people));
    }), RUNS);
  }, T);

  // Narrowed by R6-2d-04 to what the model guarantees: a reserved key of another protected person keeps its person,
  // state and protection; the rest of other protected people changes only through an unreserved key's own second request
  // (§3.3, §10, scenario Q).
  it('forgers outside S1 (administrators’ stolen devices included) change nothing about the owner and the owner’s devices; other protected people keep their reserved keys, and all else unless an unreserved key of theirs asks again', async () => {
    let targeted = 0;
    await fc.assert(fc.property(forgedBy((c, signer) => !c.devices.get(signer)?.owner), ({ w, honest, forged }) => {
      const after = judge([...w.statements, ...forged], w.foundId);
      const devices = [...honest.devices.values()].filter((d) => d.owner).map((d) => d.id);
      expect(outcome(after, devices, [w.owner])).toEqual(outcome(honest, devices, [w.owner]));
      expect([...after.devices.values()].filter((d) => d.owner).map((d) => d.id).sort()).toEqual(devices.sort());
      // An administrator's statement about another protected person stands only if a grant adopts it, and a grant
      // pins what it adopted, so neither their cuts nor their leaves reach another protected person.
      const forgers = new Set(forged.map((s) => s.signer));
      const theirPeople = new Set([...forgers].map((d) => honest.devices.get(d)?.person));
      const others = [...honest.persons.values()].filter((p) => p.protected && !theirPeople.has(p.id)).map((p) => p.id);
      const otherDevices = [...honest.devices.values()].filter((d) => d.protected && !theirPeople.has(d.person)).map((d) => d.id);
      // The keys the owner reserved (§3.3): grants' lists, the signers of what grants adopt, settled keys.
      const validGrants = w.statements.filter((s) => s.body.kind === 'grant-admin' && honest.valid.has(s.id));
      const adopted = new Set(validGrants.flatMap((g) => (g.body as { adopts: readonly string[] }).adopts));
      const reserved = new Set([
        ...validGrants.flatMap((g) => Object.keys((g.body as { devices: Record<string, unknown> }).devices)),
        ...w.statements.filter((s) => adopted.has(s.id)).map((s) => s.signer),
        ...w.statements.filter((s) => s.body.kind === 'settle-key' && honest.valid.has(s.id)).map((s) => (s.body as { device: string }).device),
      ]);
      const askedAgain = new Set(forged.flatMap((s) => requestsIn(s)).map((r) => r.device));
      const kept = otherDevices.filter((d) => reserved.has(d));
      expect(outcome(after, kept, [])).toEqual(outcome(honest, kept, []));
      for (const d of kept) expect(after.devices.get(d)?.person, d).toBe(honest.devices.get(d)?.person);
      if (!otherDevices.some((d) => !reserved.has(d) && askedAgain.has(d))) expect(outcome(after, otherDevices, others)).toEqual(outcome(honest, otherDevices, others));
      const otherSet = new Set([...others, ...otherDevices]);
      if (forged.some((s) => honest.devices.get(s.signer)?.protected && [(s.body as { person?: string }).person, (s.body as { target?: string }).target].some((x) => x !== undefined && otherSet.has(x)))) targeted++;
    }), RUNS);
    expect(targeted, 'runs where a protected forger targets another protected person').toBeGreaterThan(5);
  }, T);

  it('a key no one admitted makes nothing valid: what it signs is unauthorized, or void if it founds another group', async () => {
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      for (const s of statements) if (s.signer.startsWith('evil')) expect(c.unauthorized.has(s.id) || c.malformed.has(s.id) || (s.body.kind === 'found' && c.void.has(s.id)), s.id).toBe(true);
    }), RUNS);
  }, T);
});

describe('direct invariants, whatever anyone below S0 signs (R6-2-09, B-5)', () => {
  it('an owner device is removed only by the recovery key; a protected person only by the owner or a statement a grant adopted; administrators and protected people only by the owner’s grants', async () => {
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const byId = new Map(statements.map((s) => [s.id, s]));
      const ownerDevices = new Set([...c.devices.values()].filter((d) => d.owner).map((d) => d.id));
      const validOf = (k: string) => statements.filter((s) => c.valid.has(s.id) && s.body.kind === k);
      const adopted = new Set(validOf('grant-admin').filter((g) => ownerDevices.has(g.signer)).flatMap((g) => (g.body as unknown as { adopts: string[] }).adopts));
      const resolve = (id: string) => c.aliases.get(id) ?? id;
      for (const d of c.devices.values()) {
        if (d.owner && d.state === 'removed') expect(validOf('remove-owner-device').some((s) => s.signer === RECOVERY && (s.body as { target: string }).target === d.id), d.id).toBe(true);
      }
      for (const p of c.persons.values()) {
        if (p.protected && p.removed) {
          const by = validOf('remove-person').filter((s) => resolve((s.body as { person: string }).person) === p.id);
          expect(by.some((s) => ownerDevices.has(s.signer) || adopted.has(s.id)), p.id).toBe(true);
        }
        if (p.owner) continue;
        const grants = validOf('grant-admin').filter((g) => resolve((g.body as { person: string }).person) === p.id);
        expect(grants.every((g) => ownerDevices.has(g.signer)), p.id).toBe(true);
        if (p.protected) expect(grants.length, p.id).toBeGreaterThan(0);
        if (p.admin) expect(grants.some((g) => !validOf('revoke-admin').some((r) => (r.body as unknown as { grants: string[] }).grants.includes(g.id))), p.id).toBe(true);
      }
      expect(byId.size).toBeGreaterThan(0);
    }), RUNS);
  }, T);

  it('every holder and the writer of a current epoch read its scope now (B-5 safety)', async () => {
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      for (const [scope, e] of c.epochs) {
        const now = c.readers.get(scope)!;
        for (const id of e.current) {
          const writer = statements.find((s) => s.id === id)!.signer;
          expect(now.has(writer), `${scope} ${id} writer ${writer}`).toBe(true);
          for (const d of e.holders.get(id)!) expect(now.has(d), `${scope} ${id} holder ${d}`).toBe(true);
        }
      }
    }), RUNS);
  }, T);

  it('a leave with an empty tip by the signer of a statement a grant adopted withdraws none of it (pins, R6-2-02, R6-2b-05)', async () => {
    let checked = 0;
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const owners = new Set([...c.devices.values()].filter((d) => d.owner).map((d) => d.id));
      const adopted = new Set(statements.filter((s) => c.valid.has(s.id) && s.body.kind === 'grant-admin' && owners.has(s.signer)).flatMap((g) => (g.body as unknown as { adopts: string[] }).adopts));
      // Owner devices' statements are not pinned (§3.4, R6-2b-02): their leaves are S0's to judge.
      const pinned = statements.filter((s) => adopted.has(s.id) && c.valid.has(s.id) && !owners.has(s.signer) && s.signer !== RECOVERY);
      const leaves: Statement[] = [...new Set(pinned.map((s) => s.signer))].map((d, i) => ({ id: `pin-leave-${i}`, group: w.group, signer: d, prev: null, under: null, body: { kind: 'leave', tips: { statements: null } } }));
      const after = judge([...statements, ...leaves], w.foundId);
      for (const s of pinned) expect(after.valid.has(s.id), `${s.id} ${s.signer} ${s.body.kind}`).toBe(true);
      checked += pinned.length;
    }), RUNS);
    expect(checked).toBeGreaterThan(20);
  }, T);

  it('a key grant signed by a device that does not hold the epoch changes no scope\u2019s current epochs (R6-2-03, R6-2b-05)', async () => {
    let exposed = 0;
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const active = [...c.devices.values()].filter((d) => d.state === 'active' && !c.persons.get(d.person)?.removed);
      const grants: Statement[] = [];
      for (const [scope, e] of c.epochs) {
        for (const id of e.current) {
          for (const d of active.filter((x) => !e.holders.get(id)!.has(x.id))) {
            grants.push({ id: `ng-${grants.length}`, group: w.group, signer: d.id, prev: null, under: d.admit, body: { kind: 'key-grant', scope, epochs: [id], device: 'evil1' } });
            // One the variant would count: its signer's person was once a member of the project.
            if (scope !== GROUP_SCOPE && [...(w.projects.get(scope)?.adds.keys() ?? [])].some((p) => c.aliases.get(p) === d.person || p === d.person)) exposed++;
          }
        }
      }
      const after = judge([...statements, ...grants], w.foundId);
      for (const [scope, e] of c.epochs) expect([...(after.epochs.get(scope)?.current ?? [])].sort(), scope).toEqual([...e.current].sort());
    }), { ...RUNS, numRuns: 300 });
    expect(exposed).toBeGreaterThan(20);
  }, T);

  it('a key a grant lists, or that signed what a grant adopts, stays its person\u2019s, whoever else admits it first (R6-2c-01, R6-2d-03)', async () => {
    let mattered = 0;
    let matteredAdopted = 0;
    await fc.assert(fc.property(chained, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const validGrants = statements.filter((s) => s.body.kind === 'grant-admin' && c.valid.has(s.id));
      const adoptedIds = new Set(validGrants.flatMap((g) => (g.body as { adopts: readonly string[] }).adopts));
      const adoptedSigners = statements.filter((s) => adoptedIds.has(s.id) && s.signer !== RECOVERY).map((s) => s.signer);
      const listed = [...validGrants.flatMap((g) => Object.keys((g.body as { devices: Record<string, unknown> }).devices)), ...adoptedSigners];
      // Protected takers first: only an add that itself protects competes with the protected person's own (step 6).
      const takers = [...c.devices.values()].filter((d) => d.state === 'active' && !d.owner).sort((x, y) => Number(y.protected) - Number(x.protected));
      const added: Statement[] = [];
      for (const k of new Set(listed)) {
        const key = c.devices.get(k);
        const t = takers.find((d) => key && d.person !== key.person && d.id !== k);
        if (!key || key.owner || !t) continue;
        const n = added.length;
        // At the end of the taker's chain, so that a protected taker's add comes after its grant's tip and protects.
        added.push({ id: `0-inv-${n}`, group: w.group, signer: t.id, prev: w.devices.get(t.id)?.last ?? null, under: t.admit, body: { kind: 'invite', invitation: `take-${n}`, person: t.person } });
        added.push({ id: `0-take-${n}`, group: w.group, signer: t.id, prev: `0-inv-${n}`, under: t.admit, body: { kind: 'add-device', device: { device: k, invitation: `take-${n}`, invite: `0-inv-${n}` } } });
      }
      if (!added.length) return;
      const after = judge([...statements, ...added], w.foundId);
      const people = [...c.persons.values()].filter((p) => p.protected).map((p) => p.id);
      const keys = [...new Set(listed)].filter((k) => c.devices.has(k));
      expect(outcome(after, keys, people)).toEqual(outcome(c, keys, people));
      for (const k of keys) expect(after.devices.get(k)?.person, k).toBe(c.devices.get(k)?.person);
      const loose = judgeVariant([...statements, ...added], w.foundId, { noReservations: true });
      if (keys.some((k) => loose.devices.get(k)?.person !== c.devices.get(k)?.person)) mattered++;
      const listedOnly = judgeVariant([...statements, ...added], w.foundId, { reserveListedOnly: true });
      if (keys.some((k) => listedOnly.devices.get(k)?.person !== c.devices.get(k)?.person)) matteredAdopted++;
    }), { ...RUNS, numRuns: 400 });
    expect(mattered).toBeGreaterThan(5);
    expect(matteredAdopted, 'runs where only an adopted statement reserved the key').toBeGreaterThan(5);
  }, T * 3);

  it('a key the owner admitted stays with the owner\u2019s person when an administrator admits its second request with a lower id (R6-2b-01, R6-2d-06)', async () => {
    let mattered = 0;
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const grants = statements.filter((s) => s.body.kind === 'grant-admin' && c.valid.has(s.id));
      const grantOf = (person: string) => grants.find((g) => (c.aliases.get((g.body as { person: string }).person) ?? (g.body as { person: string }).person) === person);
      const admin = [...c.devices.values()].find((d) => !d.owner && d.state === 'active' && c.persons.get(d.person)?.admin && grantOf(d.person));
      if (!admin) return;
      const owned = statements.filter((s) => s.body.kind === 'add-person' && c.valid.has(s.id) && c.devices.get(s.signer)?.owner).map((s) => (s.body as { device: { device: string } }).device.device).filter((k) => c.devices.get(k)?.state === 'active' && !c.devices.get(k)?.owner);
      const added: Statement[] = [];
      for (const k of owned) {
        const n = added.length;
        const under = grantOf(admin.person)!.id;
        added.push({ id: `0-ci-${n}`, group: w.group, signer: admin.id, prev: null, under, body: { kind: 'invite', invitation: `col-${n}`, role: 'member' } });
        added.push({ id: `0-cp-${n}`, group: w.group, signer: admin.id, prev: `0-ci-${n}`, under, body: { kind: 'add-person', role: 'member', invitation: `col-${n}`, device: { device: k, invitation: `col-${n}`, invite: `0-ci-${n}` } } });
      }
      if (!added.length) return;
      const after = judge([...statements, ...added], w.foundId);
      for (const k of owned) expect(after.devices.get(k)?.personKey, k).toBe(c.devices.get(k)?.personKey);
      const later = judgeVariant([...statements, ...added], w.foundId, { ownerAdmissionsLater: true });
      if (owned.some((k) => later.devices.get(k)?.personKey !== c.devices.get(k)?.personKey)) mattered++;
    }), RUNS);
    expect(mattered, 'runs where the owner\u2019s admission would lose the key').toBeGreaterThan(5);
  }, T);

  it('the owner\u2019s settle-key of an uncontested key for its own person changes nothing (R6-2d-06)', async () => {
    await fc.assert(fc.property(chained, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const by = [...c.devices.values()].find((d) => d.owner && d.state === 'active');
      if (!by) return;
      const settles: Statement[] = [...c.devices.values()].filter((d) => !d.owner && !c.contested.has(d.id)).map((d, n) => ({ id: `zz-own-${n}`, group: w.group, signer: by.id, prev: null, under: by.admit, body: { kind: 'settle-key', device: d.id, person: d.personKey, replaces: [] } }));
      const after = judge([...statements, ...settles], w.foundId);
      const view = (x: Charter) => canon({ devices: [...x.devices.values()], persons: [...x.persons.values()], valid: [...x.valid].filter((id) => !id.startsWith('zz-own-')).sort(), void: [...x.void].sort() });
      expect(view(after)).toEqual(view(c));
    }), RUNS);
  }, T);

  it('an administrator\u2019s cut of another protected person or of their device is void and changes nothing (§3.6, R6-1-01)', async () => {
    let checked = 0;
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const grants = statements.filter((s) => s.body.kind === 'grant-admin' && c.valid.has(s.id));
      const grantOf = (person: string) => grants.find((g) => (c.aliases.get((g.body as { person: string }).person) ?? (g.body as { person: string }).person) === person);
      const admins = [...c.devices.values()].filter((d) => !d.owner && d.state === 'active' && c.persons.get(d.person)?.admin && grantOf(d.person));
      const targets = [...c.devices.values()].filter((d) => d.protected && !d.owner);
      const added: Statement[] = [];
      for (const a of admins) {
        for (const d of targets.filter((x) => x.person !== a.person)) {
          const n = added.length;
          added.push({ id: `pc-${n}`, group: w.group, signer: a.id, prev: null, under: grantOf(a.person)!.id, body: n % 2 ? { kind: 'remove-device', target: d.id, tips: { statements: null } } : { kind: 'remove-person', person: d.person, tips: { [d.id]: { statements: null } } } });
        }
      }
      if (!added.length) return;
      const after = judge([...statements, ...added], w.foundId);
      const people = [...c.persons.values()].filter((p) => p.protected).map((p) => p.id);
      expect(outcome(after, targets.map((d) => d.id), people)).toEqual(outcome(c, targets.map((d) => d.id), people));
      for (const s of added) expect(after.valid.has(s.id), s.id).toBe(false);
      // Counted only where the broken rule would differ (R6-2d-06), not every cut built.
      const broken = judgeVariant([...statements, ...added], w.foundId, { unprotected: true });
      if (added.some((s) => broken.valid.has(s.id))) checked++;
    }), RUNS);
    expect(checked, 'runs where the broken rule would let such a cut stand').toBeGreaterThan(5);
  }, T);

  it('steps 1 to 4 do not depend on the order statements are visited in: the owner devices and what S1 signed (R6-2c-02)', async () => {
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const up = judge(statements, w.foundId);
      const down = judgeReversed(statements, w.foundId);
      const owners = (c: Charter) => [...c.devices.values()].filter((d) => d.owner).map((d) => `${d.id}:${d.state}`).sort();
      expect(owners(down)).toEqual(owners(up));
      const ownerSet = new Set([...up.devices.values()].filter((d) => d.owner).map((d) => d.id));
      for (const s of statements) if (ownerSet.has(s.signer) || s.signer === RECOVERY) expect(authorized(down, s.id), s.id).toBe(authorized(up, s.id));
    }), RUNS);
  }, T);

  it('a further confirmation of a device\u2019s leave never makes valid what its confirmed leaves did not keep (meet, R6-2b-03)', async () => {
    let widened = 0;
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const od = [...c.devices.values()].find((d) => d.owner && d.state === 'active');
      if (!od) return;
      const byId = new Map(statements.map((s) => [s.id, s]));
      const confirmed = new Set(statements.filter((s) => s.body.kind === 'confirm-leave' && c.valid.has(s.id)).map((s) => (s.body as { target: string }).target));
      const added: Statement[] = [];
      for (const d of confirmed) {
        const done = new Set(statements.filter((s) => s.body.kind === 'confirm-leave' && c.valid.has(s.id) && (s.body as { target: string }).target === d).map((s) => (s.body as { leave: string }).leave));
        for (const l of statements.filter((s) => s.signer === d && s.body.kind === 'leave' && !done.has(s.id))) {
          added.push({ id: `cf-${added.length}`, group: w.group, signer: od.id, prev: null, under: od.admit, body: { kind: 'confirm-leave', target: d, leave: l.id } });
        }
      }
      if (!added.length) return;
      const after = judge([...statements, ...added], w.foundId);
      const wide = judgeVariant([...statements, ...added], w.foundId, { confirmsWiden: true });
      let exposed = false;
      for (const d of confirmed) {
        for (const s of statements.filter((x) => x.signer === d && !c.valid.has(x.id))) {
          expect(after.valid.has(s.id), `${s.id} ${byId.get(s.id)?.body.kind}`).toBe(false);
          if (wide.valid.has(s.id)) exposed = true;
        }
      }
      if (exposed) widened++;
    }), { ...RUNS, numRuns: 1000 });
    expect(widened).toBeGreaterThan(5);
  }, T * 4);

  it('on a device S1 has cut, an administrator\u2019s later cut never makes valid what S1\u2019s cut did not keep (R6-2b-04)', async () => {
    let overrode = 0;
    await fc.assert(fc.property(files, ({ w, statements }) => {
      const c = judge(statements, w.foundId);
      const ownerSet = new Set([...c.devices.values()].filter((d) => d.owner).map((d) => d.id));
      const s1Cut = new Set(statements.filter((s) => (s.body.kind === 'remove-device' || s.body.kind === 'confirm-leave') && ownerSet.has(s.signer) && c.valid.has(s.id)).map((s) => (s.body as { target: string }).target));
      const grants = statements.filter((s) => s.body.kind === 'grant-admin' && c.valid.has(s.id));
      const admin = [...c.devices.values()].find((d) => !d.owner && d.state === 'active' && c.persons.get(d.person)?.admin);
      const grant = admin && grants.find((g) => (c.aliases.get((g.body as { person: string }).person) ?? (g.body as { person: string }).person) === admin.person);
      if (!admin || !grant) return;
      const added: Statement[] = [...s1Cut].filter((d) => !ownerSet.has(d) && c.devices.get(d)?.person !== admin.person).map((d, i) => ({ id: `ac-${i}`, group: w.group, signer: admin.id, prev: null, under: grant.id, body: { kind: 'remove-device', target: d, tips: { statements: statements.filter((s) => s.signer === d).at(-1)?.id ?? null } } }));
      if (!added.length) return;
      const after = judge([...statements, ...added], w.foundId);
      const over = judgeVariant([...statements, ...added], w.foundId, { s2OverridesS1: true });
      let exposed = false;
      for (const d of s1Cut) {
        for (const s of statements.filter((x) => x.signer === d && !c.valid.has(x.id))) {
          expect(after.valid.has(s.id), s.id).toBe(false);
          if (over.valid.has(s.id)) exposed = true;
        }
      }
      if (exposed) overrode++;
    }), { ...RUNS, numRuns: 1000 });
    expect(overrode).toBeGreaterThan(5);
  }, T * 4);

  it('a pack written after a cut, a leave or a demotion is never valid (R6-2-04)', async () => {
    // Over the honest history, whose states the oracle test ties to the simulator's: a forged accept may lawfully
    // restore a device, and then its later packs are valid.
    let checked = 0;
    await fc.assert(fc.property(files, ({ w }) => {
      const statements = w.statements;
      const c = judge(statements, w.foundId);
      const late: Pack[] = [];
      for (const d of w.devices.values()) {
        const p = w.persons.get(d.person)!;
        const gone = d.state !== 'active' || p.removed;
        const demoted = p.role === 'reader';
        if (!gone && !demoted) continue;
        const epoch = w.epochs.get(GROUP_SCOPE)!;
        // Under the grant it last wrote with: the owner device's admission, or the person's first role grant.
        const under = p.role === 'owner' ? d.admit : [...w.statements].find((s) => s.id === d.person) ? d.person : p.heads[0]!;
        late.push({ id: `late-${d.id}`, device: d.id, scope: GROUP_SCOPE, epoch, prev: d.packs.get(GROUP_SCOPE) ?? null, under, ops: [{ record: 'late' }] });
      }
      const st = replicaState({ statements, packs: [...w.packs, ...late] }, allKeys([...w.packs, ...late]), w.foundId);
      for (const p of late) expect(st.validPacks.has(p.id), `${p.id} ${c.devices.get(p.device)?.state}`).toBe(false);
      checked += late.length;
    }), RUNS);
    expect(checked).toBeGreaterThan(RUNS.numRuns);
  }, T);

  it('judge is total: any JSON values among the statements, it returns, and what is not a statement is malformed (R6-2-11)', async () => {
    const junk = fc.array(fc.oneof(fc.jsonValue(), fc.record({ id: fc.string(), group: fc.constant('group-1'), signer: fc.string(), prev: fc.option(fc.string()), under: fc.option(fc.string()), body: fc.dictionary(fc.constantFrom('kind', 'tips', 'person', 'device', 'devices', 'epochs', 'recipients', 'scope', 'grants', 'target', 'leave', 'ids', 'adopts', 'follows', 'replaces', 'role', 'invitation', 'project', 'ends', 'founder', 'recovery'), fc.jsonValue()) })), { maxLength: 20 });
    await fc.assert(fc.property(files, junk, ({ w, statements }, extra) => {
      const c = judge([...statements, ...extra], w.foundId);
      const ids = new Set(statements.map((s) => s.id));
      for (const x of extra) {
        if (typeof x !== 'object' || x === null || Array.isArray(x) || typeof (x as { id?: unknown }).id !== 'string' || ids.has((x as { id: string }).id)) continue;
        const id = (x as { id: string }).id;
        // Of this group or another (R6-2b-07): every statement is in a class.
        expect([c.valid, c.void, c.setAside, c.unauthorized, c.malformed].some((s) => s.has(id)), id).toBe(true);
      }
      replicaState({ statements: [...statements, ...extra] as Statement[], packs: w.packs }, allKeys(w.packs), w.foundId);
    }), RUNS);
  }, T);

  it('ill-shaped copies claiming an honest statement\u2019s id change no class, wherever they sort (R6-3c-01, R6-3d-05)', async () => {
    // Junk with the id of a statement of the world, its text sorting before the statement's ("a" before "body" and "id").
    const copies = fc.array(fc.tuple(fc.nat(), fc.jsonValue(), fc.dictionary(fc.constantFrom('sig', 'body', 'signer', 'prev', 'under', 'group'), fc.jsonValue())), { minLength: 1, maxLength: 6 });
    let compared = 0;
    await fc.assert(fc.property(files, copies, ({ w, statements }, made) => {
      if (!statements.length) return;
      const extra = made.map(([i, a, rest]) => ({ a, ...(statements[i % statements.length]! as object), ...rest })).filter((x) => !wellShaped(x));
      if (!extra.length) return;
      const before = judge(statements, w.foundId);
      const after = judge([...extra, ...statements, ...extra], w.foundId);
      for (const s of statements) {
        const classes = (c: typeof before) => [c.valid, c.void, c.setAside, c.unauthorized, c.malformed].map((set) => set.has(s.id));
        expect(classes(after), s.id).toEqual(classes(before));
        compared += 1;
      }
    }), RUNS);
    expect(compared).toBeGreaterThan(RUNS.numRuns);
  }, T);

  it('the replica state is total too: any JSON values among the packs, it returns, and what is not a pack is malformed (R6-2b-06)', async () => {
    const junk = fc.array(fc.oneof(fc.jsonValue(), fc.record({ id: fc.string(), device: fc.string(), scope: fc.constant(GROUP_SCOPE), epoch: fc.string(), prev: fc.option(fc.string()), under: fc.string(), ops: fc.oneof(fc.jsonValue(), fc.array(fc.dictionary(fc.constantFrom('record', 'body', 'deleted', 'replaces'), fc.jsonValue()))) }, { requiredKeys: ['id'] })), { maxLength: 20 });
    await fc.assert(fc.property(files, junk, ({ w, statements }, extra) => {
      const st = replicaState({ statements, packs: [...w.packs, ...extra] }, allKeys(w.packs), w.foundId);
      const keys = allKeys(w.packs);
      // Ids a well-shaped pack holds: an ill-shaped claim of the same id gives way to it.
      const shapedIds = new Set([...w.packs, ...extra].filter(isPack).map((p) => p.id));
      for (const x of extra) {
        if (typeof x !== 'object' || x === null || Array.isArray(x) || typeof (x as { id?: unknown }).id !== 'string') continue;
        const id = (x as { id: string }).id;
        if (!isPack(x)) expect(st.malformedPacks.has(id), id).toBe(!shapedIds.has(id));
        else if (keys.has(keyOf(x.scope, x.epoch))) expect(st.validPacks.has(id) || st.setAsidePacks.has(id), id).toBe(true);
        else expect(st.unreadable.get(keyOf(x.scope, x.epoch)) ?? 0, id).toBeGreaterThan(0);
      }
    }), RUNS);
  }, T);
});

describe('the generated adversary reaches every directed move and family (R6-2b-05)', () => {
  it('each was exercised by more than a few plans across the properties above', () => {
    for (const [i, n] of tally.moves.entries()) expect(n, `move ${i}`).toBeGreaterThan(20);
    for (const [i, n] of tally.families.entries()) expect(n, `family ${FAMILIES[i]}`).toBeGreaterThan(20);
    // Move by family (R6-2c-03): each move reached from at least two families, so no move depends on one kind of signer.
    for (const [i, row] of tally.cells.entries()) expect(row.filter((n) => n > 0).length, `move ${i}: ${row.join(' ')}`).toBeGreaterThanOrEqual(2);
  });
});
