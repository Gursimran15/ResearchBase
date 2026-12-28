import { authorize, authorizeMove, authorizeCreateSharedAnnotation, authorizeShareAnnotation, projectAnnotation, projectWork, QUOTE_WITHOUT_FILE, type Action, type Decision, type PolicyWorld } from './access';
import type { Annotation, Collection, FileGrant, Member, Membership, Project, Work, WorkVersion } from '../types';

/** Two projects share one paper with different file versions and audiences (review P0-1 check). */
function world(): PolicyWorld {
  const member = (id: string, role: Member['role'], devState: 'active' | 'revoked' = 'active', status: Member['status'] = 'active'): Member => ({
    id, name: id, initials: id.slice(0, 2), role, email: `${id}@x.example`, status, devices: [{ id: `d-${id}`, label: 'd', state: devState, lastSeen: '' }],
  });
  const project = (id: string, over: Partial<Project> = {}): Project => ({
    id, workspaceId: 'ws', name: id, description: '', goal: '', ownerId: 'owner', visibility: 'group', selectedMemberIds: [], roleOverrides: {}, aiPolicy: 'local-only', onlineOnly: false, createdAt: '', color: '', ...over,
  });
  const work: Work = { id: 'w1', workspaceId: 'ws', entryType: 'article', title: 'Shared paper', authors: [], year: 2024, venue: 'V', abstract: '', citationKey: 'k', keyAliases: [], keySource: 'user', status: 'published', tags: [], addedAt: '', addedBy: 'owner', importedFrom: 'pdf', hasBody: false, citationCount: 0, topics: [] };
  const versions: WorkVersion[] = [
    { id: 'v1', workId: 'w1', label: 'v1', fileHash: 'a', pages: 1, sizeMb: 1, addedAt: '', kind: 'pdf', fileName: 'a.pdf' },
    { id: 'v2', workId: 'w1', label: 'v2', fileHash: 'b', pages: 1, sizeMb: 1, addedAt: '', kind: 'pdf', fileName: 'b.pdf' },
  ];
  const grants: FileGrant[] = [
    { id: 'g1', versionId: 'v1', projectId: 'pA', state: 'shared', rightsBasis: 'open-licence', licence: 'CC BY 4.0', approvedBy: 'owner', approvedAt: '', note: '' },
    { id: 'g2', versionId: 'v2', projectId: 'pB', state: 'shared', rightsBasis: 'own-work', licence: '', approvedBy: 'owner', approvedAt: '', note: '' },
  ];
  const memberships: Membership[] = [
    { workId: 'w1', projectId: 'pA', collectionId: 'cA', addedBy: 'owner', addedAt: '' },
    { workId: 'w1', projectId: 'pB', collectionId: null, addedBy: 'owner', addedAt: '' },
  ];
  const collections: Collection[] = [
    { id: 'cA', projectId: 'pA', parentId: null, name: 'A', restrictedTo: null },
    { id: 'cR', projectId: 'pA', parentId: null, name: 'Restricted', restrictedTo: ['alice'] },
    { id: 'cR2', projectId: 'pA', parentId: 'cR', name: 'Nested in restricted', restrictedTo: null },
  ];
  const annotations: Annotation[] = [
    { id: 'aPriv', workId: 'w1', authorId: 'alice', anchor: { versionId: 'v1', pieceId: 'p', quote: '', prefix: '', suffix: '', start: 0, end: 0, page: 1 }, category: 'note', body: 'private', audience: { kind: 'private' }, createdAt: '', replies: [] },
    { id: 'aB', workId: 'w1', authorId: 'alice', anchor: { versionId: 'v2', pieceId: 'p', quote: '', prefix: '', suffix: '', start: 0, end: 0, page: 1 }, category: 'note', body: 'shared with B', audience: { kind: 'project', projectId: 'pB' }, createdAt: '', replies: [] },
  ];
  return {
    workspaces: [{ id: 'ws', name: 'W', kind: 'group', authority: 'group-server', revocationEpoch: 1 }],
    members: [member('owner', 'owner'), member('alice', 'researcher'), member('bob', 'contributor'), member('vic', 'viewer'), member('rev', 'researcher', 'revoked'), member('gone', 'researcher', 'active', 'removed'), member('outsider', 'researcher'), member('ria', 'researcher')],
    workspaceMembers: { owner: ['ws'], alice: ['ws'], bob: ['ws'], vic: ['ws'], ria: ['ws'], rev: ['ws'], gone: [], outsider: [] },
    projects: [project('pA'), project('pB', { visibility: 'selected', selectedMemberIds: ['alice'] }), project('pPriv', { visibility: 'private', ownerId: 'alice' })],
    collections,
    memberships,
    works: [work],
    versions,
    grants,
    annotations,
  };
}

