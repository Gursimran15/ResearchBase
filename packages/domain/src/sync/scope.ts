import type { Collection, Id, Membership, Project, Residency, SyncRule, SyncScope } from '../types';

/**
 * Effective selective-synchronization setting for one paper (review P1-13).
 *
 * Access (what a member may read) and residency (what this device stores) are
 * separate (REQ-SYNC-02). The rule set is resolved per path:
 *  1. Only authorized paths count; unauthorized content is never selected.
 *  2. On each path the most specific rule wins: paper > collection (nearest
 *     ancestor first) > project > workspace > all.
 *  3. Across paths the union applies: the strongest residency of any path,
 *     in the order metadata only < online only < on demand < always offline
 *     (D-47). An exclusion removes the item from its own path only.
 *  4. An explicit paper rule overrides path rules for that paper.
 *  5. Policy restrictions always win: an online-only project caps residency
 *     at online only, which keeps no copy after use (D-47; the prototype
 *     capped at on demand, BACKLOG B-31).
 *  6. The explanation names the rule, says when the setting is inherited
 *     from a folder, project or workspace, and names the path that still
 *     selects an item excluded on another path.
 */

export interface ScopeWorld {
  projects: Project[];
  collections: Collection[];
  memberships: Membership[];
}

export interface EffectiveSync {
  residency: Residency | 'not-synced';
  /** Human-readable explanation of the winning rule, shown in the UI. */
  because: string;
  ruleId: Id | null;
  cappedByPolicy: boolean;
  /** The setting comes from a folder, project, workspace or all-workspaces rule, not from one for the paper. */
  inherited?: boolean;
}

/** The order of D-47 rule 1, weakest first. */
export const RESIDENCY_ORDER: readonly (Residency | 'not-synced')[] = ['not-synced', 'metadata', 'online-only', 'on-demand', 'offline'];
const STRENGTH = Object.fromEntries(RESIDENCY_ORDER.map((r, i) => [r, i])) as Record<Residency | 'not-synced', number>;

/** Residencies that keep a persistent local copy of attachments or bodies, which lowering the setting evicts. */
const KEEPS_COPIES: ReadonlySet<Residency | 'not-synced'> = new Set(['on-demand', 'offline']);

function ancestors(world: ScopeWorld, collectionId: Id | null): Collection[] {
  const out: Collection[] = [];
  const seen = new Set<Id>();
  let c = collectionId ? world.collections.find((x) => x.id === collectionId) : undefined;
  while (c && !seen.has(c.id)) {
    out.push(c);
    seen.add(c.id);
    c = c.parentId ? world.collections.find((x) => x.id === c!.parentId) : undefined;
  }
  return out; // nearest first
}

export function describeScope(scope: SyncScope, names: { project?: string; collection?: string; paper?: string; workspace?: string }): string {
  switch (scope.kind) {
    case 'all':
      return 'All workspaces you can access';
    case 'workspace':
      return `Workspace ${names.workspace ?? ''}`.trim();
    case 'project':
      return `Project ${names.project ?? ''}`.trim();
    case 'collection':
      return `Folder ${names.collection ?? ''}${scope.includeDescendants ? ' and subfolders' : ''}`;
    case 'paper':
      return `Paper ${names.paper ?? ''}`.trim();
  }
}

/** Resolve one authorized path (project + collection) against the rules. */
function resolvePath(world: ScopeWorld, rules: SyncRule[], ms: Membership, workspaceId: Id): { residency: Residency | 'excluded' | 'not-synced'; rule: SyncRule | null } {
  const chain = ancestors(world, ms.collectionId);
  for (let depth = 0; depth < chain.length; depth++) {
    const c = chain[depth]!;
    const r = rules.find(
      (x) => x.scope.kind === 'collection' && x.scope.collectionId === c.id && (depth === 0 || x.scope.includeDescendants),
    );
    if (r) return { residency: r.residency, rule: r };
  }
  const pr = rules.find((x) => x.scope.kind === 'project' && x.scope.projectId === ms.projectId);
  if (pr) return { residency: pr.residency, rule: pr };
  const wr = rules.find((x) => x.scope.kind === 'workspace' && x.scope.workspaceId === workspaceId);
  if (wr) return { residency: wr.residency, rule: wr };
  const ar = rules.find((x) => x.scope.kind === 'all');
  if (ar) return { residency: ar.residency, rule: ar };
  return { residency: 'not-synced', rule: null };
}

