import { applyOp, emptyServer, restoreOp, type ChangeOp } from './ops';
import { backfillNeeded, effectiveSync, evictable, RESIDENCY_ORDER, type EffectiveSync } from './scope';
import { afterLock, applyScope, applySignal, unsignedRevocationForSimulation, INITIAL_ACCESS, offlineAccess, offlineDays, OFFLINE_DAYS, quarantineOutbox, REVOKED_CODE, signalFromAnswer, statementText, verifyScope, type ServerAnswer, type VerifySignature } from './revocation';
import type { Collection, Membership, Project, SyncRule } from '../types';

describe('applyOp (review P0-3)', () => {
  const create = (body = 'v1'): ChangeOp => ({ opId: 'o1', by: 'a', recordId: 'r', baseVersion: 0, kind: 'create', body });

  it('accepts a change based on the current version and returns server version and sequence', () => {
    let s = applyOp(emptyServer(), create(), true).state;
    const r = applyOp(s, { opId: 'o2', by: 'a', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'v2' }, true);
    expect(r.result).toEqual({ status: 'accepted', version: 2, seq: 2 });
    s = r.state;
    expect(s.records.r!.body).toBe('v2');
  });

  it('two devices editing from the same base: the second gets a conflict and both texts survive', () => {
    let s = applyOp(emptyServer(), create(), true).state;
    s = applyOp(s, { opId: 'dev1', by: 'a', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'from device 1' }, true).state;
    const r = applyOp(s, { opId: 'dev2', by: 'b', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'from device 2' }, true);
    expect(r.result.status).toBe('conflict');
    expect(r.state.records.r!.body).toBe('from device 1');
  });

  it('replaying an operation (lost acknowledgement) has exactly one effect', () => {
    let s = applyOp(emptyServer(), create(), true).state;
    const op: ChangeOp = { opId: 'same', by: 'a', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'x' };
    const first = applyOp(s, op, true);
    s = first.state;
    const again = applyOp(s, op, true);
    expect(again.result).toEqual(first.result);
    expect(again.state.seq).toBe(s.seq);
    expect(again.state.records.r!.version).toBe(2);
  });

  it('a replay with a different payload or identity is rejected', () => {
    let s = applyOp(emptyServer(), create(), true).state;
    s = applyOp(s, { opId: 'same', by: 'a', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'x' }, true).state;
    expect(applyOp(s, { opId: 'same', by: 'a', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'y' }, true).result).toEqual({ status: 'rejected', reason: 'replayed-with-different-payload' });
    expect(applyOp(s, { opId: 'same', by: 'mallory', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'x' }, true).result.status).toBe('rejected');
  });

  it('a stale offline edit does not resurrect a deliberate deletion', () => {
    let s = applyOp(emptyServer(), create('text'), true).state;
    s = applyOp(s, { opId: 'del', by: 'b', recordId: 'r', baseVersion: 1, kind: 'delete' }, true).state;
    const stale = applyOp(s, { opId: 'stale', by: 'a', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'offline edit' }, true);
    expect(stale.result).toMatchObject({ status: 'conflict', currentDeleted: true });
    expect(stale.state.records.r!.deleted).toBe(true);
  });

  it('deleted content stays recoverable and restore is an explicit edit', () => {
    let s = applyOp(emptyServer(), create('keep me'), true).state;
    s = applyOp(s, { opId: 'del', by: 'b', recordId: 'r', baseVersion: 1, kind: 'delete' }, true).state;
    const op = restoreOp('restore', 'a', s.records.r!);
    const r = applyOp(s, op, true);
    expect(r.result.status).toBe('accepted');
    expect(r.state.records.r).toMatchObject({ deleted: false, body: 'keep me' });
  });

  it('authorization is checked at apply time and a rejection is not remembered as applied', () => {
    const s = applyOp(emptyServer(), create(), true).state;
    const op: ChangeOp = { opId: 'late', by: 'a', recordId: 'r', baseVersion: 1, kind: 'edit', body: 'x' };
    expect(applyOp(s, op, false).result).toEqual({ status: 'rejected', reason: 'unauthorized' });
    expect(applyOp(s, op, true).result.status).toBe('accepted');
  });
});

