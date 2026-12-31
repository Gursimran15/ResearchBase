import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { judge } from './charter';
import { replicaState } from './state';
import { GROUP_SCOPE, keyOf } from './types';
import { run, World } from './testing/sim';
import { history } from './testing/arbitraries';

/**
 * The sequential oracle (ADR 0062 §15, R6-1-11): in an honest history delivered whole, the charter equals the book the
 * simulator kept while writing it, every statement and pack takes effect, nothing is void, set aside, unauthorized,
 * malformed, pending or contested, and every record has the heads its writers saw (R6-2-05). The histories include
 * the recovery key, double approvals, forks, stale cuts with their accepts, and confirmed and unconfirmed leaves
 * (R6-2-09). Seeds and run counts are fixed so that a failure is reproduced exactly.
 */

/** Every difference between the charter and the simulator's book, as readable lines (empty when they agree). */
function differences(w: World): string[] {
  const c = judge(w.statements, w.foundId);
  const out: string[] = [];
  for (const [name, set] of [['void', c.void], ['set aside', c.setAside], ['unauthorized', c.unauthorized], ['malformed', c.malformed], ['contested', c.contested]] as const) {
    if (set.size) out.push(`${name}: ${[...set].join(' ')}`);
  }
  if (c.pending.size) out.push(`pending: ${[...c.pending.keys()].join(' ')}`);
  const missing = w.statements.filter((s) => !c.valid.has(s.id)).map((s) => `${s.id}:${s.body.kind}`);
  if (missing.length) out.push(`not valid: ${missing.join(' ')}`);
  for (const [id, p] of w.persons) {
    const q = c.persons.get(id);
    if (!q) { out.push(`person ${id} missing`); continue; }
    if (q.removed !== p.removed) out.push(`person ${id} removed ${q.removed} != ${p.removed}`);
    if (q.role !== p.role) out.push(`person ${id} role ${q.role} != ${p.role}`);
    if (q.admin !== p.admin) out.push(`person ${id} admin ${q.admin} != ${p.admin}`);
    if (q.protected !== p.protected) out.push(`person ${id} protected ${q.protected} != ${p.protected}`);
  }
  if (c.persons.size !== w.persons.size) out.push(`persons ${c.persons.size} != ${w.persons.size}`);
  for (const [id, d] of w.devices) {
    const e = c.devices.get(id);
    if (!e) { out.push(`device ${id} missing`); continue; }
    if (e.state !== d.state) out.push(`device ${id} state ${e.state} != ${d.state}`);
    if (e.protected !== d.protected) out.push(`device ${id} protected ${e.protected} != ${d.protected}`);
    if (e.person !== d.person) out.push(`device ${id} person ${e.person} != ${d.person}`);
    if ([...e.admits].sort().join() !== [...d.admits].sort().join()) out.push(`device ${id} admits [${e.admits.join(' ')}] != [${d.admits.join(' ')}]`);
  }
  for (const [scope, pr] of w.projects) {
    const m = c.projects.get(scope);
    const a = [...(m ?? [])].sort().join(' ');
    const b = [...pr.members].sort().join(' ');
    if (a !== b) out.push(`project ${scope} members [${a}] != [${b}]`);
  }
  for (const scope of [GROUP_SCOPE, ...w.projects.keys()]) {
    if (w.stale.has(scope)) continue;
    const cur = c.epochs.get(scope)?.current ?? [];
    const want = w.epochs.get(scope);
    if (cur.length !== 1 || cur[0] !== want) out.push(`epochs of ${scope}: current [${cur.join(' ')}] != ${want}`);
    // B-5's liveness as restated (§5.2, R6-2b-07): every device that reads the scope now holds its current epoch.
    const held = cur.length === 1 ? c.epochs.get(scope)!.holders.get(cur[0]!) : undefined;
    const without = [...(c.readers.get(scope) ?? [])].filter((d) => !held?.has(d));
    if (without.length) out.push(`readers of ${scope} without its current epoch: ${without.join(' ')}`);
  }
  // Every pack is valid, read with every key, and every record has the heads its writers saw.
  const keys = new Set(w.packs.map((p) => keyOf(p.scope, p.epoch)));
  const st = replicaState({ statements: w.statements, packs: w.packs }, keys, w.foundId);
  const bad = w.packs.filter((p) => !st.validPacks.has(p.id)).map((p) => p.id);
  if (bad.length) out.push(`packs not valid: ${bad.join(' ')}`);
  for (const [key, heads] of w.heads) {
    const r = st.records.get(key);
    if ([...(r?.heads ?? [])].join() !== [...heads].sort().join()) out.push(`record ${key}: heads [${r?.heads.join(' ')}] != [${heads.join(' ')}]`);
  }
  if (st.records.size !== w.heads.size) out.push(`records ${st.records.size} != ${w.heads.size}`);
  return out;
}

describe('the sequential oracle (honest histories, delivered whole)', () => {
  it('a new group: its founder is the owner, its first epoch current', () => {
    const w = new World();
    expect(differences(w)).toEqual([]);
  });

  it('the charter and the records equal the simulator’s book on 400 random histories', async () => {
    await fc.assert(fc.property(history, (cmds) => {
      const w = run(new World(), cmds);
      const diff = differences(w);
      if (diff.length) throw new Error(`${diff.join('\n')}\nstatements: ${w.statements.map((s) => `${s.id}:${s.signer}:${s.body.kind}`).join(' ')}`);
    }), { seed: 20261229, numRuns: 400 });
  }, 240_000);

  it('the histories exercise what the oracle claims to cover', async () => {
    // A coverage check on the generator itself: over the same 400 histories, every command kind ran and took effect.
    const seen = new Map<string, number>();
    (await fc.sample(history, { seed: 20261229, numRuns: 400 })).forEach((cmds) => {
      const w = run(new World(), cmds);
      for (const s of w.statements) seen.set(s.body.kind, (seen.get(s.body.kind) ?? 0) + 1);
      if (w.statements.some((s) => s.signer === 'recovery')) seen.set('recovery', (seen.get('recovery') ?? 0) + 1);
      for (const d of w.devices.values()) if (d.admits.length > 1) seen.set('double approval', (seen.get('double approval') ?? 0) + 1);
    });
    for (const k of ['add-person', 'add-device', 'add-owner-device', 'grant-admin', 'revoke-admin', 'set-role', 'remove-person', 'remove-device', 'leave', 'confirm-leave', 'accept', 'restrict-project', 'add-project-member', 'remove-project-member', 'epoch', 'key-grant', 'recovery', 'double approval']) {
      expect(seen.get(k) ?? 0, k).toBeGreaterThan(0);
    }
  });
});
