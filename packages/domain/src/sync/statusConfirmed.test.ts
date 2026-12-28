import { isPublic } from '../ai/privacy';
import { applyWorkPatch, type EditableWork } from '../library/workPatch';
import type { PublicationStatus } from '../types';
import { localData, serverBody, takePulled, type LocalRecord } from './client';

const [EARLY, LATE] = ['2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z'];
const said = (status: PublicationStatus, at = EARLY) => ({ status, statusConfirmed: { status, at } });
const base = { title: 'A title' };
const mine = (data: object, from: object): LocalRecord => ({ id: 'w', kind: 'work', data: { id: 'w', ...base, ...data }, deleted: false, serverVersion: 1, base: { ...base, ...from }, baseDeleted: false });
const pulled = (local: LocalRecord, body: object) => {
  const r = takePulled({ kind: 'work', id: 'w', projectId: null, version: 2, deleted: false, body: { ...base, ...body } }, local, true);
  if (!('data' in r) || !('conflicts' in r)) throw new Error(r.kind);
  return { data: r.data as { status: PublicationStatus }, conflicts: r.conflicts };
};

describe('who said that a paper is public travels with the paper (U-24)', () => {
  const w: EditableWork = { title: 'T', authors: [], citationKey: 'k', venue: '', year: null, status: 'published', entryType: 'article', keyAliases: [], keySource: 'researchbase' };
  const edit = (from: EditableWork, patch: Parameters<typeof applyWorkPatch>[1]) => {
    const r = applyWorkPatch(from, patch, EARLY);
    if (!r.ok) throw new Error(r.problem);
    return r.work;
  };

  it('a status saved by a person is theirs, also when it is the one the paper had; other details confirm nothing', () => {
    expect(isPublic(w)).toBe(false);
    expect(isPublic(edit(w, { title: 'Other', venue: 'V', year: 2020, doi: '10.1234/x' }))).toBe(false);
    expect(edit(w, { status: 'published' })).toMatchObject(said('published'));
    expect(edit(edit(w, { status: 'published' }), { status: 'unknown' })).not.toHaveProperty('statusConfirmed');
  });

  it('is sent with the paper, comes back with it, and goes when the server has it no more', () => {
    const { body } = serverBody('work', { ...base, ...said('published') });
    expect(body).toEqual({ ...base, ...said('published') });
    const view = { kind: 'work' as const, id: 'w', projectId: null, version: 2, deleted: false };
    expect(localData({ ...view, body }, null)).toMatchObject(said('published'));
    expect(localData({ ...view, body: { ...base, status: 'published' } }, { ...base, ...said('published') })).not.toHaveProperty('statusConfirmed');
  });

  it('two who confirm the same at different times do not disagree', () => {
    const r = pulled(mine(said('published', LATE), { status: 'published' }), said('published', EARLY));
    expect([r.conflicts, isPublic(r.data)]).toEqual([[], true]);
  });

  it('one confirms while the other says that it is not public: the stricter word is in force whoever was first', () => {
    // The other changed the status; this person only confirmed the old one.
    const a = pulled(mine(said('published', LATE), { status: 'published' }), said('unpublished'));
    expect([a.data.status, isPublic(a.data)]).toEqual(['unpublished', false]);
    // This person changed it; the other only confirmed the old one.
    const b = pulled(mine(said('unpublished', LATE), { status: 'published' }), said('published'));
    expect([b.data.status, isPublic(b.data)]).toEqual(['unpublished', false]);
  });

  it('two who say opposite things: the difference is kept as a question, with both words (M51-04)', () => {
    const r = pulled(mine(said('unpublished', LATE), {}), said('published'));
    expect(r.conflicts).toMatchObject([{ field: 'status', mine: 'unpublished', theirs: 'published' }]);
  });

  it('a status from a program that does not know the confirmation opens nothing', () => {
    const r = pulled(mine(said('under-review'), said('under-review')), { status: 'published', statusConfirmed: said('under-review').statusConfirmed });
    expect([r.data.status, isPublic(r.data)]).toEqual(['published', false]);
  });
});
