import type { PolicyWorld } from './access';
import { authorizeShared, type SharedAction, type SharedKind, type SharedRecord } from './shared';
import type { Member, Project, Role } from '../types';

const ROLES: Role[] = ['owner', 'admin', 'researcher', 'contributor', 'viewer'];
const at = { workspaceId: 'ws', description: '', goal: '', roleOverrides: {}, aiPolicy: 'disabled' as const, onlineOnly: false, createdAt: '', color: '' };

/** One member per role; project A for everyone, project B for the owner and the researcher; one paper in both. */
function world(): PolicyWorld {
  const member = (role: Role): Member => ({ id: role, name: role, initials: '', role, email: '', status: 'active', devices: [{ id: `d-${role}`, label: '', state: 'active', lastSeen: '' }] });
  const project = (id: string, over: Partial<Project>): Project => ({ ...at, id, name: id, ownerId: 'owner', visibility: 'group', selectedMemberIds: [], ...over });
  return {
    workspaces: [{ id: 'ws', name: '', kind: 'group', authority: 'group-server', revocationEpoch: 0 }],
    members: ROLES.map(member), workspaceMembers: Object.fromEntries(ROLES.map((r) => [r, ['ws']])),
    projects: [project('A', {}), project('B', { visibility: 'selected', selectedMemberIds: ['researcher'] })],
    collections: [], works: [{ id: 'w', workspaceId: 'ws' } as never], versions: [], grants: [],
    memberships: ['A', 'B'].map((projectId) => ({ workId: 'w', projectId, collectionId: null, addedBy: '', addedAt: '' })),
    annotations: [],
  };
}
const P = (id: string) => ({ memberId: id, deviceId: `d-${id}` });
const rec = (kind: SharedKind, over: Partial<SharedRecord> = {}): SharedRecord => ({ id: 'r', kind, projectId: 'A', authorId: 'contributor', workId: null, ...(kind === 'comment' ? { on: { kind: 'discussion', id: 'talk' } } : {}), ...over });
const talk = rec('discussion', { id: 'talk' });
const NOTES = [['a-in-A', 'A'], ['a-in-B', 'B'], ['a-removed', 'A', 'researcher']].map(([id, projectId, removedBy]) => rec('shared-annotation', { id: id!, projectId: projectId!, workId: 'w', authorId: 'researcher', ...(removedBy ? { removedBy } : {}) }));
const ask = (who: string, action: SharedAction, r: SharedRecord, all: SharedRecord[] = [talk], w = world()) => authorizeShared(w, P(who), action, r, (id) => [...all, ...NOTES].find((x) => x.id === id) ?? null);
const who = (action: SharedAction, r: SharedRecord) => ROLES.filter((m) => ask(m, action, r).allow);
const EDITORS = ['owner', 'admin', 'researcher', 'contributor'];

