import { B64URL_32, B64URL_64, KEY_ISSUER } from '@researchbase/domain/keyAccounts';
import { keyProtection } from './systemWords';
import { ask, refusal, SignInError, signInProviders, type GatewayFor, type ServerTokens, type SignInProvider } from './signIn';

/**
 * Signing in to a group server with this computer's own key (ADR 0052 §1). The key is the main process's: the core asks
 * it for a fresh value, sends that value to the server, and hands the server's proof back. Main signs only after it
 * checked the proof with the pinned server key and the address the desktop connects to (ADR52R-04), so a server that
 * relays another's answers gets nothing it can use, and nothing carrying the key is sent before.
 */

/** Stands for "this computer's key" where a provider's issuer is chosen. */
export const KEY_WAY = KEY_ISSUER;

/** What the main process does with this computer's keys (`apps/desktop/electron/deviceKeys.ts`). */
export interface DeviceKeyHost {
  available(): Promise<boolean>;
  /** False when the file of keys exists and cannot be read here (ADR 0052 §1). */
  readable(): Promise<boolean>;
  /** On the person's explicit choice, where the keys cannot be read: sets them aside, so a new key can be made. */
  startAgain(): Promise<void>;
  publicKey(serverKey: string): Promise<string | null>;
  proofValue(origin: string, serverKey: string): Promise<string>;
  sign(o: { origin: string; serverKey: string; proof: string; challenge: string; create: boolean }): Promise<{ publicKey: string; signature: string } | null>;
  /** `tag`: what the value is for; the same unbound value comes back for the same tag (a retried join). */
  commit(serverKey: string, tag?: string): Promise<string>;
  bind(serverKey: string, commitment: string, workspaceId: string, memberId: string): Promise<void>;
  value(serverKey: string, workspaceId: string, memberId: string): Promise<string | null>;
  lastSession(serverKey: string): Promise<string | null>;
  setSession(serverKey: string, session: string | null): Promise<void>;
  forget(serverKey: string): Promise<void>;
}

export type KeyReason = { invitation: string; commitment: string } | { creatorCode: string } | { recoveryCode: string; commitment: string };

export interface KeyTokens extends ServerTokens {
  sessionId: string;
  joined?: { workspaceId: string; memberId: string; status: 'active' | 'pending' };
  owner?: { workspaceId: string; memberId: string };
  creator?: boolean;
  /** Another computer signed in with this key since this one did (ADR52S-01). */
  usedElsewhere?: { at: string; deviceName: string | null };
}

/** A refusal of the server, with its code, for the caller to choose the next request by (ADR52S-03). */
export class KeySignInError extends SignInError {
  constructor(code: SignInError['code'], message: string, readonly told: string | null) {
    super(code, message);
  }
}

/** Said where this computer's keys cannot be read; Groups then offers to start again (review R4-W5S2-01). */
export const KEYS_UNREADABLE = 'This computer’s keys for groups cannot be read here: another account of this computer, a copied folder, or a damaged file. In Sync and storage, choose “Start again with a new key”, then join with a new invitation.';

/** Keys kept here, while the system's protection that opens them is not available (review R4-W5S2b-01). */
export const KEYS_WITHOUT_PROTECTION = (): string =>
  `This computer’s keys for groups are kept with ${keyProtection()}, which is not available now, so the groups joined with them cannot sign in. Unlock it, or sign in to this computer as you usually do, then start ResearchBase again. Nothing was changed.`;

/** The main process's refusals, in words. */
export function deviceKeyProblem(e: unknown): SignInError | null {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'no-proof') return new SignInError('refused', 'The server did not prove that it is the one you joined. Nothing was sent. Ask whoever runs it before you go on.');
  if (code === 'no-protection') return new SignInError('refused', `This computer cannot keep a key for the group safely: ${keyProtection()} is not available here. Join from a computer where it is, or ask for a group with a sign-in provider.`);
  if (code === 'unreadable') return new SignInError('refused', KEYS_UNREADABLE);
  return null;
}

