import { createHash, randomBytes } from 'node:crypto';
import { RefusedError } from './errors';
import type { SecretStore } from './serverSession';

const KEYS = 'backup-key:personal-library';
const KEYS_MAX = 10;
const KEY = /^[A-Za-z0-9_-]{43}$/;

/** The keys that encrypt the copies of one person's backups, wherever the copies go: one key file opens them all. */
export class BackupKeys {
  /** `keep` notes that the person has the key file; before that nothing is copied anywhere. */
  constructor(private readonly secrets: SecretStore, private readonly keep: (kept: boolean) => void) {}

  /** The settings of another computer say nothing about the keys of this one. */
  async start(kept: boolean): Promise<void> {
    if (kept && !(await this.all()).length) this.keep(false);
  }

  /** The newest first; that one is used for new copies, the others open older ones. */
  async all(): Promise<string[]> {
    return ((await this.secrets.get(KEYS)) ?? '').split('\n').filter((k) => KEY.test(k));
  }

  /** The text of the key file the person keeps. Made at the first use; never logged and never sent anywhere. */
  async file(): Promise<string> {
    let [key] = await this.all();
    if (!key) {
      key = randomBytes(32).toString('base64url');
      await this.secrets.set(KEYS, key);
    }
    // Named after the key, so that the file of another key is not saved over this one (review M44-14).
    const named = createHash('sha256').update(`backup key ${key}`).digest('hex').slice(0, 6);
    return `ResearchBase backup key ${named}\n\nThis opens the encrypted copies of your library. Nobody can open them without it, also not\nResearchBase or the service that keeps them. Keep this file where the copies are not.\n\n${key}\n`;
  }

  /** The person says that they have the file. */
  async kept(): Promise<void> {
    if (!(await this.all()).length) throw new RefusedError('There is no backup key yet. Save it first.');
    this.keep(true);
  }

  /** A key file from another computer, or of earlier copies. */
  async use(text: string): Promise<void> {
    const key = text.split(/\r?\n/).map((l) => l.trim()).find((l) => KEY.test(l));
    if (!key) throw new RefusedError('This file holds no backup key. Choose the file that was saved when the copies were set up.');
    const others = (await this.all()).filter((k) => k !== key);
    if (others.length >= KEYS_MAX) throw new RefusedError('This computer keeps ten backup keys already. Nothing was changed. Use one of them.');
    await this.secrets.set(KEYS, [key, ...others].join('\n'));
    this.keep(true);
  }
}
