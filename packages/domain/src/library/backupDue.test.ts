import { backupDue, type BackupState } from './backupDue';

const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString();
const s = (over: Partial<BackupState>): BackupState => ({ now: day(20), reminder: 14, lastBackup: null, toFolder: false, lastCopy: null, firstPaper: day(0), ...over });

describe('the reminder of a backup', () => {
  it.each([
    ['never made, papers for 20 days', {}, { what: 'never', days: 20 }],
    ['never made, the first paper is recent', { firstPaper: day(10) }, null],
    ['nothing to lose', { firstPaper: null }, null],
    ['recent', { lastBackup: day(7) }, null],
    ['exactly as old as chosen', { lastBackup: day(6) }, { what: 'old', days: 14 }],
    ['not wanted', { reminder: null }, null],
    ['the folder was away: the backup beside the library does not count', { lastBackup: day(19), toFolder: true, lastCopy: day(2) }, { what: 'copy', days: 18 }],
    ['never copied to the folder', { lastBackup: day(19), toFolder: true }, { what: 'copy', days: 20 }],
    ['a clock that was set back', { lastBackup: day(400) }, null],
  ] as [string, Partial<BackupState>, ReturnType<typeof backupDue>][])('%s', (_n, over, due) => { expect(backupDue(s(over))).toEqual(due); });
});
