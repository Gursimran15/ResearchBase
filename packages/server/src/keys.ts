/**
 * The server's signing key (B-07, ADR 0011): Ed25519 through WebCrypto, which Node and Workers both provide. It signs
 * revocation statements, so a client can tell a real revocation from any other refusal. Clients pin the public key
 * when they join. Rollover (a new key announced under the old one) is specified with the server's key storage.
 */
export interface ServerKeys {
  /** The public key, raw 32 bytes as base64url, which clients pin. */
  publicKey: string;
  /** Signs UTF-8 text; base64url signature. */
  sign(text: string): Promise<string>;
}

const ALG = { name: 'Ed25519' } as const;

/** An Ed25519 private key as a JWK (RFC 8037): the only form the server stores. */
export interface Ed25519Jwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  d: string;
  [k: string]: unknown;
}

export function toBase64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('Not base64url.');
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

/** A new key pair, with the private key exported as a JWK for the server's own storage. */
export async function generateKeys(): Promise<{ privateJwk: Ed25519Jwk; keys: ServerKeys }> {
  const pair = (await crypto.subtle.generateKey(ALG, true, ['sign', 'verify'])) as { privateKey: Parameters<typeof crypto.subtle.exportKey>[1] };
  const privateJwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as unknown as Ed25519Jwk;
  return { privateJwk, keys: await keysFromJwk(privateJwk) };
}

/** The JWK form of `importKey`, which the Node type library declares only through the DOM's `JsonWebKey`. */
function importJwk(jwk: Ed25519Jwk): Promise<Parameters<typeof crypto.subtle.sign>[1]> {
  const importKey = crypto.subtle.importKey.bind(crypto.subtle) as unknown as (format: 'jwk', key: Ed25519Jwk, alg: typeof ALG, extractable: false, usages: ['sign']) => Promise<Parameters<typeof crypto.subtle.sign>[1]>;
  return importKey('jwk', jwk, ALG, false, ['sign']);
}

/** Keys from a stored private JWK (Ed25519, OKP). */
export async function keysFromJwk(jwk: Ed25519Jwk): Promise<ServerKeys> {
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.d !== 'string' || typeof jwk.x !== 'string') throw new Error('Not an Ed25519 private key.');
  const privateKey = await importJwk(jwk);
  const publicKey = jwk.x;
  const keys: ServerKeys = {
    publicKey,
    async sign(text) {
      return toBase64Url(new Uint8Array(await crypto.subtle.sign(ALG, privateKey, new TextEncoder().encode(text))));
    },
  };
  // The published key must verify what the private key signs: otherwise clients would pin a key under which no
  // revocation ever verifies, and revocations would silently stop being believed (review M11-07).
  const probe = `researchbase-key-probe:${publicKey}`;
  if (!(await verify(publicKey, probe, await keys.sign(probe)))) throw new Error('The server key’s public part does not match its private part.');
  return keys;
}

/** Verifies a signature against a pinned public key (base64url raw). False on any malformed input. */
export async function verify(publicKey: string, text: string, signature: string): Promise<boolean> {
  try {
    const raw = fromBase64Url(publicKey);
    const sig = fromBase64Url(signature);
    if (raw.length !== 32 || sig.length !== 64) return false;
    const key = await crypto.subtle.importKey('raw', raw, ALG, false, ['verify']);
    return await crypto.subtle.verify(ALG, key, sig, new TextEncoder().encode(text));
  } catch {
    return false;
  }
}
