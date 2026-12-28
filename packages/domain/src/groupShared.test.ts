import { CHANGEABLE, isSharedIdea, sameIdea, SHARED_IDEA_PAPERS, SHARED_IDEA_SIZE, SHARED_TEXT_MAX, sharedIdea, type SharedIdea } from './groupShared';
import { serverBody, localData } from './sync/client';
import { IDEA_FIELDS } from './ideas/idea';

// D-148, ADR 0061: an idea shared in a project is a page that holds the idea's template. Every value here is invented.
const isId = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v);
const ok: SharedIdea = { status: 'exploring', fields: { problem: 'Examples are scarce.' }, workIds: ['work_0001'] };

describe('an idea shared in a project (D-148)', () => {
  it('is a status, only the template’s fields as text, and distinct papers', () => {
    expect(isSharedIdea(ok, isId)).toBe(true);
    const full = (n: number, each = SHARED_TEXT_MAX) => ({ status: 'done', fields: Object.fromEntries(IDEA_FIELDS.slice(0, n).map((f) => [f.field, 'x'.repeat(each)])), workIds: [] });
    expect(isSharedIdea(full(9), isId)).toBe(true);
    // Every field at its longest would not fit in one record on the server: the idea as a whole has a limit (R5-6j-08).
    expect(JSON.stringify(full(IDEA_FIELDS.length)).length).toBeGreaterThan(SHARED_IDEA_SIZE);
    expect(isSharedIdea(full(IDEA_FIELDS.length), isId)).toBe(false);
    // Counted as sent: a control character takes six characters in JSON.
    expect(isSharedIdea({ ...ok, fields: { problem: '\u0001'.repeat(SHARED_TEXT_MAX), gap: '\u0001'.repeat(SHARED_TEXT_MAX) } }, isId)).toBe(false);
    const bad: unknown[] = [
      null, 'an idea', [], { ...ok, status: 'finished' }, { ...ok, fields: { notInTheTemplate: 'x' } }, { ...ok, fields: { problem: 3 } },
      { ...ok, fields: { problem: 'x'.repeat(SHARED_TEXT_MAX + 1) } }, { ...ok, fields: [] }, { ...ok, workIds: 'work_0001' },
      { ...ok, workIds: ['work_0001', 'work_0001'] }, { ...ok, workIds: ['no'] }, { ...ok, extra: 1 }, { status: 'active', fields: {} },
      { ...ok, workIds: Array.from({ length: SHARED_IDEA_PAPERS + 1 }, (_, i) => `work_${String(i).padStart(4, '0')}`) },
      { ...ok, fields: JSON.parse('{"__proto__": "x"}') as object },
    ];
    for (const v of bad) expect(isSharedIdea(v, isId), JSON.stringify(v)?.slice(0, 60)).toBe(false);
  });

  it('received, may carry parts a later version adds; written, may not (R5-6j-08)', () => {
    const later = { ...ok, priority: 'high' };
    expect(isSharedIdea(later, isId)).toBe(false);
    expect(isSharedIdea(later, isId, true)).toBe(true);
    expect(isSharedIdea({ ...later, status: 'finished' }, isId, true)).toBe(false);
    expect(isSharedIdea({ status: 'active', fields: {} }, isId, true)).toBe(false);
  });

  it('is the same idea whatever the blank fields, repeated papers and order of papers (R5-6j-08)', () => {
    const a: SharedIdea = { status: 'active', fields: { problem: 'P', gap: '' }, workIds: ['work_0001', 'work_0002'] };
    expect(sameIdea(a, { status: 'active', fields: { problem: 'P' }, workIds: ['work_0002', 'work_0001', 'work_0001'] })).toBe(true);
    for (const b of [{ ...a, status: 'done' as const }, { ...a, fields: { problem: 'Q' } }, { ...a, fields: { problem: 'P', gap: 'G' } }, { ...a, workIds: ['work_0001'] }]) {
      expect(sameIdea(a, b), JSON.stringify(b)).toBe(false);
    }
  });

  it('is sent without empty fields and with each paper once', () => {
    expect(sharedIdea({ status: 'active', fields: { problem: ' P ', gap: '  ', venues: '' }, workIds: ['work_0001', 'work_0002', 'work_0001'] }))
      .toEqual({ status: 'active', fields: { problem: ' P ' }, workIds: ['work_0001', 'work_0002'] });
  });

  it('travels with its page and comes back whole; its title and template may be changed, not what it is about', () => {
    const data = { title: 'Fewer examples', text: '', workId: null, handout: false, idea: ok, projectId: 'proj_0001', authorId: 'memb_0001', createdAt: '2026-12-28T00:00:00Z' };
    const { body } = serverBody('page', data);
    expect(body).toEqual({ title: 'Fewer examples', text: '', workId: null, handout: false, idea: ok });
    const back = localData({ kind: 'page', id: 'page_0001', projectId: 'proj_0001', version: 1, deleted: false, body, authorId: 'memb_0001', createdAt: '2026-12-28T00:00:00Z' }, null);
    expect(back.idea).toEqual(ok);
    expect(CHANGEABLE.page).toEqual(['title', 'text', 'idea']);
  });
});