/** How a server takes sign-ins (ADR 0052 §6). A server from before asks its providers only. */
export async function signInWays(o: { origin: string; gateway: GatewayFor }): Promise<{ providers: SignInProvider[]; key: boolean }> {
  const r = await ask(o.gateway, o.origin, 'GET', '/v1/identity/ways');
  if (r.status === 404) return { providers: await signInProviders(o), key: false };
  if (r.status !== 200) throw refusal(r);
  const { providers, signIn } = r.json;
  if (!Array.isArray(providers) || !Array.isArray(signIn) || providers.length > 20) throw new SignInError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');
  const list = providers.flatMap((p: unknown) => {
    const q = p as Record<string, unknown> | null;
    return q && typeof q.issuer === 'string' && typeof q.clientId === 'string' ? [{ issuer: q.issuer, clientId: q.clientId }] : [];
  });
  return { providers: signIn.includes('provider') ? list : [], key: signIn.includes('key') };
}

const ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * Signs in with this computer's key. `create`: make a key when there is none, for a first join; otherwise a computer
 * without one is told to join with an invitation.
 */
export async function keySignIn(o: {
  origin: string;
  serverKey: string;
  gateway: GatewayFor;
  keys: DeviceKeyHost;
  deviceName: string;
  create: boolean;
  reason?: KeyReason;
  name?: string;
  signal?: AbortSignal;
}): Promise<KeyTokens> {
  const origin = new URL(o.origin).origin;
  const viaMain = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      throw deviceKeyProblem(e) ?? e;
    }
  };
  const value = await viaMain(() => o.keys.proofValue(origin, o.serverKey));
  const proved = await ask(o.gateway, origin, 'POST', '/v1/identity/prove', { value }, o.signal);
  if (proved.status !== 200) throw refusal(proved);
  if (typeof proved.json.signature !== 'string' || !B64URL_64.test(proved.json.signature)) throw new SignInError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');
  const c = await ask(o.gateway, origin, 'POST', '/v1/identity/challenge', undefined, o.signal);
  if (c.status !== 200) throw refusal(c);
  if (typeof c.json.challenge !== 'string' || !c.json.challenge) throw new SignInError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');
  const challenge = c.json.challenge;
  const signed = await viaMain(() => o.keys.sign({ origin, serverKey: o.serverKey, proof: proved.json.signature as string, challenge, create: o.create }));
  if (!signed) throw new KeySignInError('refused', 'This computer has not joined a group on this server. Join with an invitation.', 'no-key');
  const lastSession = await o.keys.lastSession(o.serverKey);
  if (o.signal?.aborted) throw new SignInError('cancelled', 'The sign-in was cancelled.');
  const s = await ask(o.gateway, origin, 'POST', '/v1/session', {
    key: signed, challenge, deviceName: o.deviceName,
    ...(o.reason ? { reason: o.reason } : {}), ...(o.name !== undefined ? { name: o.name } : {}), ...(lastSession ? { lastSession } : {}),
  });
  if (s.status !== 201) {
    const r = refusal(s);
    throw new KeySignInError(r.code, r.message, typeof s.json.code === 'string' ? s.json.code : null);
  }
  const j = s.json;
  const { accessToken, refreshToken, accountId, deviceId, sessionId } = j;
  if (![accessToken, refreshToken].every((x) => typeof x === 'string' && x && x.length <= 4_000) || ![accountId, deviceId, sessionId].every((x) => typeof x === 'string' && ID.test(x))) {
    throw new SignInError('not-understood', 'The server’s answer was not understood. Try again; if it stays, tell whoever runs the server.');
  }
  await o.keys.setSession(o.serverKey, sessionId as string);
  const membership = (m: unknown) => {
    const x = m as Record<string, unknown> | null;
    return x && typeof x.workspaceId === 'string' && ID.test(x.workspaceId) && typeof x.memberId === 'string' && ID.test(x.memberId) ? { workspaceId: x.workspaceId, memberId: x.memberId } : null;
  };
  const joined = membership(j.joined);
  const owner = membership(j.owner);
  const u = j.usedElsewhere as Record<string, unknown> | undefined;
  return {
    accessToken, refreshToken, accountId, deviceId, sessionId,
    ...(joined ? { joined: { ...joined, status: (j.joined as { status?: unknown }).status === 'active' ? 'active' : 'pending' } } : {}),
    ...(owner ? { owner } : {}),
    ...(j.creator === true ? { creator: true } : {}),
    ...(u && typeof u.at === 'string' ? { usedElsewhere: { at: u.at.slice(0, 40), deviceName: typeof u.deviceName === 'string' ? u.deviceName.slice(0, 80) : null } } : {}),
  } as KeyTokens;
}

/** A value of 32 bytes the main process made, as base64url. */
export const isValue = (v: unknown): v is string => typeof v === 'string' && B64URL_32.test(v);