/**
 * @param authorizedPaths memberships of this work that the member may read
 *   (from access.visibleMemberships); never the raw membership list.
 */
export function effectiveSync(
  world: ScopeWorld,
  rules: SyncRule[],
  workId: Id,
  authorizedPaths: Membership[],
  labelFor: (rule: SyncRule) => string,
): EffectiveSync {
  if (authorizedPaths.length === 0) {
    return { residency: 'not-synced', because: 'Not shared with you', ruleId: null, cappedByPolicy: false };
  }
  const paperRule = rules.find((r) => r.scope.kind === 'paper' && r.scope.workId === workId);
  let best: { residency: Residency | 'not-synced'; rule: SyncRule | null } = { residency: 'not-synced', rule: null };
  let excludedBy: SyncRule | null = null;

  if (paperRule) {
    best = paperRule.residency === 'excluded' ? { residency: 'not-synced', rule: paperRule } : { residency: paperRule.residency, rule: paperRule };
    if (paperRule.residency === 'excluded') excludedBy = paperRule;
  } else {
    for (const ms of authorizedPaths) {
      const project = world.projects.find((p) => p.id === ms.projectId);
      if (!project) continue;
      const r = resolvePath(world, rules, ms, project.workspaceId);
      if (r.residency === 'excluded') {
        excludedBy = excludedBy ?? r.rule;
        continue;
      }
      if (STRENGTH[r.residency] > STRENGTH[best.residency]) best = { residency: r.residency, rule: r.rule };
    }
  }

  // Policy wins: online-only projects never keep persistent copies (D-47 rule 3: the cap is online only).
  let capped = false;
  const onlineOnly = authorizedPaths.some((ms) => world.projects.find((p) => p.id === ms.projectId)?.onlineOnly);
  if (onlineOnly && STRENGTH[best.residency] > STRENGTH['online-only']) {
    best = { ...best, residency: 'online-only' };
    capped = true;
  }

  if (best.rule) {
    const inherited = best.rule.scope.kind !== 'paper';
    let because = inherited ? `Inherited from ${labelFor(best.rule)}` : labelFor(best.rule);
    // Only when another place's rule excludes it and this one keeps it: a paper excluded by its own rule is not "still
    // selected" by that rule (review R5-5b-02).
    if (excludedBy && excludedBy !== best.rule && best.residency !== 'not-synced') because += `; excluded by ${labelFor(excludedBy)}, but this path still selects it`;
    if (capped) because += " (limited by the project's online-only policy)";
    return { residency: best.residency, because, ruleId: best.rule.id, cappedByPolicy: capped, inherited };
  }
  if (excludedBy) return { residency: 'not-synced', because: `Excluded by ${labelFor(excludedBy)}`, ruleId: excludedBy.id, cappedByPolicy: false };
  return { residency: 'not-synced', because: 'No synchronization rule covers this paper', ruleId: null, cappedByPolicy: false };
}

/**
 * Widening a subscription must backfill matching records changed before the
 * current cursor (P1-13). Returns the works newly selected so the client can
 * request an authorized snapshot for them instead of relying on the cursor.
 */
export function backfillNeeded(before: Map<Id, EffectiveSync>, after: Map<Id, EffectiveSync>): Id[] {
  const out: Id[] = [];
  for (const [id, a] of after) {
    const b = before.get(id);
    if (STRENGTH[a.residency] > STRENGTH[b?.residency ?? 'not-synced']) out.push(id);
  }
  return out;
}

/**
 * Narrowing evicts only clean cached data. Unsent work is never deleted, and
 * server records are untouched (P1-13). Copies exist under always offline and,
 * once opened, under on demand (D-47), so lowering either evicts.
 */
export function evictable(before: Map<Id, EffectiveSync>, after: Map<Id, EffectiveSync>, dirty: Set<Id>): { evict: Id[]; keptDirty: Id[] } {
  const evict: Id[] = [];
  const keptDirty: Id[] = [];
  for (const [id, b] of before) {
    const a = after.get(id);
    const now = a?.residency ?? 'not-synced';
    if (STRENGTH[now] < STRENGTH[b.residency] && KEEPS_COPIES.has(b.residency) && !KEEPS_COPIES.has(now)) {
      (dirty.has(id) ? keptDirty : evict).push(id);
    }
  }
  return { evict, keptDirty };
}
