import { MigrationsUndoneError, UndoRecordUnreadableError } from '@researchbase/core/db/migrateAll';
import { NewerSchemaError } from '@researchbase/core/db/migrations';
import { PUBLIC_REPOSITORY } from '@researchbase/core/update/releases';
import { explain } from './fatalMessage';

describe('what a start that cannot open the data folder says (ADR 0064 §9.5)', () => {
  it('says every database was put back only when it was, and then sends the person to the version before', () => {
    const all = explain(new MigrationsUndoneError(17, '/d/backups/app-schema16.db', new Error('x'), 'app.db', true, []));
    expect(all).toMatchObject({ reason: 'migration' });
    expect(all.message).toContain('every database was put back as it was');
    expect(all.message).toContain(`${PUBLIC_REPOSITORY}/releases`);
  });

  it('names each database not put back and its copy, and does not send the person to a version that would refuse it (review R7-3b-01)', () => {
    const left = [{ which: 'workspaces/w/workspace.db', file: '/d/workspaces/w/workspace.db', copy: '/d/workspaces/w/backups/workspace-schema16-t.db', before: 16 }];
    const m = explain(new MigrationsUndoneError(17, '/d/x.db', new Error('x'), 'groups/g/workspace.db', false, left)).message;
    expect(m).not.toContain('every database was put back');
    expect(m).toContain('one database could not be put back yet');
    expect(m).toContain('start it again');
    expect(m).toContain('/d/workspaces/w/backups/workspace-schema16-t.db in place of /d/workspaces/w/workspace.db');
    expect(m).toContain('do not install another version yet');
    // Putting it back by hand is safe: a later version leaves such a database as it is (review R7-4-01).
    expect(m).toContain('leaves a database put back this way as it is');
    // The changed database's log files go too, as putBack removes them (review R7-4b-06).
    expect(m).toContain('delete the files with the same name ending in -wal and -shm');
  });

  it('names an unreadable record of an unfinished restore, says nothing was changed, and what to delete only when (review R7-4-08)', () => {
    const m = explain(new UndoRecordUnreadableError('/d/migration-undo.json'));
    expect(m).toMatchObject({ reason: 'migration' });
    expect(m.message).toContain('/d/migration-undo.json');
    expect(m.message).toContain('Nothing was changed');
    expect(m.message).toContain('If the version you used before opens your library, delete only that record');
  });

  it('names no review or other development reference in what the person reads (review R7-4b-06)', () => {
    const left = [{ which: 'app.db', file: '/d/app.db', copy: '/d/backups/app-schema1-t.db', before: 1 }];
    for (const err of [new MigrationsUndoneError(17, '/d/x.db', new Error('x'), 'app.db', true, []), new MigrationsUndoneError(17, '/d/x.db', new Error('x'), 'app.db', false, left), new UndoRecordUnreadableError('/d/migration-undo.json'), new NewerSchemaError(20, 17), new Error('x')]) {
      expect(explain(err).message).not.toMatch(/\breview\b|\bR\d-|\bD-\d|\bADR\b/);
    }
  });

  it('refuses a newer library without changing it', () => {
    expect(explain(new NewerSchemaError(20, 17)).message).toMatch(/newer version.*Nothing was changed/);
  });
});
