import type { WorkView } from '../client';
import type { Work } from '../types';
import { checkSavedSearch, isEmptyFilter, matchesFilter, NO_FILTER, SAVED_SEARCH_LIMITS, type PaperFilter } from './savedSearch';

const work = (over: Partial<Work> = {}): Work =>
  ({
    id: 'w1', title: 'Spectral partitioning of graphs', authors: [{ given: 'Ada', family: 'Lovelace' }, { given: '', family: 'Example Consortium', corporate: true }],
    citationKey: 'lovelace2020spectral', keyAliases: ['ada20'], venue: 'Journal of Synthetic Results', abstract: 'Eigenvectors split a graph.', year: 2020, tags: ['t-ml'], importedFrom: 'bibtex',
    ...over,
  }) as unknown as Work;
const view = (over: Partial<Work> = {}, more: Partial<WorkView> = {}): WorkView =>
  ({ work: work(over), projectIds: ['p1'], collectionIds: [], versions: [{ fileAvailable: true }], reader: { status: 'reading' }, locked: false, ...more }) as unknown as WorkView;
const f = (over: Partial<PaperFilter>): PaperFilter => ({ ...NO_FILTER, ...over });
const ctx = { tagName: (id: string) => (id === 't-ml' ? 'machine learning' : '') };

describe('saved searches (REQ-WS-05)', () => {
  it('matches each filter on the details, as the Library does', () => {
    const w = view();
    const yes: Partial<PaperFilter>[] = [
      { text: 'spectral lovelace' }, { text: 'machine' }, { text: 'ada20' }, { text: '2020' }, { yearFrom: 2020 }, { yearTo: 2020 }, { yearFrom: 2019, yearTo: 2021 },
      { venue: 'Journal of Synthetic Results' }, { author: 'consortium' }, { tagId: 't-ml' }, { status: 'reading' }, { file: 'available' }, { importedFrom: 'bibtex' }, { projectId: 'p1' },
    ];
    for (const o of yes) expect([o, matchesFilter(w, f(o), ctx)]).toEqual([o, true]);
    const no: Partial<PaperFilter>[] = [
      { text: 'spectral hypergraph' }, { yearFrom: 2021 }, { yearTo: 2019 }, { venue: 'Journal' }, { author: 'turing' }, { tagId: 't-other' }, { status: 'read' }, { file: 'none' }, { importedFrom: 'pdf' }, { projectId: 'p2' },
    ];
    for (const o of no) expect([o, matchesFilter(w, f(o), ctx)]).toEqual([o, false]);
    // Every filter at once must hold together.
    expect(matchesFilter(w, f({ text: 'graphs', yearFrom: 2020, status: 'reading', projectId: 'p1' }), ctx)).toBe(true);
    expect(matchesFilter(w, f({ text: 'graphs', yearFrom: 2020, status: 'read', projectId: 'p1' }), ctx)).toBe(false);
  });

  it('matches a venue regardless of outer spaces on either side, since a saved search keeps it trimmed (review M14-09)', () => {
    const spaced = view({ venue: '  Journal of Synthetic Results ' });
    const saved = checkSavedSearch({ name: 'Venue', filter: f({ venue: ' Journal of Synthetic Results  ' }) });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.filter.venue).toBe('Journal of Synthetic Results');
    expect(matchesFilter(spaced, saved.filter, ctx)).toBe(true);
    expect(matchesFilter(view(), f({ venue: ' Journal of Synthetic Results ' }), ctx)).toBe(true);
    expect(matchesFilter(spaced, f({ venue: 'Journal of Synthetic' }), ctx)).toBe(false);
    // Spaces alone are no filter.
    expect(matchesFilter(view({ venue: 'Other' }), f({ venue: '   ' }), ctx)).toBe(true);
  });

  it('treats a paper without a year, reading state or file as not matching a year, as unread, and as without a file', () => {
    const w = view({ year: null }, { reader: null, versions: [] });
    expect(matchesFilter(w, f({ yearFrom: 1900 }), ctx)).toBe(false);
    expect(matchesFilter(w, f({ yearTo: 3000 }), ctx)).toBe(false);
    expect(matchesFilter(w, f({ status: 'unread' }), ctx)).toBe(true);
    expect(matchesFilter(w, f({ file: 'none' }), ctx)).toBe(true);
  });

  it('adds papers the full-text search found for its words, and only for its words', () => {
    const w = view();
    expect(matchesFilter(w, f({ text: 'eigengap' }), ctx)).toBe(false);
    expect(matchesFilter(w, f({ text: 'eigengap' }), { ...ctx, textHits: new Set(['w1']) })).toBe(true);
    // A full-text hit does not override another filter.
    expect(matchesFilter(w, f({ text: 'eigengap', yearFrom: 2021 }), { ...ctx, textHits: new Set(['w1']) })).toBe(false);
  });

  it('checks and normalizes what the interface sends', () => {
    expect(checkSavedSearch({ name: '  Unread ML  ', filter: f({ tagId: 't-ml', status: 'unread', text: ' graphs ' }) })).toEqual({ ok: true, name: 'Unread ML', filter: f({ tagId: 't-ml', status: 'unread', text: 'graphs' }) });
    const refused: unknown[] = [
      null, [], 'x', { name: 'x' }, { filter: f({ text: 'a' }) }, { name: '', filter: f({ text: 'a' }) }, { name: 'x'.repeat(SAVED_SEARCH_LIMITS.name + 1), filter: f({ text: 'a' }) },
      { name: 'x', filter: f({ text: 'a' }), extra: 1 }, { name: 'x', filter: { ...f({ text: 'a' }), extra: 1 } }, { name: 'x', filter: { text: 'a' } },
      { name: 'x', filter: f({ text: 'a'.repeat(SAVED_SEARCH_LIMITS.text + 1) }) }, { name: 'x', filter: f({ venue: 'v'.repeat(SAVED_SEARCH_LIMITS.field + 1) }) },
      { name: 'x', filter: f({ yearFrom: 2021, yearTo: 2020 }) }, { name: 'x', filter: f({ yearFrom: 1.5 }) }, { name: 'x', filter: f({ yearFrom: -1 }) }, { name: 'x', filter: { ...f({}), yearTo: '2020' } },
      { name: 'x', filter: { ...f({}), status: 'finished' } }, { name: 'x', filter: { ...f({}), file: 'some' } }, { name: 'x', filter: { ...f({}), importedFrom: 'web' } },
      { name: 'x', filter: { ...f({}), author: 42 } },
      // No filter at all: the whole library, not a search.
      { name: 'Everything', filter: f({}) }, { name: 'Spaces', filter: f({ text: '   ' }) },
    ];
    for (const r of refused) expect([JSON.stringify(r).slice(0, 80), checkSavedSearch(r).ok]).toEqual([JSON.stringify(r).slice(0, 80), false]);
    expect(checkSavedSearch({ name: 'x', filter: f({ yearFrom: 2021, yearTo: 2020 }) })).toEqual({ ok: false, reason: 'The first year is after the last. Put the earlier year first.' });
    expect(isEmptyFilter(NO_FILTER)).toBe(true);
    expect(isEmptyFilter(f({ file: 'none' }))).toBe(false);
  });
});
