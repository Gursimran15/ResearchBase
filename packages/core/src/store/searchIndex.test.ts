import path from 'node:path';
import { openDatabase, type Db } from '../db/sqlite';
import { migrate, WORKSPACE_MIGRATIONS } from '../db/migrations';
import { tempDir } from '../testing';
import { SearchIndex, type IndexedFields } from './searchIndex';

let t: ReturnType<typeof tempDir>;
let db: Db;
let index: SearchIndex;
beforeEach(async () => {
  t = tempDir(); db = openDatabase(path.join(t.dir, 'w.db')); await migrate(db, WORKSPACE_MIGRATIONS);
  index = new SearchIndex(db);
});
afterEach(() => { db.close(); t.cleanup(); });

const fields = (title: string): IndexedFields => ({ title, authors: 'A. Author', abstract: '', venue: 'Venue', keys: 'key2026' });
const match = (q: string) => (db.prepare('select work_id id from work_fts where work_fts match ?').all(q) as { id: string }[]).map((r) => r.id);
const writes = () => (db.prepare('select total_changes() n').get() as { n: number }).n;

describe('SearchIndex (review M3-01)', () => {
  it('addresses each paper by its row: put, full text, details, removal', () => {
    index.put('w1', fields('Spectral methods'));
    index.put('w2', fields('Lattice codes'));
    index.setFulltext('w1', 'body with glimmerstone');
    expect(match('glimmerstone')).toEqual(['w1']);
    // New details keep the full text, and the row.
    const row = index.rowOf('w1');
    index.put('w1', fields('Spectral methods, revised'));
    expect(index.rowOf('w1')).toBe(row);
    expect(match('revised')).toEqual(['w1']);
    expect(match('glimmerstone')).toEqual(['w1']);
    index.remove('w1');
    expect(match('glimmerstone')).toEqual([]);
    expect(index.rowOf('w1')).toBeUndefined();
    expect(match('lattice')).toEqual(['w2']);
    // Removing or setting the text of a paper that is not indexed does nothing.
    index.remove('w1');
    index.setFulltext('w1', 'ignored');
    expect(match('ignored')).toEqual([]);
    // Indexed again after a removal (a merge undone).
    index.put('w1', fields('Spectral methods'));
    expect(match('spectral')).toEqual(['w1']);
  });

  it('writes nothing when the indexed details did not change (tags, reading state)', () => {
    index.put('w1', fields('Spectral methods'));
    index.setFulltext('w1', 'x '.repeat(10_000));
    const before = writes();
    index.put('w1', fields('Spectral methods'));
    expect(writes()).toBe(before);
    index.put('w1', { ...fields('Spectral methods'), keys: 'key2026 alias2026' });
    expect(writes()).toBeGreaterThan(before);
    expect(match('alias2026')).toEqual(['w1']);
  });

  it('keeps one row per paper when put twice with full text', () => {
    index.put('w1', fields('One'), 'first text');
    index.put('w1', fields('One'), 'second text');
    expect((db.prepare('select count(*) n from work_fts').get() as { n: number }).n).toBe(1);
    expect(match('first')).toEqual([]);
    expect(match('second')).toEqual(['w1']);
  });

  it('indexes a paper again when its mapping names a row that is gone (review M4-09)', () => {
    index.put('w1', fields('Spectral methods'), 'body text');
    db.prepare('delete from work_fts where rowid = ?').run(index.rowOf('w1')!);
    expect(match('spectral')).toEqual([]);
    index.put('w1', fields('Spectral methods'));
    expect(match('spectral')).toEqual(['w1']);
    expect((db.prepare('select count(*) n from work_fts_row').get() as { n: number }).n).toBe(1);
    expect(index.rowOf('w1')).toBe((db.prepare("select rowid r from work_fts where work_id = 'w1'").get() as { r: number }).r);
  });
});