describe('effectiveSync (review P1-13)', () => {
  const projects: Project[] = [
    { id: 'p1', workspaceId: 'ws', name: 'P1', description: '', goal: '', ownerId: 'o', visibility: 'group', selectedMemberIds: [], roleOverrides: {}, aiPolicy: 'local-only', onlineOnly: false, createdAt: '', color: '' },
    { id: 'p2', workspaceId: 'ws', name: 'P2', description: '', goal: '', ownerId: 'o', visibility: 'group', selectedMemberIds: [], roleOverrides: {}, aiPolicy: 'local-only', onlineOnly: true, createdAt: '', color: '' },
  ];
  const collections: Collection[] = [
    { id: 'c1', projectId: 'p1', parentId: null, name: 'Top', restrictedTo: null },
    { id: 'c2', projectId: 'p1', parentId: 'c1', name: 'Child', restrictedTo: null },
    { id: 'c3', projectId: 'p1', parentId: 'c2', name: 'Grandchild', restrictedTo: null },
  ];
  const ms = (workId: string, projectId: string, collectionId: string | null): Membership => ({ workId, projectId, collectionId, addedBy: 'o', addedAt: '' });
  const world = { projects, collections, memberships: [] as Membership[] };
  const label = (r: SyncRule) => r.id;

  it('most specific rule wins on a path', () => {
    const rules: SyncRule[] = [
      { id: 'all', scope: { kind: 'all' }, residency: 'metadata' },
      { id: 'proj', scope: { kind: 'project', projectId: 'p1' }, residency: 'on-demand' },
      { id: 'sub', scope: { kind: 'collection', collectionId: 'c1', includeDescendants: true }, residency: 'offline' },
    ];
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', 'c3')], label)).toMatchObject({ residency: 'offline', ruleId: 'sub' });
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', null)], label)).toMatchObject({ residency: 'on-demand', ruleId: 'proj' });
  });

  it('a folder rule without descendants does not cover children (new children follow the subtree rule only when included)', () => {
    const rules: SyncRule[] = [{ id: 'only', scope: { kind: 'collection', collectionId: 'c1', includeDescendants: false }, residency: 'offline' }];
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', 'c2')], label).residency).toBe('not-synced');
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', 'c1')], label).residency).toBe('offline');
  });

  it('an excluded subtree is not synced unless another path selects the paper', () => {
    const rules: SyncRule[] = [
      { id: 'proj', scope: { kind: 'project', projectId: 'p1' }, residency: 'offline' },
      { id: 'ex', scope: { kind: 'collection', collectionId: 'c2', includeDescendants: true }, residency: 'excluded' },
    ];
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', 'c3')], label).residency).toBe('not-synced');
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', 'c3'), ms('w', 'p1', null)], label).residency).toBe('offline');
  });

  it('explicit paper rule overrides path rules', () => {
    const rules: SyncRule[] = [
      { id: 'proj', scope: { kind: 'project', projectId: 'p1' }, residency: 'metadata' },
      { id: 'paper', scope: { kind: 'paper', workId: 'w' }, residency: 'offline' },
    ];
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', null)], label)).toMatchObject({ residency: 'offline', ruleId: 'paper' });
  });

  it('an online-only project policy always wins, and caps at online only (D-47 rule 3; the prototype capped at on demand)', () => {
    for (const r of ['offline', 'on-demand'] as const) {
      const rules: SyncRule[] = [{ id: 'all', scope: { kind: 'all' }, residency: r }];
      const e = effectiveSync(world, rules, 'w', [ms('w', 'p2', null)], label);
      expect(e).toMatchObject({ residency: 'online-only', cappedByPolicy: true });
      expect(e.because).toContain("limited by the project's online-only policy");
    }
    // At or below the cap, the policy changes nothing and is not named.
    for (const r of ['online-only', 'metadata'] as const) {
      const rules: SyncRule[] = [{ id: 'all', scope: { kind: 'all' }, residency: r }];
      expect(effectiveSync(world, rules, 'w', [ms('w', 'p2', null)], label)).toMatchObject({ residency: r, cappedByPolicy: false });
    }
    // The cap applies through any authorized path in an online-only project, even when another path selects more.
    const rules: SyncRule[] = [{ id: 'proj', scope: { kind: 'project', projectId: 'p1' }, residency: 'offline' }, { id: 'p2', scope: { kind: 'project', projectId: 'p2' }, residency: 'metadata' }];
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', null), ms('w', 'p2', null)], label)).toMatchObject({ residency: 'online-only', ruleId: 'proj', cappedByPolicy: true });
  });

  it('orders residency as excluded < metadata only < online only < on demand < always offline across paths (D-47 rule 1)', () => {
    expect(RESIDENCY_ORDER).toEqual(['not-synced', 'metadata', 'online-only', 'on-demand', 'offline']);
    const pair = (a: SyncRule['residency'], b: SyncRule['residency']) => effectiveSync(world, [
      { id: 'top', scope: { kind: 'collection', collectionId: 'c1', includeDescendants: false }, residency: a },
      { id: 'proj', scope: { kind: 'project', projectId: 'p1' }, residency: b },
    ], 'w', [ms('w', 'p1', 'c1'), ms('w', 'p1', null)], label).residency;
    expect(pair('online-only', 'metadata')).toBe('online-only');
    expect(pair('online-only', 'on-demand')).toBe('on-demand');
    expect(pair('offline', 'online-only')).toBe('offline');
    expect(pair('excluded', 'online-only')).toBe('online-only');
  });

  it('says whether the setting is the paper\'s own or inherited, and names the path that still selects an excluded paper (D-47 rules 2 and 5)', () => {
    const own = effectiveSync(world, [{ id: 'paper', scope: { kind: 'paper', workId: 'w' }, residency: 'online-only' }], 'w', [ms('w', 'p1', null)], label);
    expect(own).toMatchObject({ because: 'paper', inherited: false });
    const rules: SyncRule[] = [
      { id: 'proj', scope: { kind: 'project', projectId: 'p1' }, residency: 'on-demand' },
      { id: 'ex', scope: { kind: 'collection', collectionId: 'c2', includeDescendants: true }, residency: 'excluded' },
    ];
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', null)], label)).toMatchObject({ because: 'Inherited from proj', inherited: true });
    const both = effectiveSync(world, rules, 'w', [ms('w', 'p1', 'c3'), ms('w', 'p1', null)], label);
    expect(both).toMatchObject({ residency: 'on-demand', ruleId: 'proj' });
    expect(both.because).toBe('Inherited from proj; excluded by ex, but this path still selects it');
    expect(effectiveSync(world, rules, 'w', [ms('w', 'p1', 'c3')], label)).toMatchObject({ residency: 'not-synced', because: 'Excluded by ex', ruleId: 'ex' });
  });

  it('nothing is selected without an authorized path', () => {
    const rules: SyncRule[] = [{ id: 'all', scope: { kind: 'all' }, residency: 'offline' }];
    expect(effectiveSync(world, rules, 'w', [], label).residency).toBe('not-synced');
  });

  it('widening requests a backfill; narrowing evicts clean copies only', () => {
    const e = (r: EffectiveSync['residency']): EffectiveSync => ({ residency: r, because: '', ruleId: null, cappedByPolicy: false });
    const before = new Map([['a', e('metadata')], ['b', e('offline')], ['c', e('offline')]]);
    const after = new Map([['a', e('offline')], ['b', e('metadata')], ['c', e('metadata')]]);
    expect(backfillNeeded(before, after)).toEqual(['a']);
    expect(evictable(before, after, new Set(['c']))).toEqual({ evict: ['b'], keptDirty: ['c'] });
  });

  it('lowering from on demand or always offline to a setting without copies evicts clean copies; between the two, the copy stays as cache (D-47 rule 4)', () => {
    const e = (r: EffectiveSync['residency']): EffectiveSync => ({ residency: r, because: '', ruleId: null, cappedByPolicy: false });
    const before = new Map([['a', e('on-demand')], ['b', e('offline')], ['c', e('on-demand')], ['d', e('online-only')], ['f', e('offline')]]);
    const after = new Map([['a', e('online-only')], ['b', e('on-demand')], ['c', e('metadata')], ['d', e('metadata')], ['f', e('not-synced')]]);
    expect(evictable(before, after, new Set(['c']))).toEqual({ evict: ['a', 'f'], keptDirty: ['c'] });
    expect(backfillNeeded(new Map([['x', e('metadata')]]), new Map([['x', e('online-only')]]))).toEqual(['x']);
  });
});

