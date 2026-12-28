import type { Id, OutboxOp } from '../types';

/**
 * Client behaviour when access ends (review P0-4). A revoked device may never
 * get another successful pull, so the lock cannot depend on one.
 *
 * Signals are classified first: a timeout or expired sign-in is NOT
 * revocation, and must never delete anything.
 */

export type AccessSignal =
  | { kind: 'network-timeout' }
  | { kind: 'session-expired' }
  /** The server refused without a revocation statement (a plain 403): not a revocation (review M11-09). */
  | { kind: 'refused' }
  | { kind: 'membership-removed'; workspaceId: Id; epoch: number }
  | { kind: 'device-revoked'; workspaceId: Id; epoch: number }
  | { kind: 'scope-reduced'; workspaceId: Id; epoch: number; removedProjectIds: Id[] };

declare const verifiedRevocation: unique symbol;
type Revocation = Extract<AccessSignal, { kind: 'membership-removed' | 'device-revoked' | 'scope-reduced' }>;
/**
 * A revocation whose signed statement `verifiedStatement` accepted: the only kind `applySignal` purges on (review
 * M13-05). The mark exists for the compiler only; a stored `AccessState` is trusted as it was stored.
 */
export type VerifiedRevocation = Revocation & { readonly [verifiedRevocation]: true };
/** The signals that keep working and remove nothing. */
export type TransientSignal = Exclude<AccessSignal, Revocation>;

/**
 * Marks a revocation as verified without any signature. For the demonstration's simulated server and for tests only:
 * never for anything a server sent, which goes through `verifiedStatement`.
 */
export function unsignedRevocationForSimulation<R extends Revocation>(r: R): R & VerifiedRevocation {
  return r as R & VerifiedRevocation;
}

export type AccessAction =
  | { action: 'keep-working-offline'; message: string }
  | { action: 'reauthenticate'; message: string }
  /** Locks one workspace's content: all of it (`workspace`, `device`) or some projects (review M11-09). */
  | { action: 'lock'; scope: 'workspace' | 'device' | 'projects'; workspaceId: Id; projectIds: Id[]; message: string };

/**
 * What a device knows of its access to one workspace (reviews M11-03, M12-01, M12-02).
 *
 * The workspace's revocation epoch advances only when access is taken away (a member or device removed, a project's
 * scope reduced), never when a project is given. So the device cannot infer when it gained a project: the server
 * states it. Each authorized answer carries a scope manifest listing every project the member may reach with `givenAt`,
 * the revocation epoch at the moment the member was last given that project. A reduction applies to a project only if
 * it is newer than that.
 *
 * - `held`: projects usable now, with `givenAt`.
 * - `awaiting`: projects a newer scope no longer lists, locked until a verified statement names them (then purged) or a
 *   scope lists them again (then unlocked); with the `givenAt` they had.
 * - `removed`: projects whose removal was applied, with the statement's epoch: a statement not newer is a replay.
 * - `appliedEpoch`: the epoch of the newest scope applied; an older scope is stale. -1 before the first.
 * - `revokedAt`: the epoch of an applied device or membership revocation.
 */
export interface AccessState {
  appliedEpoch: number;
  held: Record<Id, number>;
  awaiting: Record<Id, number>;
  removed: Record<Id, number>;
  revokedAt: number | null;
}

/** A device that has just joined: nothing held, no scope applied. Its first scope applies whatever its epoch. */
export const INITIAL_ACCESS: AccessState = { appliedEpoch: -1, held: {}, awaiting: {}, removed: {}, revokedAt: null };

const STALE: AccessAction = { action: 'keep-working-offline', message: 'An old revocation notice was ignored. Nothing was removed.' };

type ScopeReduced = Extract<VerifiedRevocation, { kind: 'scope-reduced' }>;

/**
 * Applies a signal to a device's access and says what to do (review M12-02: the state changes with the action, so a
 * replay of an applied statement finds it applied). A lock from a revocation is confirmed: `purgeProjectIds` lists the
 * projects whose protected bytes are removed after the lock (D-46, `afterLock('revoked')`); for a device or membership
 * revocation the whole workspace is purged.
 * - Device and membership revocations act when newer than the applied scope and any revocation already applied.
 * - A scope reduction acts on each project it names that is held or awaiting and was given before the reduction.
 */
