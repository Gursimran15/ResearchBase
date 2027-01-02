/**
 * The public keys an update must be signed with (D-236, ADR 0064 §3 and §9.2, REQ-UPD-03). Two keys are accepted: the
 * owner's signing key, and a second one the owner keeps offline to sign with if the first is lost, and to remove a
 * compromised one with. Each is the 32 bytes of an Ed25519 public key, in base64.
 *
 * The owner makes the keys before the first signed release (M7); the implementer never sees a private key. Until the
 * owner's keys are here, this build accepts no update at all and says so. A packaged build takes its keys from this
 * file only: no setting or environment variable adds or changes one (§9.2).
 *
 * Each key is written on one line as `{ id: 'owner', publicKey: '<base64>' },`: `publish.py` reads this file at the
 * release's tag in that form to check the release's signature (tools/public/sign_release.mjs, docs/RELEASE.md).
 */
export interface UpdateKey {
  /** A short name shown in messages: which key signed, never the key itself. */
  id: string;
  /** The Ed25519 public key's 32 bytes, base64. */
  publicKey: string;
}

export const UPDATE_KEYS: readonly UpdateKey[] = [
  { id: 'owner', publicKey: 'PzPMXt91eLCdQoLUyirG5ay4RS0XOkUrb/ox3k7f4Sg=' },
  { id: 'second', publicKey: 'Zw4gjfCtTYt309mJNs+g2/hAuuP+3tAiVVvaqvnTcAg=' },
];