describe('revocation (review P0-4)', () => {
  const self = { workspaceId: 'ws', memberId: 'm1', deviceId: 'd1' };
  const accept = async (_text: string, signature: string) => signature === 'sig';
  const reduced = (epoch: number, ...removedProjectIds: string[]) => unsignedRevocationForSimulation({ kind: 'scope-reduced' as const, workspaceId: 'ws', epoch, removedProjectIds });
  const signed = (epoch: number, removedProjectIds: string[], signature = 'sig', over: Record<string, unknown> = {}) => ({
    statement: { v: 1, kind: 'scope-reduced', workspaceId: 'ws', memberId: 'm1', deviceId: 'd1', epoch, removedProjectIds, issuedAt: '2026-12-18T09:00:00Z', ...over },
    signature,
  });
  /** A manifest as the server sends it, checked as the client checks it. */
  const scope = async (epoch: number, projects: Record<string, number>, statements: unknown[] = []) => (await verifyScope({ epoch, projects, statements }, self, accept))!;

  it('a timeout, a refusal or an expired sign-in never locks or deletes', async () => {
    const s = applyScope(INITIAL_ACCESS, await scope(3, { p: 1, q: 1 })).state;
    for (const signal of [{ kind: 'network-timeout' as const }, { kind: 'refused' as const }, { kind: 'session-expired' as const }]) {
      const r = applySignal(s, signal);
      expect(r.state).toBe(s);
      expect(r.purgeProjectIds).toEqual([]);
      expect(r.action.action).not.toBe('lock');
    }
    expect(applySignal(s, { kind: 'session-expired' }).action.action).toBe('reauthenticate');
  });

  it('applies the first scope of a new device whatever its epoch, and a project given without a change of epoch (review M12-01)', async () => {
    const first = applyScope(INITIAL_ACCESS, await scope(5, { p: 2, q: 5 }));
    expect(first.state).toMatchObject({ appliedEpoch: 5, held: { p: 2, q: 5 } });
    // Project n is given at epoch 5: nothing was taken away, so the epoch does not move. The answer still applies.
    const gained = applyScope(first.state, await scope(5, { p: 2, q: 5, n: 5 }));
    expect(gained.state.held).toEqual({ p: 2, q: 5, n: 5 });
    // n is taken away at epoch 6: the signed statement locks and purges it.
    const cut = applySignal(gained.state, reduced(6, 'n'));
    expect(cut.action).toMatchObject({ action: 'lock', scope: 'projects', workspaceId: 'ws', projectIds: ['n'] });
    expect(cut.purgeProjectIds).toEqual(['n']);
    // The same through a scope that no longer lists n: locked at once, purged with its statement.
    const dropped = applyScope(gained.state, await scope(6, { p: 2, q: 5 }));
    expect(dropped).toMatchObject({ lockedProjectIds: ['n'], purgeProjectIds: [] });
    expect(dropped.state.awaiting).toEqual({ n: 5 });
  });

  it('purges a project with a statement that arrives after the scope that dropped it, by refusal or by a later scope (review M12-02)', async () => {
    const s = applyScope(INITIAL_ACCESS, await scope(5, { p: 2, q: 5 })).state;
    const dropped = applyScope(s, await scope(6, { q: 5 })).state;
    expect(dropped.awaiting).toEqual({ p: 2 });
    const late = applySignal(dropped, reduced(6, 'p'));
    expect(late.purgeProjectIds).toEqual(['p']);
    expect(late.state).toMatchObject({ awaiting: {}, removed: { p: 6 } });
    const viaScope = applyScope(dropped, await scope(7, { q: 5 }, [signed(6, ['p'])]));
    expect(viaScope).toMatchObject({ purgeProjectIds: ['p'], lockedProjectIds: [] });
    // A statement that does not verify is not believed: p stays locked, awaiting.
    const forged = applyScope(dropped, await scope(7, { q: 5 }, [signed(6, ['p'], 'forged')]));
    expect(forged.purgeProjectIds).toEqual([]);
    expect(forged.state.awaiting).toEqual({ p: 2 });
  });

  it('ignores a replayed statement once applied, and one older than renewed access, with or without a scope between (review M12-02)', async () => {
    const s = applyScope(INITIAL_ACCESS, await scope(5, { p: 2, q: 2 })).state;
    const cut = applySignal(s, reduced(8, 'p'));
    expect(cut.purgeProjectIds).toEqual(['p']);
    // The same statement again: already applied.
    expect(applySignal(cut.state, reduced(8, 'p'))).toMatchObject({ state: cut.state, purgeProjectIds: [], action: { action: 'keep-working-offline' } });
    // p given again at 10; the epoch-8 statement replayed changes nothing.
    const renewed = applyScope(cut.state, await scope(10, { p: 10, q: 2 })).state;
    expect(renewed.held).toEqual({ p: 10, q: 2 });
    expect(applySignal(renewed, reduced(8, 'p')).purgeProjectIds).toEqual([]);
    // A device that never saw the gap: removed at 5, given again at 7, first scope at 7. The epoch-5 statement is old.
    const late = applyScope(INITIAL_ACCESS, await scope(7, { p: 7 })).state;
    expect(applySignal(late, reduced(5, 'p')).purgeProjectIds).toEqual([]);
    // A project not held is not locked.
    expect(applySignal(renewed, reduced(11, 'z')).action.action).toBe('keep-working-offline');
  });

  it('unlocks a project listed again, ignores older scopes and outdated listings', async () => {
    const s = applyScope(INITIAL_ACCESS, await scope(5, { p: 2, q: 2 })).state;
    const dropped = applyScope(s, await scope(5, { q: 2 })).state;
    expect(applyScope(dropped, await scope(5, { p: 2, q: 2 }))).toMatchObject({ unlockedProjectIds: ['p'], state: { held: { p: 2, q: 2 }, awaiting: {} } });
    // An older scope is stale.
    expect(applyScope(dropped, await scope(4, {})).state).toBe(dropped);
    // A listing of p given at 2, after p was removed at 8, is outdated: p is not held again.
    const removed = applySignal(s, reduced(8, 'p')).state;
    expect(applyScope(removed, await scope(8, { p: 2, q: 2 })).state.held).toEqual({ q: 2 });
  });

  it('a device or membership revocation locks and purges the whole workspace once, naming it', async () => {
    const s = applyScope(INITIAL_ACCESS, await scope(3, { p: 1, q: 1 })).state;
    const dev = applySignal(s, unsignedRevocationForSimulation({ kind: 'device-revoked', workspaceId: 'ws', epoch: 4 }));
    expect(dev.action).toMatchObject({ action: 'lock', scope: 'device', workspaceId: 'ws' });
    expect(dev.purgeProjectIds).toEqual(['p', 'q']);
    expect(applySignal(s, unsignedRevocationForSimulation({ kind: 'membership-removed', workspaceId: 'ws', epoch: 4 })).action).toMatchObject({ action: 'lock', scope: 'workspace', workspaceId: 'ws' });
    // Replayed, or older than the applied scope: ignored. No scope applies after it.
    expect(applySignal(dev.state, unsignedRevocationForSimulation({ kind: 'device-revoked', workspaceId: 'ws', epoch: 4 })).purgeProjectIds).toEqual([]);
    expect(applySignal(s, unsignedRevocationForSimulation({ kind: 'device-revoked', workspaceId: 'ws', epoch: 2 })).action.action).toBe('keep-working-offline');
    expect(applyScope(dev.state, await scope(5, { p: 1 })).state).toBe(dev.state);
  });

  it('checks a manifest: malformed ones are refused, and only verified statements for this client are kept', async () => {
    for (const bad of [null, [], { epoch: -1, projects: {}, statements: [] }, { epoch: 3, projects: { p: 4 }, statements: [] }, { epoch: 3, projects: [], statements: [] }, { epoch: 3, projects: {}, statements: {} }]) {
      expect(await verifyScope(bad, self, accept), JSON.stringify(bad)).toBeNull();
    }
    const m = await verifyScope({ epoch: 9, projects: { q: 2 }, statements: [signed(8, ['p']), signed(8, ['x'], 'bad'), signed(8, ['y'], 'sig', { workspaceId: 'other' }), signed(10, ['z']), signed(8, [], 'sig', { kind: 'membership-removed' }), 'junk'] }, self, accept);
    expect(m!.statements).toEqual([reduced(8, 'p')]);
    // A verifier that throws verifies nothing.
    const throwing = await verifyScope({ epoch: 9, projects: {}, statements: [signed(8, ['p'])] }, self, async () => { throw new Error('key store unavailable'); });
    expect(throwing!.statements).toEqual([]);
  });

  it('refuses project names that plain objects already carry, in a manifest and in a statement (review M13-05)', async () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(await verifyScope(JSON.parse(`{"epoch": 3, "projects": {"${name}": 1}, "statements": []}`), self, accept), name).toBeNull();
      expect((await verifyScope({ epoch: 9, projects: {}, statements: [signed(8, [name])] }, self, accept))!.statements, name).toEqual([]);
    }
    // A statement naming such a project, were it believed, hits nothing the device holds.
    const s = applyScope(INITIAL_ACCESS, await scope(3, { p: 1 })).state;
    expect(applySignal(s, reduced(5, 'constructor')).purgeProjectIds).toEqual([]);
    expect(applySignal(s, reduced(5, 'constructor')).state).toBe(s);
  });

  it('a manifest that renews a project and states its reduction at the same epoch purges the old copy and holds the project (review M13-05, D-46)', async () => {
    const s = applyScope(INITIAL_ACCESS, await scope(2, { p: 2 })).state;
    const r = applyScope(s, await scope(5, { p: 5 }, [signed(5, ['p'])]));
    // The reduction is newer than the access the device held (2): what it held of p is purged (own-notes policy);
    // the listing renews access from 5, so p is held again, and the same statement then does nothing.
    expect(r.purgeProjectIds).toEqual(['p']);
    expect(r.state.held).toEqual({ p: 5 });
    expect(r.unlockedProjectIds).toEqual([]);
    expect(applySignal(r.state, reduced(5, 'p')).purgeProjectIds).toEqual([]);
  });

  it('outbox operations on locked records are quarantined, others kept', () => {
    const op = (recordId: string) => ({ opId: recordId, recordKind: 'wiki' as const, recordId, baseVersion: 1, summary: '', createdAt: '', payload: null, state: 'pending' as const });
    const r = quarantineOutbox([op('locked'), op('mine')], new Set(['locked']));
    expect(r.keep.map((o) => o.recordId)).toEqual(['mine']);
    expect(r.quarantined).toEqual([{ ...op('locked'), state: 'quarantined' }]);
  });
});

