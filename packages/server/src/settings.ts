import { issuerProblem, oidcVerifier, type IdentityVerifier } from './identity';
import { publicOrigin } from './sessions';
import type { WorkspaceCreators } from './workspaces';
import { HEX_SHA256 } from '@researchbase/domain/keyAccounts';

/** The settings a server's operator gives by name, the same on a group's own machine and on a hosted server. */
export interface Settings {
  identity?: IdentityVerifier;
  origin: string;
  workspaceCreators: WorkspaceCreators;
  storageQuotaBytes?: number;
  /** How people sign in (ADR 0052 §6): a provider, a computer's key, or both. */
  signIn: SignInWays;
  /** The SHA-256 of the creator's code, in hexadecimal (ADR 0052 §3). */
  creatorCodeHash?: string;
  /** A one-time owner recovery: the SHA-256 of its code and the group it makes an owner of (ADR 0052 §3). */
  ownerRecovery?: { hash: string; workspaceId: string };
}
export interface SignInWays { provider: boolean; key: boolean }
export type SettingValues = Record<string, string | undefined>;

/** Reads and checks them at the start, so a mistake is reported then and not at the first sign-in (review M14-03). `log` says what is not set up. */
export function readSettings(env: SettingValues, log: (line: string) => void, defaultOrigin?: string): Settings {
  const issuer = env.RB_SERVER_OIDC_ISSUER;
  const clientId = env.RB_SERVER_OIDC_CLIENT_ID;
  if (!issuer !== !clientId) throw new Error('Set both RB_SERVER_OIDC_ISSUER and RB_SERVER_OIDC_CLIENT_ID, or neither.');
  const problem = issuer ? issuerProblem(issuer) : null;
  if (problem) throw new Error(`RB_SERVER_OIDC_ISSUER: ${problem}`);

  // The address desktops connect to; sign-ins are bound to it (review M14-01).
  const at = env.RB_SERVER_PUBLIC_ORIGIN ?? defaultOrigin;
  if (!at) throw new Error('Set RB_SERVER_PUBLIC_ORIGIN to the address desktops connect to.');
  // Who may create workspaces (review M16-07): `*` for anyone signed in, or emails their provider verified, separated
  // by commas. Unset: nobody, until the operator says.
  const listed = (env.RB_WORKSPACE_CREATORS ?? '').trim();
  const storageQuotaBytes = wholeNumber(env, 'RB_STORAGE_QUOTA_BYTES');
  const signIn = signInWays(env.RB_SIGN_IN, !!issuer, listed === '*');
  const creatorCodeHash = env.RB_CREATOR_CODE?.trim() || undefined;
  if (creatorCodeHash && !HEX_SHA256.test(creatorCodeHash)) throw new Error('RB_CREATOR_CODE: the SHA-256 of the creator’s code in hexadecimal, 64 characters, as the wizard writes it.');
  const recovery = env.RB_OWNER_RECOVERY?.trim() || undefined;
  const m = recovery ? /^([0-9a-f]{64}):([A-Za-z0-9_-]{1,64})$/.exec(recovery) : null;
  if (recovery && !m) throw new Error('RB_OWNER_RECOVERY: the SHA-256 of the recovery code in hexadecimal, a colon, and the group’s identifier.');
  if ((creatorCodeHash || recovery) && !signIn.key) throw new Error('RB_CREATOR_CODE and RB_OWNER_RECOVERY are for sign-in with a computer’s key: set RB_SIGN_IN to key or provider,key.');
  // What is not set up, said for the ways this server takes (review W5S1-09).
  if (!signIn.provider && !signIn.key) log('sign-in is not set up: set RB_SERVER_OIDC_ISSUER and RB_SERVER_OIDC_CLIENT_ID, or RB_SIGN_IN=key with RB_CREATOR_CODE');
  if (signIn.provider && !listed) log('nobody signed in with the provider may create workspaces: set RB_WORKSPACE_CREATORS to the organisers\' emails, or * for anyone signed in');
  if (signIn.key && !creatorCodeHash) log('no computer may create groups with its key: set RB_CREATOR_CODE to the SHA-256 of the creator’s code');
  return {
    signIn,
    ...(creatorCodeHash ? { creatorCodeHash } : {}),
    ...(m ? { ownerRecovery: { hash: m[1]!, workspaceId: m[2]! } } : {}),
    origin: publicOrigin(at),
    ...(issuer && clientId ? { identity: oidcVerifier([{ issuer, clientId }]) } : {}),
    workspaceCreators: listed === '*' ? 'anyone' : { emails: listed.split(',').map((e) => e.trim()).filter(Boolean) },
    ...(storageQuotaBytes === undefined ? {} : { storageQuotaBytes }),
  };
}

export function wholeNumber(env: SettingValues, name: string): number | undefined {
  const text = env[name]?.trim();
  if (!text) return undefined;
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name}: a whole number of bytes`);
  return n;
}

/**
 * RB_SIGN_IN (ADR 0052 §6): `provider` (the default where an issuer is set), `key`, or `provider,key`. A server with no
 * way to sign in still starts and says so; only contradictions refuse to start.
 */
export function signInWays(value: string | undefined, hasIssuer: boolean, anyoneCreates: boolean): SignInWays {
  const v = value?.trim();
  if (!v) return { provider: hasIssuer, key: false };
  const parts = v.split(',').map((p) => p.trim());
  if (!parts.every((p) => p === 'provider' || p === 'key') || new Set(parts).size !== parts.length) throw new Error('RB_SIGN_IN: provider, key, or provider,key.');
  const ways = { provider: parts.includes('provider'), key: parts.includes('key') };
  if (ways.provider && !hasIssuer) throw new Error('RB_SIGN_IN names provider, but RB_SERVER_OIDC_ISSUER and RB_SERVER_OIDC_CLIENT_ID are not set.');
  if (ways.key && !ways.provider && anyoneCreates) throw new Error('RB_WORKSPACE_CREATORS=* lets anyone signed in create groups; with sign-in by key only, groups are created with the creator’s code. Remove RB_WORKSPACE_CREATORS.');
  return ways;
}