export function applySignal(state: AccessState, signal: TransientSignal | VerifiedRevocation): { state: AccessState; action: AccessAction; purgeProjectIds: Id[] } {
  const unchanged = (action: AccessAction) => ({ state, action, purgeProjectIds: [] as Id[] });
  switch (signal.kind) {
    case 'network-timeout':
      return unchanged({ action: 'keep-working-offline', message: 'The group server is unreachable. Your changes are kept and will be sent later.' });
    case 'refused':
      return unchanged({ action: 'keep-working-offline', message: 'The group server refused this request. Nothing was removed.' });
    case 'session-expired':
      return unchanged({ action: 'reauthenticate', message: 'Your sign-in expired. Sign in again to resume synchronization. Nothing was removed.' });
    case 'device-revoked':
    case 'membership-removed': {
      if (signal.epoch <= state.appliedEpoch || (state.revokedAt !== null && signal.epoch <= state.revokedAt)) return unchanged(STALE);
      const all = [...Object.keys(state.held), ...Object.keys(state.awaiting)].sort();
      const next: AccessState = { ...state, held: {}, awaiting: {}, revokedAt: signal.epoch };
      const action: AccessAction =
        signal.kind === 'device-revoked'
          ? { action: 'lock', scope: 'device', workspaceId: signal.workspaceId, projectIds: [], message: 'This device was removed from the workspace. Its shared content is locked on this computer.' }
          : { action: 'lock', scope: 'workspace', workspaceId: signal.workspaceId, projectIds: [], message: 'Your membership ended. Shared content is locked on this computer.' };
      return { state: next, action, purgeProjectIds: all };
    }
    case 'scope-reduced': {
      const held = { ...state.held };
      const awaiting = { ...state.awaiting };
      const removed = { ...state.removed };
      const hit: Id[] = [];
      for (const p of signal.removedProjectIds) {
        const given = Object.hasOwn(held, p) ? held[p]! : Object.hasOwn(awaiting, p) ? awaiting[p]! : null;
        if (given === null || signal.epoch <= given) continue;
        hit.push(p);
        delete held[p];
        delete awaiting[p];
        removed[p] = Math.max(Object.hasOwn(removed, p) ? removed[p]! : -1, signal.epoch);
      }
      if (!hit.length) return unchanged(STALE);
      hit.sort();
      return {
        state: { ...state, held, awaiting, removed },
        action: { action: 'lock', scope: 'projects', workspaceId: signal.workspaceId, projectIds: hit, message: 'Access to some projects ended. Their content is locked on this computer.' },
        purgeProjectIds: hit,
      };
    }
  }
}

declare const verifiedScope: unique symbol;

/** A scope manifest whose statements were each verified (`verifyScope`); the only input `applyScope` accepts. */
export interface VerifiedScope {
  readonly [verifiedScope]: true;
  epoch: number;
  /** Every project the member may reach now, with the epoch at which it was given. */
  projects: Record<Id, number>;
  /** Verified scope reductions for this workspace, member and device; unverified ones are not here. */
  statements: ScopeReduced[];
}

/**
 * Applies an authorized answer's scope manifest (reviews M11-03, M12-01, M12-02). A manifest older than the applied
 * one is stale; an equal one applies, so a project given without a change of epoch is held at once.
 * 1. Its verified statements are applied as signals: what they name is locked and purged.
 * 2. A held project the manifest no longer lists is locked and awaits a statement (only a confirmed revocation
 *    removes bytes, D-46).
 * 3. Each listed project is held with its `givenAt`; one that was awaiting is unlocked. A listed project already
 *    removed by a newer statement than its `givenAt` is an outdated listing and is not held.
 */
