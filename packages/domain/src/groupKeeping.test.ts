import { keeping, keepScopeId, keepsCopies, type KeepScope, type KeepSetting, type KeepWorld } from './groupKeeping';

/** Alpha with the folders Methods > Proofs > Old, Beta with none, Gamma that keeps its content online. */
const world = (o: Partial<KeepWorld> = {}): KeepWorld => ({
  workspaceId: 'ws', all: 'on-demand', rules: [],
  projects: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }, { id: 'gamma', name: 'Gamma', onlineOnly: true }],
  folders: [{ id: 'methods', projectId: 'alpha', parentId: null, name: 'Methods' }, { id: 'proofs', projectId: 'alpha', parentId: 'methods', name: 'Proofs' }, { id: 'old', projectId: 'alpha', parentId: 'proofs', name: 'Old' }],
  ...o,
});
const rule = (scope: KeepScope, residency: KeepSetting) => ({ id: keepScopeId(scope), scope, residency });
const folder = (collectionId: string, includeDescendants = true): KeepScope => ({ kind: 'collection', collectionId, includeDescendants });
const at = (projectId: string, folderId: string | null = null) => ({ projectId, folderId });

describe('what a computer keeps of a group (D-47, TC-SHR-02)', () => {
  it('follows the setting for all groups until something nearer is set, and names where it comes from', () => {
    const of = (rules: KeepWorld['rules']) => keeping(world({ rules })).paper('w', [at('alpha', 'proofs')]);
    expect(of([])).toMatchObject({ residency: 'on-demand', because: 'Inherited from the setting for all groups', inherited: true });
    const group = rule({ kind: 'workspace', workspaceId: 'ws' }, 'metadata');
    expect(of([group])).toMatchObject({ residency: 'metadata', because: 'Inherited from the setting for this group' });
    const project = rule({ kind: 'project', projectId: 'alpha' }, 'offline');
    expect(of([group, project])).toMatchObject({ residency: 'offline', because: 'Inherited from the project “Alpha”' });
    const methods = rule(folder('methods'), 'online-only');
    expect(of([group, project, methods])).toMatchObject({ residency: 'online-only', because: 'Inherited from the folder “Methods”' });
    const proofs = rule(folder('proofs', false), 'on-demand');
    expect(of([group, project, methods, proofs])).toMatchObject({ residency: 'on-demand', because: 'Inherited from the folder “Proofs”' });
    const paper = rule({ kind: 'paper', workId: 'w' }, 'excluded');
    expect(of([group, project, methods, proofs, paper])).toMatchObject({ residency: 'not-synced', because: 'Set for this paper' }); // exact: no "still selects it" (review R5-5b-02)
  });

  it('a new folder and a new paper follow what is above them; a folder’s own setting without its subfolders does not reach them', () => {
    const below = keeping(world({ rules: [rule(folder('methods'), 'excluded')] }));
    expect(below.paper('new', [at('alpha', 'old')]).residency).toBe('not-synced');
    expect(below.place('alpha', 'old').residency).toBe('not-synced');
    expect(below.place('alpha').residency).toBe('on-demand');
    const alone = keeping(world({ rules: [rule(folder('methods', false), 'excluded')] }));
    expect(alone.paper('new', [at('alpha', 'old')]).residency).toBe('on-demand');
    expect(alone.paper('new', [at('alpha', 'methods')]).residency).toBe('not-synced');
  });

  it('a paper excluded in one place is kept through another, which the explanation names', () => {
    const k = keeping(world({ rules: [rule({ kind: 'project', projectId: 'alpha' }, 'excluded')] }));
    expect(k.paper('w', [at('alpha')]).residency).toBe('not-synced');
    expect(k.paper('w', [at('alpha'), at('beta')])).toMatchObject({ residency: 'on-demand', because: expect.stringContaining('excluded by the project “Alpha”') });
  });

  it('a project that keeps its content online wins over every setting, and says so', () => {
    const k = keeping(world({ rules: [rule({ kind: 'paper', workId: 'w' }, 'offline'), rule({ kind: 'project', projectId: 'beta' }, 'offline')] }));
    expect(k.paper('w', [at('gamma')])).toMatchObject({ residency: 'online-only', cappedByPolicy: true, because: expect.stringContaining('online-only policy') });
    expect(k.paper('x', [at('beta'), at('gamma')])).toMatchObject({ residency: 'online-only', cappedByPolicy: true });
    expect(k.paper('x', [at('beta')])).toMatchObject({ residency: 'offline', cappedByPolicy: false });
    expect(keeping(world({ all: 'metadata' })).paper('x', [at('gamma')])).toMatchObject({ residency: 'metadata', cappedByPolicy: false });
  });

  it('tells which setting a scope has itself, and what the group as a whole gets', () => {
    const k = keeping(world({ rules: [rule({ kind: 'project', projectId: 'alpha' }, 'offline')] }));
    expect(k.own({ kind: 'project', projectId: 'alpha' })).toMatchObject({ residency: 'offline' });
    expect(k.own({ kind: 'project', projectId: 'beta' })).toBeNull();
    expect(k.own(folder('methods', false))).toBeNull();
    expect(k.group()).toMatchObject({ residency: 'on-demand', inherited: true });
    expect(keeping(world({ rules: [rule({ kind: 'workspace', workspaceId: 'ws' }, 'excluded')] })).group()).toMatchObject({ residency: 'not-synced', inherited: false, because: 'Set for this group' });
  });

  it('a paper without a place it may be read in is kept nowhere; folders in a circle do not hang', () => {
    expect(keeping(world()).paper('w', []).residency).toBe('not-synced');
    expect(keeping(world()).paper('w', [at('hidden')]).residency).toBe('not-synced');
    const circle = keeping(world({ folders: [{ id: 'a', projectId: 'alpha', parentId: 'b', name: 'A' }, { id: 'b', projectId: 'alpha', parentId: 'a', name: 'B' }] }));
    expect(circle.paper('w', [at('alpha', 'a')]).residency).toBe('on-demand');
  });

  it('only on demand and always offline keep a copy after use', () => {
    expect((['not-synced', 'metadata', 'online-only', 'on-demand', 'offline'] as const).map(keepsCopies)).toEqual([false, false, false, true, true]);
  });
});
