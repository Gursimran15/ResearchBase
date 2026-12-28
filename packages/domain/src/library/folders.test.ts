import type { Collection, Membership } from '../types';
import { folderAndBelow, folderMoveProblem, folderName, planFolderDelete } from './folders';

const col = (id: string, parentId: string | null, projectId = 'p1'): Collection => ({ id, projectId, parentId, name: id, restrictedTo: null });
// p1: a > b > c, d; p2: e
const cols = [col('a', null), col('b', 'a'), col('c', 'b'), col('d', null), col('e', null, 'p2')];
const mem = (recordId: string, workId: string, collectionId: string | null, projectId = 'p1') => ({ recordId, m: { workId, projectId, collectionId, addedBy: 'me', addedAt: '2026-01-01T00:00:00Z' } satisfies Membership });

describe('project folders (REQ-WS-01, TC-LIB-02)', () => {
  it('knows a folder and those below it', () => {
    expect([...folderAndBelow(cols, 'a')].sort()).toEqual(['a', 'b', 'c']);
    expect([...folderAndBelow(cols, 'c')]).toEqual(['c']);
  });

  it('moves a folder within its project, never into itself, below itself or into another project', () => {
    expect(folderMoveProblem(cols, 'c', 'd')).toBeNull();
    expect(folderMoveProblem(cols, 'c', null)).toBeNull();
    expect(folderMoveProblem(cols, 'a', 'a')).toMatch(/into itself/);
    expect(folderMoveProblem(cols, 'a', 'c')).toMatch(/into itself or into a folder inside it/);
    expect(folderMoveProblem(cols, 'd', 'e')).toMatch(/within its project/);
    expect(folderMoveProblem(cols, 'x', null)).toBe('This folder is not there any more. Open the list again.');
    expect(folderMoveProblem(cols, 'd', 'x')).toBe('The folder to move it into is not there any more. Choose another.');
  });

  it('names a folder', () => {
    expect(folderName('  Methods  ')).toBe('Methods');
    expect(folderName('   ')).toBeNull();
    expect(folderName('x'.repeat(250))).toHaveLength(200);
  });

  it('deleting a folder deletes those below it and keeps every paper in the folder above', () => {
    const ms = [mem('m1', 'w1', 'b'), mem('m2', 'w2', 'c'), mem('m3', 'w3', 'a'), mem('m4', 'w4', 'd'), mem('m5', 'w1', 'e', 'p2')];
    const plan = planFolderDelete(cols, ms, 'b');
    expect(plan.removeFolders.sort()).toEqual(['b', 'c']);
    expect(plan.move.map((x) => [x.recordId, x.m.collectionId])).toEqual([['m1', 'a'], ['m2', 'a']]);
    expect(plan.drop).toEqual([]);
    // A top folder: its papers go to the project itself.
    expect(planFolderDelete(cols, ms, 'a').move.map((x) => [x.recordId, x.m.collectionId])).toEqual([['m1', null], ['m2', null], ['m3', null]]);
    // Another project's memberships are never touched.
    expect(planFolderDelete(cols, ms, 'd').move.map((x) => x.recordId)).toEqual(['m4']);
  });

  it('does not file a paper twice in the folder above', () => {
    // w1 is in a and in b; w2 is in b and c.
    const ms = [mem('m1', 'w1', 'a'), mem('m2', 'w1', 'b'), mem('m3', 'w2', 'b'), mem('m4', 'w2', 'c')];
    const plan = planFolderDelete(cols, ms, 'b');
    expect(plan.move.map((x) => x.recordId)).toEqual(['m3']);
    expect(plan.drop.sort()).toEqual(['m2', 'm4']);
    expect(planFolderDelete(cols, ms, 'zz')).toEqual({ removeFolders: [], move: [], drop: [] });
  });
});