export function applyScope(state: AccessState, scope: VerifiedScope): { state: AccessState; lockedProjectIds: Id[]; purgeProjectIds: Id[]; unlockedProjectIds: Id[] } {
  if (scope.epoch < state.appliedEpoch || state.revokedAt !== null) return { state, lockedProjectIds: [], purgeProjectIds: [], unlockedProjectIds: [] };
  let s = state;
  const purge = new Set<Id>();
  for (const st of scope.statements) {
    const r = applySignal(s, st);
    s = r.state;
    for (const p of r.purgeProjectIds) purge.add(p);
  }
  const held: Record<Id, number> = {};
  const awaiting = { ...s.awaiting };
  const locked: Id[] = [];
  const unlocked: Id[] = [];
  for (const [p, given] of Object.entries(s.held)) {
    if (!(Object.hasOwn(scope.projects, p))) {
      awaiting[p] = given;
      locked.push(p);
    }
  }
  for (const [p, given] of Object.entries(scope.projects)) {
    if (Object.hasOwn(s.removed, p) && s.removed[p]! > given) continue;
    held[p] = given;
    if (Object.hasOwn(awaiting, p)) {
      delete awaiting[p];
      unlocked.push(p);
    }
  }
  return {
    state: { ...s, appliedEpoch: Math.max(s.appliedEpoch, scope.epoch), held, awaiting },
    lockedProjectIds: locked.sort(),
    purgeProjectIds: [...purge].sort(),
    unlockedProjectIds: unlocked.sort(),
  };
}

/** Derived data that must be invalidated together with the content. */
export const DERIVED_STORES = ['full-text index entries', 'thumbnails', 'open tabs', 'reading history', 'AI drafts and context', 'graph cache', 'scheduled operations'] as const;

/**
 * Split the outbox when a scope is locked. Operations on locked records are
 * quarantined, never sent. A personal contribution that is separable (for
 * example the member's own reply text) is offered for export as plain text;
 * quoted shared content is not.
 */
export function quarantineOutbox(outbox: OutboxOp[], lockedRecordIds: Set<Id>): { keep: OutboxOp[]; quarantined: OutboxOp[] } {
  const keep: OutboxOp[] = [];
  const quarantined: OutboxOp[] = [];
  for (const op of outbox) {
    if (lockedRecordIds.has(op.recordId)) quarantined.push({ ...op, state: 'quarantined' });
    else keep.push(op);
  }
  return { keep, quarantined };
}

// ---------------------------------------------------------------------------------------------------------------
// The revocation signal (BACKLOG B-07). A revocation must be told apart from everything that merely looks like a
// refusal: an expired sign-in (401), a captive portal or proxy page, a server error, a network failure, or a forged
// or replayed answer. Only a statement signed by the workspace's server key, which the client pinned when it joined,
// naming this workspace, member and device, newer than what the client has applied, locks anything.

/** What the server signs when it refuses a revoked member or device. Canonical form: `statementText`. */
export interface RevocationStatement {
  v: 1;
  kind: 'membership-removed' | 'device-revoked' | 'scope-reduced';
  workspaceId: Id;
  memberId: Id;
  deviceId: Id;
  epoch: number;
  /** For `scope-reduced`: the projects whose access ended. */
  removedProjectIds: Id[];
  issuedAt: string;
}

/** The body of a refusal for revocation: HTTP 403, `application/json`, `{ code: 'revoked', statement, signature }`. */
export const REVOKED_CODE = 'revoked';

/** The exact text signed and verified, as UTF-8: fields in a fixed order, project identifiers sorted. */
export function statementText(s: RevocationStatement): string {
  return JSON.stringify(['researchbase-revocation', s.v, s.kind, s.workspaceId, s.memberId, s.deviceId, s.epoch, [...s.removedProjectIds].sort(), s.issuedAt]);
}

/** A response as the core received it. */
export interface ServerAnswer {
  /** null when no HTTP answer arrived (network failure, TLS failure, timeout). */
  status: number | null;
  contentType: string;
  body: unknown;
}

/**
 * Checks a signature over exactly `text` with the pinned server key of the workspace that was asked (review M11-09).
 * The domain gives the text after validating the statement, so the verified bytes are the statement interpreted.
 */
export type VerifySignature = (text: string, signature: string) => Promise<boolean>;

/** Who is asking: the client's own identifiers for the workspace. */
export interface SelfIds {
  workspaceId: Id;
  memberId: Id;
  deviceId: Id;
}

/**
 * A project identifier a manifest or statement may name: the server's identifier alphabet, and never a name that
 * plain objects already carry (`constructor`, `__proto__`, ...), which as a key would hit or change what the device
 * holds (review M13-05).
 */
function projectIdOk(p: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,100}$/.test(p) && !(p in Object.prototype);
}

