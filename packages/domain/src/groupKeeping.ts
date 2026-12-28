import { effectiveSync, type EffectiveSync, type ScopeWorld } from './sync/scope';
import type { Collection, Id, Membership, Project, Residency, SyncRule, SyncScope } from './types';

/**
 * What one computer keeps of a group (REQ-SHR-04, 05 and 11, REQ-SYNC-01 to 04; D-47, ADR 0024). Each member chooses it
 * for their own computer. It never widens what may be read, and nothing of it is told to the group or its server.
 */
export type KeepSetting = Residency | 'excluded';
export type KeepScope = Exclude<SyncScope, { kind: 'all' }>;

/** For every group on this computer, where a group has no setting of its own. */
export interface KeepDefaults {
  all: Residency;
  /** The kinds of content a computer keeps at all; bibliographic details always travel with the group. */
  pdfs: boolean;
  supplements: boolean;
  /** Shared annotations, pages, discussions, comments and reading sessions. */
  words: boolean;
}
export const KEEP_DEFAULTS: KeepDefaults = { all: 'on-demand', pdfs: true, supplements: true, words: true };

/** Whether a copy stays here after use: once opened under on demand, always under offline. */
export const keepsCopies = (r: EffectiveSync['residency']): boolean => r === 'on-demand' || r === 'offline';

export const keepScopeId = (s: KeepScope): Id =>
  s.kind === 'workspace' ? 'workspace' : s.kind === 'project' ? `project:${s.projectId}` : s.kind === 'collection' ? `folder:${s.collectionId}` : `paper:${s.workId}`;

export interface KeepWorld {
  workspaceId: Id;
  projects: readonly { id: Id; name: string; onlineOnly?: boolean }[];
  folders: readonly { id: Id; projectId: Id; parentId: Id | null; name: string }[];
  /** The settings made here; at most one for each scope. */
  rules: readonly SyncRule[];
  all: Residency;
}

const ALL = 'all';

/** Resolves settings as `effectiveSync` does, remembering the answer for papers filed alike. */
export function keeping(w: KeepWorld) {
  const collections = new Map(w.folders.map((f) => [f.id, { id: f.id, projectId: f.projectId, parentId: f.parentId, name: f.name, restrictedTo: null } as Collection]));
  const projects = new Map(w.projects.map((p) => [p.id, { id: p.id, workspaceId: w.workspaceId, onlineOnly: p.onlineOnly === true } as Project]));
  const rules: SyncRule[] = [...w.rules, { id: ALL, scope: { kind: 'all' }, residency: w.all }];
  const ownOf = new Map(rules.map((r) => [r.id, r]));
  const name = (xs: readonly { id: Id; name: string }[], id: Id) => xs.find((x) => x.id === id)?.name ?? '';
  const label = ({ scope: s }: SyncRule): string => {
    switch (s.kind) {
      case 'all': return 'the setting for all groups';
      case 'workspace': return 'the setting for this group';
      case 'project': return `the project “${name(w.projects, s.projectId)}”`;
      case 'collection': return `the folder “${name(w.folders, s.collectionId)}”`;
      case 'paper': return 'Set for this paper';
    }
  };
  const known = new Map<string, EffectiveSync>();
  type Place = { projectId: Id; folderId: Id | null };
  const resolve = (places: readonly Place[], workId: Id): EffectiveSync => {
    const paths = places.map((p): Membership => ({ workId, projectId: p.projectId, collectionId: p.folderId, addedBy: '', addedAt: '' }));
    // Only the folders above these places, so that a large group is not searched for each paper.
    const above = new Map<Id, Collection>();
    for (const p of places) for (let f = p.folderId; f && !above.has(f) && collections.has(f); f = collections.get(f)!.parentId) above.set(f, collections.get(f)!);
    const world: ScopeWorld = { projects: places.flatMap((p) => projects.get(p.projectId) ?? []), collections: [...above.values()], memberships: [] };
    return effectiveSync(world, rules, workId, paths.filter((p) => projects.has(p.projectId)), label);
  };
  return {
    /** Whether this is a project the member may use now. */
    known: (projectId: Id): boolean => projects.has(projectId),
    /** The setting made for exactly this scope here, or null: it follows what is above it. */
    own: (s: KeepScope): SyncRule | null => ownOf.get(keepScopeId(s)) ?? null,
    paper(workId: Id, places: readonly Place[]): EffectiveSync {
      if (ownOf.has(keepScopeId({ kind: 'paper', workId }))) return resolve(places, workId);
      const key = places.map((p) => `${p.projectId}/${p.folderId ?? ''}`).sort().join(' ');
      const was = known.get(key);
      if (was) return was;
      const now = resolve(places, '');
      known.set(key, now);
      return now;
    },
    /** What a paper gets that is filed there and has no other place; also the rule for a project's pages and discussions. */
    place: (projectId: Id, folderId: Id | null = null): EffectiveSync => resolve([{ projectId, folderId }], ''),
    /** What every project gets that has no setting. */
    group(): EffectiveSync {
      const own = ownOf.get('workspace');
      const r = own ?? ownOf.get(ALL)!;
      return { residency: r.residency === 'excluded' ? 'not-synced' : r.residency, because: own ? 'Set for this group' : 'Inherited from the setting for all groups', ruleId: r.id, cappedByPolicy: false, inherited: !own };
    },
  };
}
export type Keeping = ReturnType<typeof keeping>;
