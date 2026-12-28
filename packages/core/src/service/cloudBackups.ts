import type { AppSettings } from '@researchbase/domain/client';
import type { BackupPlace } from './backupPlace';
import { RefusedError } from './errors';
import { SealedCopies, type CopyOptions } from './sealedCopies';

type State = AppSettings['microsoft'];

/** Encrypted copies of backups in an account at Microsoft (REQ-MS-01): what `SealedCopies` does, and the sign-in. */
export class CloudBackups extends SealedCopies<State> {
  private readonly account: BackupPlace;

  constructor(o: Omit<CopyOptions<State>, 'place' | 'temp' | 'where' | 'missing' | 'signedOut'> & { place: BackupPlace }) {
    super({
      ...o, temp: 'cloud', where: 'OneDrive', signedOut: () => o.write({ connected: false }),
      missing: () => (o.read().connected ? null : 'Sign in to the Microsoft account first.'),
    });
    this.account = o.place;
  }

  /** What the settings say is compared with what this computer can still do. */
  async compare(): Promise<void> {
    if (this.o.read().connected && !(await this.account.signedIn())) this.o.write({ connected: false });
  }

  async set(patch: Partial<Pick<State, 'clientId' | 'tenant' | 'onedriveBackup' | 'keep'>>): Promise<void> {
    const s = this.o.read();
    const next = { clientId: (patch.clientId ?? s.clientId).trim(), tenant: (patch.tenant ?? s.tenant).trim() || 'common' };
    const other = next.clientId !== s.clientId || next.tenant !== s.tenant;
    const problem = other && next.clientId ? this.account.problem(next) : null;
    if (problem) throw new RefusedError(problem);
    if (other) {
      this.idle();
      // A sign-in belongs to the registration it was made with.
      await this.account.signOut();
      this.o.write({ ...next, connected: false, account: null, lastError: null });
    }
    if (patch.onedriveBackup !== undefined) this.o.write({ onedriveBackup: patch.onedriveBackup });
    if (patch.keep !== undefined) this.o.write({ keep: patch.keep });
  }

  async connect(): Promise<void> {
    const { account } = await this.job('signing-in', (signal) => this.account.signIn(signal));
    this.o.write({ connected: true, account });
  }

  async disconnect(): Promise<void> {
    this.idle();
    await this.account.signOut();
    this.o.write({ connected: false, account: null, lastError: null });
  }
}