function statementOf(raw: unknown): RevocationStatement | null {
  const s = raw as Partial<RevocationStatement> | null;
  if (!s || typeof s !== 'object' || Array.isArray(s) || s.v !== 1) return null;
  if (s.kind !== 'membership-removed' && s.kind !== 'device-revoked' && s.kind !== 'scope-reduced') return null;
  if (typeof s.workspaceId !== 'string' || typeof s.memberId !== 'string' || typeof s.deviceId !== 'string' || typeof s.issuedAt !== 'string') return null;
  if (!Number.isSafeInteger(s.epoch) || (s.epoch as number) < 0) return null;
  if (!Array.isArray(s.removedProjectIds) || !s.removedProjectIds.every((x) => typeof x === 'string' && projectIdOk(x))) return null;
  if (s.kind === 'scope-reduced' && s.removedProjectIds.length === 0) return null;
  // Only a scope reduction names projects; another kind naming some is malformed, not partly believed (review M11-08).
  if (s.kind !== 'scope-reduced' && s.removedProjectIds.length > 0) return null;
  return s as RevocationStatement;
}

/**
 * The one check of a signed statement, wherever it arrives: in a refusal or in a scope manifest (review M12-02). It
 * must be well formed, name this workspace and member (and this device, for a device revocation), and its signature
 * must verify over exactly its own canonical text with the workspace's pinned key. A verifier that throws counts as a
 * failed verification (review M12-12). Anything else is null: not believed.
 */
export async function verifiedStatement(raw: { statement?: unknown; signature?: unknown }, self: SelfIds, verify: VerifySignature): Promise<VerifiedRevocation | null> {
  const s = statementOf(raw.statement);
  if (!s || typeof raw.signature !== 'string' || !raw.signature) return null;
  if (s.workspaceId !== self.workspaceId || s.memberId !== self.memberId) return null;
  if (s.kind === 'device-revoked' && s.deviceId !== self.deviceId) return null;
  let ok = false;
  try {
    ok = await verify(statementText(s), raw.signature);
  } catch {
    ok = false;
  }
  if (!ok) return null;
  switch (s.kind) {
    case 'device-revoked':
      return { kind: 'device-revoked', workspaceId: s.workspaceId, epoch: s.epoch } as VerifiedRevocation;
    case 'membership-removed':
      return { kind: 'membership-removed', workspaceId: s.workspaceId, epoch: s.epoch } as VerifiedRevocation;
    case 'scope-reduced':
      return { kind: 'scope-reduced', workspaceId: s.workspaceId, epoch: s.epoch, removedProjectIds: [...s.removedProjectIds] } as VerifiedRevocation;
  }
}

/**
 * Turns a server answer into an access signal (B-07). Anything not proven to be a revocation for this client is an
 * unreachable server, a refusal or an expired sign-in, which keep working and delete nothing:
 * - no answer, a 5xx, a redirect or a 200 from a captive portal: unreachable;
 * - 401: the sign-in expired;
 * - 403 without a statement that `verifiedStatement` accepts: refused, not a revocation (a forged, replayed or
 *   misdirected answer is not believed);
 * - a verified statement for this client: the revocation it states (`applySignal` then compares its epoch).
 */
export async function signalFromAnswer(answer: ServerAnswer, self: SelfIds, verify: VerifySignature): Promise<AccessSignal> {
  if (answer.status === 401) return { kind: 'session-expired' };
  if (answer.status !== 403) return { kind: 'network-timeout' };
  if (!/^application\/json\b/i.test(answer.contentType)) return { kind: 'refused' };
  const b = answer.body as { code?: unknown; statement?: unknown; signature?: unknown } | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || b.code !== REVOKED_CODE) return { kind: 'refused' };
  return (await verifiedStatement(b, self, verify)) ?? { kind: 'refused' };
}

/**
 * Checks a scope manifest from an authorized answer: `{ epoch, projects: { [projectId]: givenAt }, statements:
 * [{ statement, signature }] }`. A malformed manifest is null (the answer is not applied). Each statement is checked by
 * `verifiedStatement`; one that fails, is not a scope reduction or is newer than the manifest is left out, not
 * believed, so the projects it names stay locked and awaiting.
 */