const P = (id: string) => ({ memberId: id, deviceId: `d-${id}` });

describe('authorize (review P0-1)', () => {
  it('denies by default for unknown members, removed members and revoked devices', () => {
    const w = world();
    expect(authorize(w, P('rev'), 'read', { kind: 'work', id: 'w1' }).allow).toBe(false);
    expect(authorize(w, P('gone'), 'read', { kind: 'work', id: 'w1' }).allow).toBe(false);
    expect(authorize(w, { memberId: 'alice', deviceId: 'stolen' }, 'read', { kind: 'work', id: 'w1' }).allow).toBe(false);
    expect(authorize(w, P('outsider'), 'read', { kind: 'work', id: 'w1' })).toMatchObject({ allow: false, code: 'not-found' });
  });

  it('a member of project A only gets A’s file version, never B’s restricted one', () => {
    const w = world();
    expect(authorize(w, P('bob'), 'download-file', { kind: 'version', id: 'v1' }).allow).toBe(true);
    const d = authorize(w, P('bob'), 'download-file', { kind: 'version', id: 'v2' });
    expect(d.allow).toBe(false);
    const proj = projectWork(w, P('bob'), 'w1')!;
    expect(proj.projectIds).toEqual(['pA']);
    // No bytes, hash or reference for a version granted only to another project.
    expect(proj.versions.map((v) => v.version.id)).toEqual(['v1']);
    expect(proj.versions[0]!.fileAvailable).toBe(true);
    expect(proj.versions[0]!.version.fileHash).toBe('a');
  });

  it('members who may share files see ungranted versions without their hash; link-only versions never expose it', () => {
    const w = world();
    w.grants = [{ id: 'gl', versionId: 'v1', projectId: 'pA', state: 'link-only', rightsBasis: 'unknown', licence: '', approvedBy: 'owner', approvedAt: '', note: '' }];
    const bob = projectWork(w, P('bob'), 'w1')!;
    expect(bob.versions.map((v) => [v.version.id, v.version.fileHash, v.fileAvailable])).toEqual([['v1', '', false]]);
    // alice (researcher, may grant files) sees both versions so she can share them, but no hashes.
    const alice = projectWork(w, P('alice'), 'w1')!;
    expect(alice.versions.map((v) => [v.version.id, v.version.fileHash])).toEqual([['v1', ''], ['v2', '']]);
  });

  it('a member who may share files does not learn of a version granted only in a project they cannot see (R2-05)', () => {
    const w = world();
    const ria = projectWork(w, P('ria'), 'w1')!;
    expect(ria.projectIds).toEqual(['pA']);
    expect(ria.versions.map((v) => v.version.id)).toEqual(['v1']);
  });

  it('metadata access confers no file rights', () => {
    const w = world();
    w.grants = [];
    expect(authorize(w, P('bob'), 'read', { kind: 'version', id: 'v1' }).allow).toBe(true);
    expect(authorize(w, P('bob'), 'download-file', { kind: 'version', id: 'v1' }).allow).toBe(false);
  });

  it('withdrawn grants stop downloads', () => {
    const w = world();
    w.grants = w.grants.map((g) => (g.id === 'g1' ? { ...g, state: 'withdrawn' } : g));
    expect(authorize(w, P('bob'), 'download-file', { kind: 'version', id: 'v1' }).allow).toBe(false);
  });

  it('private annotations are visible only to their author; project-shared ones only through that project', () => {
    const w = world();
    expect(authorize(w, P('alice'), 'read', { kind: 'annotation', id: 'aPriv' }).allow).toBe(true);
    expect(authorize(w, P('owner'), 'read', { kind: 'annotation', id: 'aPriv' })).toMatchObject({ allow: false, code: 'not-found' });
    expect(authorize(w, P('bob'), 'read', { kind: 'annotation', id: 'aB' })).toMatchObject({ allow: false, code: 'not-found' });
  });

  it('restrictions on ancestors apply to nested folders', () => {
    const w = world();
    expect(authorize(w, P('bob'), 'read', { kind: 'collection', id: 'cR2' }).allow).toBe(false);
    expect(authorize(w, P('alice'), 'read', { kind: 'collection', id: 'cR2' }).allow).toBe(true);
  });

  it('private projects are hidden from admins too: administration is not reading', () => {
    const w = world();
    expect(authorize(w, P('owner'), 'read', { kind: 'project', id: 'pPriv' }).allow).toBe(false);
    expect(authorize(w, P('alice'), 'read', { kind: 'project', id: 'pPriv' }).allow).toBe(true);
  });

  it('a project role override never grants workspace administration', () => {
    const w = world();
    w.projects = w.projects.map((p) => (p.id === 'pA' ? { ...p, roleOverrides: { bob: 'admin' } } : p));
    expect(authorize(w, P('bob'), 'edit-project', { kind: 'project', id: 'pA' }).allow).toBe(true);
    expect(authorize(w, P('bob'), 'manage-workspace-members', { kind: 'project', id: 'pA' }).allow).toBe(false);
    expect(authorize(w, P('bob'), 'export-workspace', { kind: 'workspace', id: 'ws' }).allow).toBe(false);
  });

  it('the project owner manages the project without gaining workspace administration', () => {
    const w = world();
    w.projects = w.projects.map((p) => (p.id === 'pA' ? { ...p, ownerId: 'bob' } : p));
    expect(authorize(w, P('bob'), 'edit-project', { kind: 'project', id: 'pA' }).allow).toBe(true);
    expect(authorize(w, P('bob'), 'manage-workspace-members', { kind: 'project', id: 'pA' }).allow).toBe(false);
    expect(authorize(w, P('alice'), 'edit-project', { kind: 'project', id: 'pA' }).allow).toBe(false);
  });

  it('roles limit actions', () => {
    const w = world();
    expect(authorize(w, P('vic'), 'comment', { kind: 'project', id: 'pA' }).allow).toBe(false);
    expect(authorize(w, P('bob'), 'grant-file', { kind: 'project', id: 'pA' }).allow).toBe(false);
    expect(authorize(w, P('alice'), 'grant-file', { kind: 'project', id: 'pA' }).allow).toBe(true);
  });

  it('moves need permission in both the old and the new scope', () => {
    const w = world();
    expect(authorizeMove(w, P('bob'), 'pA', 'pB').allow).toBe(false);
    expect(authorizeMove(w, P('alice'), 'pA', 'pB').allow).toBe(true);
  });

  it('denials for invisible targets do not distinguish existence', () => {
    const w = world();
    const missing = authorize(w, P('bob'), 'read', { kind: 'work', id: 'does-not-exist' });
    const hidden = authorize(w, P('outsider'), 'read', { kind: 'work', id: 'w1' });
    expect(missing).toEqual(hidden);
  });
});