describe('the revocation signal and offline authorization (BACKLOG B-07)', () => {
  const self = { workspaceId: 'ws', memberId: 'm1', deviceId: 'd1' };
  const statement = (over: Record<string, unknown> = {}) => ({ v: 1, kind: 'membership-removed', workspaceId: 'ws', memberId: 'm1', deviceId: 'd1', epoch: 5, removedProjectIds: [], issuedAt: '2026-12-18T09:00:00Z', ...over });
  const answer = (over: Partial<ServerAnswer> = {}, body: unknown = { code: REVOKED_CODE, statement: statement(), signature: 'sig' }): ServerAnswer => ({ status: 403, contentType: 'application/json; charset=utf-8', body, ...over });
  /** A verifier that records the text it was asked about and accepts only `sig` over the statement it expects. */
  const verifier = (good = true) => {
    const asked: string[] = [];
    const verify: VerifySignature = async (text, sig) => {
      asked.push(text);
      return good && sig === 'sig';
    };
    return { verify, asked };
  };
  const signal = (a: ServerAnswer, good = true) => signalFromAnswer(a, self, verifier(good).verify);

  it('believes only a statement for this workspace, member and device whose signature verifies over its own text', async () => {
    expect(await signal(answer())).toEqual({ kind: 'membership-removed', workspaceId: 'ws', epoch: 5 });
    expect(await signal(answer({}, { code: REVOKED_CODE, statement: statement({ kind: 'device-revoked' }), signature: 'sig' }))).toEqual({ kind: 'device-revoked', workspaceId: 'ws', epoch: 5 });
    expect(await signal(answer({}, { code: REVOKED_CODE, statement: statement({ kind: 'scope-reduced', removedProjectIds: ['p2', 'p1'] }), signature: 'sig' }))).toEqual({ kind: 'scope-reduced', workspaceId: 'ws', epoch: 5, removedProjectIds: ['p2', 'p1'] });
    // The text verified is exactly the statement interpreted (review M11-09).
    const v = verifier();
    await signalFromAnswer(answer(), self, v.verify);
    expect(v.asked).toEqual([statementText(statement() as never)]);
    // Not believed: a signature that does not verify or is missing, another member, another device, another workspace.
    expect(await signal(answer(), false)).toEqual({ kind: 'refused' });
    expect(await signal(answer({}, { code: REVOKED_CODE, statement: statement() }))).toEqual({ kind: 'refused' });
    expect(await signal(answer({}, { code: REVOKED_CODE, statement: statement({ memberId: 'm2' }), signature: 'sig' }))).toEqual({ kind: 'refused' });
    expect(await signal(answer({}, { code: REVOKED_CODE, statement: statement({ kind: 'device-revoked', deviceId: 'd2' }), signature: 'sig' }))).toEqual({ kind: 'refused' });
    expect(await signal(answer({}, { code: REVOKED_CODE, statement: statement({ workspaceId: 'other' }), signature: 'sig' }))).toEqual({ kind: 'refused' });
    // A membership removal names the member, whichever device asks: another device of the same member is locked too.
    expect(await signal(answer({}, { code: REVOKED_CODE, statement: statement({ deviceId: 'd2' }), signature: 'sig' }))).toEqual({ kind: 'membership-removed', workspaceId: 'ws', epoch: 5 });
    // Malformed statements and bodies (review M11-08).
    for (const bad of [statement({ v: 2 }), statement({ epoch: -1 }), statement({ epoch: 1.5 }), statement({ kind: 'scope-reduced', removedProjectIds: [] }), statement({ removedProjectIds: [1] }), statement({ kind: 'device-revoked', removedProjectIds: ['p'] }), statement({ removedProjectIds: ['p'] }), null]) {
      expect(await signal(answer({}, { code: REVOKED_CODE, statement: bad, signature: 'sig' }))).toEqual({ kind: 'refused' });
    }
    for (const body of ['revoked', [REVOKED_CODE, statement()], null, 42]) expect(await signal(answer({}, body))).toEqual({ kind: 'refused' });
    // A verifier that throws verifies nothing (review M12-12).
    expect(await signalFromAnswer(answer(), self, async () => { throw new Error('no key'); })).toEqual({ kind: 'refused' });
  });

  it('treats an expired sign-in, a portal page, a server error, no answer and a plain refusal as no revocation', async () => {
    expect(await signal(answer({ status: 401 }))).toEqual({ kind: 'session-expired' });
    expect(await signal(answer({ status: 200, contentType: 'text/html' }, '<html>Sign in to the Wi-Fi</html>'))).toEqual({ kind: 'network-timeout' });
    expect(await signal(answer({ status: 403, contentType: 'text/html' }, '<html>Forbidden</html>'))).toEqual({ kind: 'refused' });
    expect(await signal(answer({ status: 403 }, { code: 'forbidden' }))).toEqual({ kind: 'refused' });
    expect(await signal(answer({ status: 503 }))).toEqual({ kind: 'network-timeout' });
    expect(await signal(answer({ status: null }))).toEqual({ kind: 'network-timeout' });
    // Each locks nothing.
    for (const s of [{ kind: 'network-timeout' as const }, { kind: 'session-expired' as const }, { kind: 'refused' as const }]) expect(applySignal({ ...INITIAL_ACCESS, held: { p: 1 } }, s).action.action).not.toBe('lock');
  });

  it('signs a canonical text that does not depend on the order of projects', () => {
    const a = statementText(statement({ kind: 'scope-reduced', removedProjectIds: ['b', 'a'] }) as never);
    const b = statementText(statement({ kind: 'scope-reduced', removedProjectIds: ['a', 'b'] }) as never);
    expect(a).toBe(b);
    expect(a).toContain('researchbase-revocation');
    expect(statementText(statement({ epoch: 6 }) as never)).not.toBe(statementText(statement() as never));
  });

  it('bounds the offline period and locks, without deleting, when it ends', () => {
    expect(offlineDays({ onlineOnly: false })).toBe(OFFLINE_DAYS.default);
    expect(offlineDays({ onlineOnly: false, offlineDays: 500 })).toBe(OFFLINE_DAYS.max);
    expect(offlineDays({ onlineOnly: false, offlineDays: 0 })).toBe(OFFLINE_DAYS.min);
    expect(offlineDays({ onlineOnly: true, offlineDays: 30 })).toBe(0);
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-12-18T00:00:00Z', 30)).toEqual({ usable: true, until: '2026-12-31T00:00:00.000Z' });
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z', 30)).toEqual({ usable: false, reason: 'offline-period-ended' });
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-11-01T00:00:00Z', 30)).toEqual({ usable: false, reason: 'clock-set-back' });
    // A clock set back to within the period, but before a time the device has already seen, locks too (review M11-09).
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z', 30, '2026-12-20T00:00:00Z')).toEqual({ usable: false, reason: 'clock-set-back' });
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-12-21T00:00:00Z', 30, '2026-12-20T00:00:00Z')).toMatchObject({ usable: true });
    expect(offlineAccess(null, '2026-12-18T00:00:00Z', 30)).toEqual({ usable: false, reason: 'never-authorized' });
    // A clock a little behind the recorded times is tolerated; more is not; an unreadable recorded time locks (review M12-12).
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-11-30T23:58:00Z', 30)).toMatchObject({ usable: true });
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-11-30T23:54:00Z', 30)).toEqual({ usable: false, reason: 'clock-set-back' });
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-12-05T00:00:00Z', 30, 'not a time')).toEqual({ usable: false, reason: 'clock-set-back' });
    expect(offlineAccess('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z', 0)).toEqual({ usable: false, reason: 'online-only' });
    expect(afterLock('offline-period-ended', 'discard')).toEqual({ purge: false, keepOwnNotes: 'unchanged', unlockOnContact: true });
    expect(afterLock('restored-backup', 'keep-text')).toEqual({ purge: false, keepOwnNotes: 'unchanged', unlockOnContact: true });
    expect(afterLock('revoked', 'keep-text')).toEqual({ purge: true, keepOwnNotes: 'keep-text', unlockOnContact: false });
  });
});