describe('the shared work of a project', () => {
  it('follows the roles: everyone there reads; pages and sessions are the project’s, words are their author’s', () => {
    for (const kind of ['page', 'discussion', 'comment', 'session'] as const) {
      const r = rec(kind);
      expect(who('read', r), kind).toEqual(ROLES);
      expect(who('create', r), kind).toEqual(EDITORS);
      expect(who('restore', r), kind).toEqual([]);
    }
    for (const kind of ['page', 'session'] as const) {
      for (const action of ['edit', 'remove'] as const) expect(who(action, rec(kind)), `${action} ${kind}`).toEqual(EDITORS);
      expect(who('restore', rec(kind, { removedBy: 'admin' }))).toEqual(EDITORS);
    }
    expect(who('edit', rec('discussion'))).toEqual(EDITORS);
    expect(who('edit', rec('comment'))).toEqual(['contributor']);
    for (const kind of ['discussion', 'comment'] as const) expect(who('remove', rec(kind))).toEqual(['owner', 'admin', 'contributor']);
  });

  it('asks an annotation’s own rules', () => {
    const note = rec('shared-annotation', { workId: 'w' });
    expect(who('read', note)).toEqual(ROLES);
    expect(who('create', note)).toEqual(EDITORS);
    expect(who('edit', note)).toEqual(['contributor']);
    expect(who('remove', note)).toEqual(['owner', 'admin', 'contributor']);
    expect(who('read', { ...note, removedBy: 'contributor' })).toEqual(['owner', 'admin', 'contributor']);
    expect(who('restore', { ...note, removedBy: 'contributor' })).toEqual(['contributor']);
    expect(who('restore', { ...note, removedBy: 'admin' })).toEqual(['owner', 'admin']);
    for (const action of ['read', 'create', 'edit'] as const) {
      expect(who(action, { ...note, workId: null })).toEqual([]);
      expect(ask('contributor', action, { ...note, projectId: 'B' })).toMatchObject({ code: 'not-found' });
    }
  });

  it('lets an author withdraw their words after their role was lowered, but not change or bring them back', () => {
    const mine = rec('comment', { authorId: 'viewer' });
    expect(ask('viewer', 'remove', mine).allow).toBe(true);
    expect(ask('viewer', 'edit', mine)).toMatchObject({ code: 'forbidden' });
    expect(ask('viewer', 'restore', { ...mine, removedBy: 'viewer' })).toMatchObject({ code: 'forbidden' });
    // A shared note the same (review M27-06).
    const note = rec('shared-annotation', { authorId: 'viewer', workId: 'w' });
    expect(ask('viewer', 'remove', note).allow).toBe(true);
    expect(ask('viewer', 'edit', note)).toMatchObject({ code: 'forbidden' });
  });

  it('hides removed words from everyone but their author and the moderators, and gives them back only to who removed them', () => {
    for (const kind of ['discussion', 'comment'] as const) {
      const withdrawn = rec(kind, { removedBy: 'contributor' });
      expect(who('read', withdrawn)).toEqual(['owner', 'admin', 'contributor']);
      expect(who('restore', withdrawn)).toEqual(['contributor']);
      for (const action of ['read', 'edit', 'remove', 'restore'] as const) expect(ask('researcher', action, withdrawn)).toMatchObject({ code: 'not-found' });
      const moderated = rec(kind, { removedBy: 'admin' });
      expect(who('restore', moderated)).toEqual(['owner', 'admin']);
      for (const action of ['edit', 'remove', 'create'] as const) expect(who(action, moderated)).toEqual([]);
    }
    // A removed page stays known, as a removed paper does.
    expect(who('read', rec('page', { removedBy: 'admin' }))).toEqual(ROLES);
  });

  it('keeps two projects with one paper apart (TC-ACL-03)', () => {
    const inB = rec('discussion', { projectId: 'B', workId: 'w', authorId: 'researcher' });
    expect(who('read', inB)).toEqual(['owner', 'researcher']);
    for (const action of ['read', 'create', 'edit', 'remove', 'restore'] as const) expect(ask('contributor', action, inB)).toMatchObject({ code: 'not-found' });
    // The paper left project B: its discussion there is out of reach, though both still read the paper in A.
    const w = world();
    w.memberships = w.memberships.filter((m) => m.projectId === 'A');
    expect(ask('researcher', 'read', inB, [talk], w)).toMatchObject({ code: 'not-found' });
    expect(ask('researcher', 'read', { ...inB, projectId: 'A' }, [talk], w).allow).toBe(true);
  });

  it('reaches a comment only with what it is about, in the same project', () => {
    const on = (kind: 'shared-annotation' | 'page' | 'discussion', id: string) => rec('comment', { on: { kind, id } });
    expect(who('read', on('shared-annotation', 'a-in-A'))).toEqual(ROLES);
    for (const id of ['a-in-B', 'none']) expect(who('read', on('shared-annotation', id)), id).toEqual([]);
    // Removed, it is discussed by nobody; its author and the moderators still reach what was said, and can remove it.
    const gone = [{ ...talk, removedBy: 'contributor' }];
    for (const [r, all] of [[on('shared-annotation', 'a-removed'), [talk]], [on('discussion', 'talk'), gone]] as const) {
      for (const action of ['create', 'edit', 'restore'] as const) for (const m of ROLES) expect(ask(m, action, r, [...all]).allow, `${m} ${action}`).toBe(false);
    }
    expect(ROLES.filter((m) => ask(m, 'read', on('shared-annotation', 'a-removed')).allow)).toEqual(['owner', 'admin', 'researcher']);
    expect(ROLES.filter((m) => ask(m, 'remove', on('discussion', 'talk'), gone).allow)).toEqual(['owner', 'admin', 'contributor']);
    expect(ask('contributor', 'read', on('discussion', 'talk'), [{ ...talk, projectId: 'B' }])).toMatchObject({ code: 'not-found' });
    // Also for someone who reads both projects.
    expect(ask('researcher', 'read', on('discussion', 'talk'), [{ ...talk, projectId: 'B' }])).toMatchObject({ code: 'not-found' });
    expect(ask('contributor', 'read', on('page', 'talk'))).toMatchObject({ code: 'not-found' });
    expect(ask('researcher', 'read', on('discussion', 'talk'), [{ ...talk, removedBy: 'contributor' }])).toMatchObject({ code: 'not-found' });
    const { on: _on, ...bare } = rec('comment');
    expect(ask('owner', 'read', bare)).toMatchObject({ code: 'not-found' });
  });

  it('is closed to removed members and devices', () => {
    for (const p of [{ memberId: 'nobody', deviceId: 'd' }, { memberId: 'owner', deviceId: 'lost' }]) {
      expect(authorizeShared(world(), p, 'read', talk, () => null)).toMatchObject({ allow: false, code: 'inactive' });
    }
  });
});
