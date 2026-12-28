import { readSealed, SealedFileError, SealedWriter, type EntrySink, type SealedKind } from '@researchbase/core/store/sealedFile';

/** The encrypted backup file of a group server (ADR 0022), in the form `sealedFile.ts` describes. */
const GROUP: SealedKind = { magic: 'RBGB1\n', label: 'researchbase-group-backup', foreign: 'This is not a backup of a ResearchBase group server.' };

/** An entry: the database, or one object of the file store. */
export interface BackupEntry { name: 'database' | 'object'; key?: string; size: number }

export { SealedFileError as BackupError, type EntrySink };
export class BackupWriter extends SealedWriter<BackupEntry> {
  constructor(file: string, key: Uint8Array) { super(file, key, GROUP); }
}
export const readBackup = (file: string, key: Uint8Array, open: (e: BackupEntry) => EntrySink): Promise<unknown> => readSealed(file, key, GROUP, open);