const codeOf = (d: Decision) => (d.allow ? 'allow' : d.code);

describe('authorization details (BACKLOG B-06)', () => {
  /** Adds annotations shared with project A: one on version 1 (granted in A), one on version 2 (granted only in B). */
  function withShared(): PolicyWorld {
    const w = world();
    const long = 'q'.repeat(QUOTE_WITHOUT_FILE + 50);
    w.annotations.push(
      { id: 'aA1', workId: 'w1', authorId: 'alice', anchor: { versionId: 'v1', pieceId: 'p', quote: 'short quote', prefix: 'before', suffix: 'after', start: 4, end: 15, page: 2 }, category: 'claim', body: 'on v1', audience: { kind: 'project', projectId: 'pA' }, createdAt: '', replies: [] },
      { id: 'aA2', workId: 'w1', authorId: 'alice', anchor: { versionId: 'v2', pieceId: 'p', quote: long, prefix: 'before', suffix: 'after', start: 4, end: 400, page: 3 }, category: 'claim', body: 'on v2', audience: { kind: 'project', projectId: 'pA' }, createdAt: '', replies: [] },
      { id: 'aR', workId: 'w1', authorId: 'alice', anchor: { versionId: 'v2', pieceId: 'p', figureId: 'f1', page: 3, rect: { x: 0, y: 0, w: 0.5, h: 0.5 } }, category: 'evidence', body: 'a figure', audience: { kind: 'project', projectId: 'pA' }, createdAt: '', replies: [] },
    );
    return w;
  }

  it('extends the role matrix: editing, restoring and resolving for contributors up; file policy and withdrawal for owners and admins', () => {
    const w = world();
    const cases: [string, Action, boolean][] = [
      ['bob', 'edit-metadata', true], ['bob', 'restore-record', true], ['bob', 'resolve-conflict', true], ['bob', 'grant-file', false], ['bob', 'set-file-policy', false],
      ['vic', 'edit-metadata', false], ['vic', 'restore-record', false], ['vic', 'resolve-conflict', false],
      ['alice', 'grant-file', true], ['alice', 'set-file-policy', false], ['alice', 'withdraw-file-grant', false],
      ['owner', 'set-file-policy', true], ['owner', 'withdraw-file-grant', true],
    ];
    for (const [who, action, allowed] of cases) expect([who, action, authorize(w, P(who), action, { kind: 'project', id: 'pA' }).allow]).toEqual([who, action, allowed]);
  });

  it('a file grant is withdrawn by its approver while they may still grant files, or by the project’s owner or admin', () => {
    const w = world();
    w.grants[0]!.approvedBy = 'alice';
    expect(authorize(w, P('alice'), 'withdraw-file-grant', { kind: 'grant', id: 'g1' }).allow).toBe(true);
    expect(authorize(w, P('owner'), 'withdraw-file-grant', { kind: 'grant', id: 'g1' }).allow).toBe(true);
    expect(authorize(w, P('ria'), 'withdraw-file-grant', { kind: 'grant', id: 'g1' })).toMatchObject({ allow: false, code: 'forbidden' });
    // Lowered to contributor in that project, the approver can no longer withdraw it.
    w.projects[0]!.roleOverrides.alice = 'contributor';
    expect(authorize(w, P('alice'), 'withdraw-file-grant', { kind: 'grant', id: 'g1' }).allow).toBe(false);
    // A grant in a project the member cannot see does not exist for them.
    expect(authorize(w, P('bob'), 'withdraw-file-grant', { kind: 'grant', id: 'g2' })).toMatchObject({ allow: false, code: 'not-found' });
    expect(authorize(w, P('bob'), 'read', { kind: 'grant', id: 'g2' })).toMatchObject({ allow: false, code: 'not-found' });
  });

  it('an annotation is shared by its author only with a project that holds the paper on a visible path and allows sharing', () => {
    const w = world();
    expect(authorizeShareAnnotation(w, P('alice'), 'aPriv', 'pA').allow).toBe(true);
    expect(authorizeShareAnnotation(w, P('alice'), 'aPriv', 'pPriv')).toMatchObject({ allow: false, code: 'not-found' });
    expect(authorizeShareAnnotation(w, P('bob'), 'aPriv', 'pA')).toMatchObject({ allow: false, code: 'not-found' });
    w.projects[0]!.roleOverrides.alice = 'viewer';
    expect(authorizeShareAnnotation(w, P('alice'), 'aPriv', 'pA')).toMatchObject({ allow: false, code: 'forbidden' });
    // The generic action on the annotation is not the way to share it.
    expect(authorize(w, P('alice'), 'share-annotation', { kind: 'annotation', id: 'aPriv' }).allow).toBe(false);
  });

  it('a shared annotation withdrawn by its author is restored by its author only; one removed by an owner or admin by them only (review M12-09)', () => {
    const w = withShared();
    const restore = (who: string) => authorize(w, P(who), 'restore-record', { kind: 'annotation', id: 'aA1' }).allow;
    // Not removed: nothing to restore.
    expect(['alice', 'owner', 'bob'].map(restore)).toEqual([false, false, false]);
    w.annotations.find((a) => a.id === 'aA1')!.removedBy = 'alice';
    expect(['alice', 'owner', 'bob'].map(restore)).toEqual([true, false, false]);
    w.annotations.find((a) => a.id === 'aA1')!.removedBy = 'owner';
    expect(['alice', 'owner', 'bob'].map(restore)).toEqual([false, true, false]);
  });

  it('the author of a shared annotation reaches it only through a visible path, like any reader (review M11-02)', () => {
    const shareActions: Action[] = ['read', 'annotate', 'comment', 'restore-record', 'resolve-conflict'];
    // Project A becomes selected members without its author.
    const w = withShared();
    expect(authorize(w, P('alice'), 'comment', { kind: 'annotation', id: 'aA1' }).allow).toBe(true);
    w.projects[0]!.visibility = 'selected';
    w.projects[0]!.selectedMemberIds = ['bob'];
    for (const action of shareActions) expect([action, codeOf(authorize(w, P('alice'), action, { kind: 'annotation', id: 'aA1' }))]).toEqual([action, 'not-found']);
    expect(projectAnnotation(w, P('alice'), 'aA1')).toBeNull();
    expect(projectAnnotation(w, P('bob'), 'aA1')).not.toBeNull();
    // The paper moves into a folder of project A restricted to others.
    const m = withShared();
    m.collections.push({ id: 'cX', projectId: 'pA', parentId: null, name: 'Others only', restrictedTo: ['bob'] });
    m.memberships[0]!.collectionId = 'cX';
    for (const action of shareActions) expect([action, codeOf(authorize(m, P('alice'), action, { kind: 'annotation', id: 'aA1' }))]).toEqual([action, 'not-found']);
    expect(projectAnnotation(m, P('alice'), 'aA1')).toBeNull();
  });

  it('nothing but annotation actions applies to an annotation, for its author too (review M11-02)', () => {
    const w = withShared();
    for (const action of ['export-workspace', 'set-file-policy', 'manage-project-members', 'grant-file', 'download-file', 'edit-metadata'] as Action[]) {
      expect([action, authorize(w, P('alice'), action, { kind: 'annotation', id: 'aPriv' }).allow]).toEqual([action, false]);
      expect([action, authorize(w, P('alice'), action, { kind: 'annotation', id: 'aA1' }).allow]).toEqual([action, false]);
    }
    // Her private annotation: hers alone, with no discussion; to others it does not exist.
    expect(authorize(w, P('alice'), 'annotate', { kind: 'annotation', id: 'aPriv' }).allow).toBe(true);
    expect(authorize(w, P('alice'), 'comment', { kind: 'annotation', id: 'aPriv' }).allow).toBe(false);
    expect(codeOf(authorize(w, P('owner'), 'read', { kind: 'annotation', id: 'aPriv' }))).toBe('not-found');
  });

  it('a removed shared annotation is known only to its author and the project’s owner and admins; to other readers it does not exist (review M13-02)', () => {
    const w = withShared();
    const all: Action[] = ['read', 'annotate', 'share-annotation', 'comment', 'remove-annotation', 'restore-record', 'resolve-conflict', 'download-file'];
    const missing = (who: string, action: Action) => authorize(w, P(who), action, { kind: 'annotation', id: 'no-such-annotation' });
    for (const removedBy of ['alice', 'owner']) {
      w.annotations.find((a) => a.id === 'aA1')!.removedBy = removedBy;
      // bob (a contributor) and vic (a viewer) read the project but not the removed annotation.
      for (const who of ['bob', 'vic']) {
        for (const action of all) expect([removedBy, who, action, authorize(w, P(who), action, { kind: 'annotation', id: 'aA1' })]).toEqual([removedBy, who, action, missing(who, action)]);
        expect(projectAnnotation(w, P(who), 'aA1')).toBeNull();
      }
      // Its author and the owner still see it, to restore it as the restore rule allows.
      expect(projectAnnotation(w, P('alice'), 'aA1')?.annotation.id).toBe('aA1');
      expect(projectAnnotation(w, P('owner'), 'aA1')?.annotation.id).toBe('aA1');
      // Removed already: not removed again.
      expect(authorize(w, P('owner'), 'remove-annotation', { kind: 'annotation', id: 'aA1' })).toMatchObject({ allow: false, code: 'forbidden' });
    }
    // Restored, everyone who reads the project reads it again.
    delete w.annotations.find((a) => a.id === 'aA1')!.removedBy;
    expect(projectAnnotation(w, P('bob'), 'aA1')?.annotation.id).toBe('aA1');
  });

  it('a live annotation is removed by its author whatever their role, and a shared one by the project’s owner or admin (review M13-02)', () => {
    const w = withShared();
    const remove = (who: string, id = 'aA1') => authorize(w, P(who), 'remove-annotation', { kind: 'annotation', id }).allow;
    expect(['alice', 'owner', 'bob', 'vic'].map((x) => remove(x))).toEqual([true, true, false, false]);
    w.projects[0]!.roleOverrides.alice = 'viewer';
    expect(remove('alice')).toBe(true);
    // A private annotation: its author's alone.
    expect(remove('alice', 'aPriv')).toBe(true);
    expect(codeOf(authorize(w, P('owner'), 'remove-annotation', { kind: 'annotation', id: 'aPriv' }))).toBe('not-found');
  });

  it('an author restores only what they removed, and only while they may share annotations there (review M11-02)', () => {
    const w = withShared();
    w.annotations.find((a) => a.id === 'aA1')!.removedBy = 'alice';
    expect(authorize(w, P('alice'), 'restore-record', { kind: 'annotation', id: 'aA1' }).allow).toBe(true);
    // Removed by the owner: the author cannot bring it back; the owner can.
    w.annotations.find((a) => a.id === 'aA1')!.removedBy = 'owner';
    expect(authorize(w, P('alice'), 'restore-record', { kind: 'annotation', id: 'aA1' })).toMatchObject({ allow: false, code: 'forbidden' });
    expect(authorize(w, P('owner'), 'restore-record', { kind: 'annotation', id: 'aA1' }).allow).toBe(true);
    // A removed annotation is not edited, withdrawn or discussed: only restored (review M12-09).
    for (const action of ['annotate', 'resolve-conflict', 'comment'] as Action[]) expect([action, authorize(w, P('owner'), action, { kind: 'annotation', id: 'aA1' }).allow]).toEqual([action, false]);
    expect(authorize(w, P('alice'), 'annotate', { kind: 'annotation', id: 'aA1' }).allow).toBe(false);
    // Lowered to viewer: she may still read it, not restore what she withdrew.
    w.annotations.find((a) => a.id === 'aA1')!.removedBy = 'alice';
    w.projects[0]!.roleOverrides.alice = 'viewer';
    expect(authorize(w, P('alice'), 'restore-record', { kind: 'annotation', id: 'aA1' })).toMatchObject({ allow: false, code: 'forbidden' });
    expect(authorize(w, P('alice'), 'read', { kind: 'annotation', id: 'aA1' }).allow).toBe(true);
    // Live again, a viewer still edits her own text there, and does not comment.
    delete w.annotations.find((a) => a.id === 'aA1')!.removedBy;
    expect(authorize(w, P('alice'), 'annotate', { kind: 'annotation', id: 'aA1' }).allow).toBe(true);
    expect(authorize(w, P('alice'), 'comment', { kind: 'annotation', id: 'aA1' }).allow).toBe(false);
  });

  it('an annotation already shared is never shared elsewhere, and its author reaches it only through its project (review M12-03)', () => {
    const w = withShared();
    expect(authorizeShareAnnotation(w, P('alice'), 'aA1', 'pA')).toMatchObject({ allow: false, code: 'forbidden' });
    // Alice loses project A: for her the shared annotation does not exist, whichever project she names.
    w.projects[0]!.visibility = 'selected';
    w.projects[0]!.selectedMemberIds = ['bob'];
    for (const target of ['pA', 'pB', 'pPriv']) expect([target, codeOf(authorizeShareAnnotation(w, P('alice'), 'aA1', target))]).toEqual([target, 'not-found']);
  });

  it('the server creates a shared annotation only for a paper on a visible path in the project, where the role allows sharing (review M12-03)', () => {
    const w = world();
    expect(authorizeCreateSharedAnnotation(w, P('alice'), 'w1', 'pA').allow).toBe(true);
    expect(authorizeCreateSharedAnnotation(w, P('bob'), 'w1', 'pA').allow).toBe(true);
    expect(authorizeCreateSharedAnnotation(w, P('vic'), 'w1', 'pA')).toMatchObject({ allow: false, code: 'forbidden' });
    expect(codeOf(authorizeCreateSharedAnnotation(w, P('alice'), 'w1', 'pPriv'))).toBe('not-found');
    expect(codeOf(authorizeCreateSharedAnnotation(w, P('outsider'), 'w1', 'pA'))).toBe('not-found');
    expect(authorizeCreateSharedAnnotation(w, P('rev'), 'w1', 'pA')).toMatchObject({ allow: false, code: 'inactive' });
  });

  it('every refusal of an annotation someone may not see equals the answer for a missing one (review M12-04)', () => {
    const w = withShared();
    const all: Action[] = ['read', 'annotate', 'share-annotation', 'comment', 'remove-annotation', 'restore-record', 'resolve-conflict', 'export-workspace', 'set-file-policy', 'download-file', 'edit-metadata'];
    const missing = (who: string, action: Action) => authorize(w, P(who), action, { kind: 'annotation', id: 'no-such-annotation' });
    // Another member's private annotation.
    for (const action of all) expect([action, authorize(w, P('owner'), action, { kind: 'annotation', id: 'aPriv' })]).toEqual([action, missing('owner', action)]);
    // A reader without the project.
    w.projects[0]!.visibility = 'selected';
    w.projects[0]!.selectedMemberIds = ['alice'];
    for (const action of all) expect([action, authorize(w, P('bob'), action, { kind: 'annotation', id: 'aA1' })]).toEqual([action, missing('bob', action)]);
  });

  it('sharing an annotation follows the workspace role without an override: contributors may, viewers may not (review M11-08)', () => {
    const w = world();
    w.annotations.push(
      { ...w.annotations[0]!, id: 'bPriv', authorId: 'bob' },
      { ...w.annotations[0]!, id: 'vPriv', authorId: 'vic' },
    );
    expect(authorizeShareAnnotation(w, P('bob'), 'bPriv', 'pA').allow).toBe(true);
    expect(authorizeShareAnnotation(w, P('vic'), 'vPriv', 'pA')).toMatchObject({ allow: false, code: 'forbidden' });
  });

  it('a grant is withdrawn only on the grant itself, never through another path to the paper (review M11-08)', () => {
    const w = world();
    // Ria is admin of project A only; the grant g2 belongs to project B, which she cannot see.
    w.projects[0]!.roleOverrides.ria = 'admin';
    expect(authorize(w, P('ria'), 'withdraw-file-grant', { kind: 'project', id: 'pA' }).allow).toBe(true);
    expect(authorize(w, P('ria'), 'withdraw-file-grant', { kind: 'work', id: 'w1' })).toMatchObject({ allow: false, code: 'forbidden' });
    expect(authorize(w, P('ria'), 'withdraw-file-grant', { kind: 'version', id: 'v2' })).toMatchObject({ allow: false, code: 'forbidden' });
    expect(authorize(w, P('ria'), 'withdraw-file-grant', { kind: 'grant', id: 'g2' })).toMatchObject({ allow: false, code: 'not-found' });
    expect(authorize(w, P('ria'), 'withdraw-file-grant', { kind: 'grant', id: 'g1' }).allow).toBe(true);
  });

  it('a reader without the anchored version sees the note and a shortened quotation, never its context, offsets or a crop', () => {
    const w = withShared();
    // Bob may open version 1 through project A, not version 2 (granted only in B).
    expect(projectAnnotation(w, P('bob'), 'aA1')).toMatchObject({ fileAvailable: true, reduced: false, annotation: { anchor: { prefix: 'before', start: 4 } } });
    const reduced = projectAnnotation(w, P('bob'), 'aA2')!;
    expect(reduced).toMatchObject({ fileAvailable: false, reduced: true, annotation: { body: 'on v2', anchor: { page: 3, prefix: '', suffix: '', start: 0, end: 0 } } });
    expect('quote' in reduced.annotation.anchor && Array.from(reduced.annotation.anchor.quote)).toHaveLength(QUOTE_WITHOUT_FILE + 1);
    expect(projectAnnotation(w, P('bob'), 'aR')).toMatchObject({ fileAvailable: false, reduced: true });
    // Version 2 is not in Bob's view of the paper, so the annotation does not name it (review M11-12).
    expect(projectWork(w, P('bob'), 'w1')!.versions.map((v) => v.version.id)).not.toContain('v2');
    expect(reduced.annotation.anchor.versionId).toBe('');
    expect(projectAnnotation(w, P('bob'), 'aR')!.annotation.anchor.versionId).toBe('');
    // Alice may open version 2 through project B: she sees her annotation whole.
    expect(projectAnnotation(w, P('alice'), 'aA2')).toMatchObject({ fileAvailable: true, reduced: false });
    // Not shared with the reader: nothing.
    expect(projectAnnotation(w, P('bob'), 'aPriv')).toBeNull();
    expect(projectAnnotation(w, P('outsider'), 'aA1')).toBeNull();
  });

  it('places confirmed in other versions reach only readers who may open those versions (review M18-02)', () => {
    const w = withShared();
    const a1 = w.annotations.find((a) => a.id === 'aA1')!;
    const a2 = w.annotations.find((a) => a.id === 'aA2')!;
    const placeIn = (versionId: string) => ({ versionId, pieceId: 'p2', page: 2, quote: 'secret passage of ' + versionId, prefix: 'ctx', suffix: 'ctx', start: 40, end: 60 });
    // Version 1's note, confirmed in version 2; version 2's note, confirmed in version 1.
    a1.confirmedAnchors = { v2: placeIn('v2') };
    a2.confirmedAnchors = { v1: placeIn('v1') };
    // Bob opens version 1 only: the note made there reaches him whole, without its place in version 2.
    const whole = projectAnnotation(w, P('bob'), 'aA1')!;
    expect(whole.fileAvailable).toBe(true);
    expect(whole.annotation.confirmedAnchors).toBeUndefined();
    expect(JSON.stringify(whole)).not.toContain('v2');
    // The note made in version 2 is reduced for him, and keeps its place in version 1, which he may open.
    const reduced = projectAnnotation(w, P('bob'), 'aA2')!;
    expect(reduced.reduced).toBe(true);
    expect(reduced.annotation.confirmedAnchors).toEqual({ v1: placeIn('v1') });
    // Alice opens both and sees both.
    expect(projectAnnotation(w, P('alice'), 'aA1')!.annotation.confirmedAnchors).toEqual({ v2: placeIn('v2') });
  });
});
