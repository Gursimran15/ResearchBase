/** What a person should hear about their backups, and nothing while all is well. `days` since the last one, or since the first paper. */
export interface BackupDue { what: 'never' | 'old' | 'copy'; days: number }
export interface BackupState {
  now: string;
  /** Days; null: the person wants no reminder. */
  reminder: number | null;
  lastBackup: string | null;
  /** The folder for encrypted copies is in use: then the newest copy counts, for a backup on the same disk is lost with it. */
  toFolder: boolean;
  lastCopy: string | null;
  /** When the first paper came; null where there is nothing to lose. */
  firstPaper: string | null;
}

export function backupDue(s: BackupState): BackupDue | null {
  if (s.reminder === null || s.firstPaper === null) return null;
  const last = s.toFolder ? s.lastCopy : s.lastBackup;
  const days = Math.floor((Date.parse(s.now) - Date.parse(last ?? s.firstPaper)) / 86_400_000);
  if (!(days >= s.reminder)) return null;
  return { what: s.toFolder ? 'copy' : last === null ? 'never' : 'old', days };
}