export async function verifyScope(raw: unknown, self: SelfIds, verify: VerifySignature): Promise<VerifiedScope | null> {
  const m = raw as { epoch?: unknown; projects?: unknown; statements?: unknown } | null;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  if (!Number.isSafeInteger(m.epoch) || (m.epoch as number) < 0) return null;
  const epoch = m.epoch as number;
  if (!m.projects || typeof m.projects !== 'object' || Array.isArray(m.projects)) return null;
  const projects: Record<Id, number> = {};
  for (const [p, g] of Object.entries(m.projects as Record<string, unknown>)) {
    if (!projectIdOk(p)) return null;
    if (!Number.isSafeInteger(g) || (g as number) < 0 || (g as number) > epoch) return null;
    projects[p] = g as number;
  }
  if (!Array.isArray(m.statements)) return null;
  const statements: ScopeReduced[] = [];
  for (const raw of m.statements) {
    if (!raw || typeof raw !== 'object') continue;
    const s = await verifiedStatement(raw as { statement?: unknown; signature?: unknown }, self, verify);
    if (s && s.kind === 'scope-reduced' && s.epoch <= epoch) statements.push(s);
  }
  return { epoch, projects, statements } as unknown as VerifiedScope;
}

// ---------------------------------------------------------------------------------------------------------------
// Offline authorization (B-07, D-46). A device that cannot reach the server keeps using its authorized copy for the
// project's offline period, counted from its last authorized contact; then the project's content is locked, not
// deleted, until the server answers again. Only a confirmed revocation removes bytes.

/** Days a project's content stays usable without contact with the server. */
export const OFFLINE_DAYS = { default: 30, min: 1, max: 90 } as const;

/** The project's policy, bounded; online-only projects (REQ-ACL-09) keep no usable offline copy at all. */
export function offlineDays(policy: { onlineOnly: boolean; offlineDays?: number }): number {
  if (policy.onlineOnly) return 0;
  const d = policy.offlineDays ?? OFFLINE_DAYS.default;
  return Number.isFinite(d) ? Math.min(OFFLINE_DAYS.max, Math.max(OFFLINE_DAYS.min, Math.round(d))) : OFFLINE_DAYS.default;
}

/** How far the clock may be behind a recorded time before it counts as set back (review M12-12). */
export const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Whether a project's cached content may be used now, from the last authorized contact (ISO times). Both times are
 * read from this device's own clock: `lastAuthorizedAt` when an authorized answer arrived, `latestSeenAt` the latest
 * time the device has observed. A clock more than `CLOCK_TOLERANCE_MS` earlier than either was set back, and locks
 * rather than extending the period (review M11-09); an unreadable recorded time locks too (review M12-12). On the
 * user's own computer this is a soft limit: a device whose clock and stored times are changed together is not
 * stopped (Q-16).
 */
export function offlineAccess(lastAuthorizedAt: string | null, now: string, days: number, latestSeenAt?: string): { usable: true; until: string } | { usable: false; reason: 'online-only' | 'never-authorized' | 'offline-period-ended' | 'clock-set-back' } {
  if (days === 0) return { usable: false, reason: 'online-only' };
  if (!lastAuthorizedAt) return { usable: false, reason: 'never-authorized' };
  const last = Date.parse(lastAuthorizedAt);
  const t = Date.parse(now);
  if (Number.isNaN(last) || Number.isNaN(t)) return { usable: false, reason: 'never-authorized' };
  const seen = latestSeenAt === undefined ? last : Date.parse(latestSeenAt);
  if (Number.isNaN(seen) || t < last - CLOCK_TOLERANCE_MS || t < seen - CLOCK_TOLERANCE_MS) return { usable: false, reason: 'clock-set-back' };
  const until = last + days * 24 * 60 * 60 * 1000;
  return t < until ? { usable: true, until: new Date(until).toISOString() } : { usable: false, reason: 'offline-period-ended' };
}

/** What happens to a member's own notes in a project when their access ends (D-46, project policy). */
export type KeepOwnNotes = 'keep-text' | 'discard';

/**
 * Steps after a lock (B-07). A confirmed revocation removes the protected bytes from every cache the application
 * manages, after the lock; an offline period that ended, or a restored backup, only locks until the server answers.
 */
export function afterLock(cause: 'revoked' | 'offline-period-ended' | 'clock-set-back' | 'restored-backup', keepOwnNotes: KeepOwnNotes): { purge: boolean; keepOwnNotes: KeepOwnNotes | 'unchanged'; unlockOnContact: boolean } {
  if (cause === 'revoked') return { purge: true, keepOwnNotes, unlockOnContact: false };
  return { purge: false, keepOwnNotes: 'unchanged', unlockOnContact: true };
}
