import type { Idea } from '../types';
import { emptyFields, IDEA_FIELDS, linkedAfter, noveltyAfter } from './idea';

const idea = (o: Partial<Idea> = {}, f: Partial<Idea['fields']> = {}): Idea => ({ id: 'i', title: 'T', status: 'proposed', projectId: null, ownerId: 'me', contributors: [], fromProblemId: null, linkedWorkIds: [], noveltyVerified: false, updatedAt: '', ...o, fields: { ...emptyFields(), ...f } });
const checked = idea({ noveltyVerified: true, noveltyCheckedAt: 'then' }, { gap: 'G' });

describe('the mark that an idea is new (REQ-IDEA-04)', () => {
  it('is set by a person alone, with the time, and is not there at first', () => {
    expect(noveltyAfter(undefined, idea(), undefined, 'now')).toEqual({ noveltyVerified: false });
    expect(noveltyAfter(idea(), idea(), undefined, 'now')).toEqual({ noveltyVerified: false });
    expect(noveltyAfter(idea(), idea(), true, 'now')).toEqual({ noveltyVerified: true, noveltyCheckedAt: 'now' });
    expect(noveltyAfter(checked, checked, false, 'now')).toEqual({ noveltyVerified: false });
  });

  it('ends with every change of what the idea says, also when the whole record is written back', () => {
    for (const f of ['problem', 'literature', 'gap', 'hypothesis', 'novelty'] as const) for (const said of [undefined, true]) expect([f, noveltyAfter(checked, { title: 'T', fields: { ...checked.fields, [f]: 'New' } }, said, 'now')]).toEqual([f, { noveltyVerified: false }]);
    expect(noveltyAfter(checked, { ...checked, title: 'Other' }, true, 'now')).toEqual({ noveltyVerified: false });
  });

  it('stays with changes of other fields, and keeps its time', () => {
    expect(noveltyAfter(checked, { title: 'T', fields: { ...checked.fields, venues: 'A journal', people: 'Ada' } }, true, 'now')).toEqual({ noveltyVerified: true, noveltyCheckedAt: 'then' });
    // An idea from before a field was added has none of it.
    const { literature: _l, people: _p, ...older } = checked.fields;
    expect(noveltyAfter({ ...checked, fields: older as Idea['fields'] }, checked, undefined, 'now').noveltyVerified).toBe(true);
  });
});

it('papers and nuggets are linked and taken away by name, so that what was linked elsewhere meanwhile stays', () => {
  const had = idea({ linkedWorkIds: ['a', 'b'], nuggetIds: ['n'] });
  expect(linkedAfter(had, { papers: { add: ['c', 'a'], remove: ['b'] } })).toEqual({ linkedWorkIds: ['a', 'c'], nuggetIds: ['n'] });
  expect(linkedAfter(had, { nuggets: { remove: ['n'] } })).toEqual({ linkedWorkIds: ['a', 'b'], nuggetIds: [] });
  expect(linkedAfter(idea({ nuggetIds: undefined as never }), { nuggets: { add: ['m'] } }).nuggetIds).toEqual(['m']);
});

it('the template names every field once', () => {
  expect(Object.keys(emptyFields())).toEqual(IDEA_FIELDS.map((f) => f.field));
  expect(new Set(IDEA_FIELDS.map((f) => f.field)).size).toBe(IDEA_FIELDS.length);
});
