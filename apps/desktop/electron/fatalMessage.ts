// What the person is told when the core cannot open the data folder at a start (review M1-04; ADR 0064 §9.5). Kept
// apart from coreHost.ts, whose loading starts the core's process, so that it can be tested.
import { MigrationError, NewerSchemaError } from '@researchbase/core/db/migrations';
import { MigrationsUndoneError, UndoRecordUnreadableError } from '@researchbase/core/db/migrateAll';
import { RestoreStuckError } from '@researchbase/core/service/restore';
import { PUBLIC_REPOSITORY } from '@researchbase/core/update/releases';

/** Where the version used before is found (ADR 0064 §5; review R7-3-07). */
const EARLIER = `Every version is on the releases page, ${PUBLIC_REPOSITORY}/releases; an AppImage that updated itself also kept the one before beside it, with .previous added to its name.`;

export type Fatal = { reason: 'self-check' | 'newer-schema' | 'migration' | 'open-failed'; message: string };

/** What the user is told when the library cannot be opened (review M1-04). */
export function explain(err: unknown): Fatal {
  if (err instanceof NewerSchemaError) {
    return { reason: 'newer-schema', message: `This library was last used by a newer version of ResearchBase (data format ${err.found}; this version reads up to ${err.known}). Nothing was changed. Install the newer version to open it.` };
  }
  if (err instanceof RestoreStuckError) return { reason: 'open-failed', message: err.message };
  // Every database of the data folder migrates at once, or all are put back (ADR 0064 §9.5): said only as it is.
  if (err instanceof MigrationsUndoneError) {
    return {
      reason: 'migration',
      message: err.restored
        ? `Updating the data for this version of ResearchBase failed (in ${err.which}), and every database was put back as it was. Nothing was lost. Install the version you used before to go on working; it opens your library as it is. ${EARLIER} A copy of each database made before is kept in the backups folder beside it, such as ${err.backup}.`
        // Not put back: the version before would refuse such a database as a newer one, so the person is not sent there.
        // This version puts them back first at its next start (review R7-3b-01); what to do by hand is named file by file.
        : `Updating the data for this version of ResearchBase failed (in ${err.which}), and ${err.left.length === 1 ? 'one database' : `${err.left.length} databases`} could not be put back yet. Do not delete anything, and do not install another version yet. Close ResearchBase and start it again: it puts ${err.left.length === 1 ? 'it' : 'them'} back before anything else. If it says this again, put each copy in place of its database by hand, with ResearchBase closed: ${err.left.map((l) => `${l.copy} in place of ${l.file}`).join('; ')}. Beside each database, delete the files with the same name ending in -wal and -shm, if there are any: they belong to the changed database. Then install the version you used before. A later version leaves a database put back this way as it is, with what you did in it since. ${EARLIER}`,
    };
  }
  // The record of an unfinished restore cannot be read (review R7-4-08): nothing was changed, and nothing is guessed.
  if (err instanceof UndoRecordUnreadableError) {
    return { reason: 'migration', message: `An earlier update of ResearchBase's data did not finish putting every database back, and its record, ${err.file}, cannot be read. Nothing was changed. Do not delete anything else. If the version you used before opens your library, delete only that record, and start this version again. Otherwise the copies made before the update are in the backups folders of the data folder, named after each database and its data format.` };
  }
  if (err instanceof MigrationError) {
    return { reason: 'migration', message: `Updating the library for this version of ResearchBase failed, and the library was left as it was.${err.backup ? ` A copy made before the update is at ${err.backup}.` : ''}` };
  }
  return { reason: 'open-failed', message: 'ResearchBase could not open its data folder.' };
}
