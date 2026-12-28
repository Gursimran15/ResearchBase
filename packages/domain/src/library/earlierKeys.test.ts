import { exportBib } from '../biblio/bibtex';
import type { Work } from '../types';
import { earlierKeys, rc1Key, sharedNow } from './earlierKeys';

const paper = (id: string, over: Partial<Work> = {}): Work => ({
  id, workspaceId: 'w', title: 'A cache', authors: [], venue: '', year: null, abstract: '', entryType: 'misc', citationKey: '', keyAliases: [], keySource: 'researchbase',
  status: 'unknown', tags: [], addedAt: '', addedBy: '', hasBody: false, importedFrom: 'pdf', ...over,
} as Work);
const by = (family: string, given = 'A') => [{ given, family }];

describe('keys that 1.0.0-rc.1 only wrote into exports (U-31, U-37)', () => {
  it.each([
    [{}, 'anoncache'],
    [{ authors: by('van den Übel'), year: 2020, title: 'On the Sieve' }, 'ubel2020sieve'],
    [{ authors: [{ given: '', family: 'Example Group', corporate: true }], title: 'Towards a Report' }, 'examplereport'],
    [{ title: '' }, 'anon'],
  ])('proposes what that version proposed: %o', (over, key) => expect(rc1Key(paper('a', over as Partial<Work>))).toBe(key));

  it('gives a key as an earlier one only where a single paper can have had it', () => {
    const { aliases, shared } = earlierKeys([paper('a', { title: 'Paging' }), paper('b'), paper('c', { title: 'The cache again' }), paper('d', { title: 'Queues', citationKey: 'anonSieve' }), paper('e', { title: 'Sieve' })]);
    expect([...aliases]).toEqual([['a', 'anonpaging']]);
    expect(shared).toEqual([{ key: 'anoncache', workIds: ['b', 'c'] }, { key: 'anonSieve', workIds: ['e', 'd'] }]);
  });

  it('counts papers in Trash, which get nothing and are not shown', () => {
    const { aliases, shared } = earlierKeys([paper('a')], [paper('gone')]);
    expect(aliases.size).toBe(0);
    expect(shared).toEqual([{ key: 'anoncache', workIds: ['a'] }]);
  });

  it('shows keys several papers store, once, with what was kept from before, and forgets papers that are gone', () => {
    const works = [paper('a', { citationKey: 'k1' }), paper('b', { citationKey: 'K1' }), paper('c')];
    expect(sharedNow(works, [{ key: 'k1', workIds: ['c', 'x'] }, { key: 'k2', workIds: ['x'] }])).toEqual([{ key: 'k1', workIds: ['a', 'b', 'c'], same: true }]);
  });

  it('a paper gets its own earlier key when a key is made, nobody else does, and BibTeX is told of one that changed', () => {
    const own = paper('a', { keyAliases: ['anoncache'] });
    expect(exportBib([own], 'bibtex', new Set(['anoncache'])).proposedKeys).toEqual({ a: 'anoncache' });
    expect(exportBib([paper('b')], 'bibtex', new Set(['anoncache'])).proposedKeys).toEqual({ b: 'anoncachea' });
    const changed = paper('a', { authors: by('Example'), citationKey: 'examplecache', keyAliases: ['anoncache'] });
    expect(exportBib([changed]).warnings.map((w) => w.message)).toContainEqual(expect.stringContaining('“anoncache” before. BibTeX does not know earlier keys'));
    expect(exportBib([changed], 'biblatex').text).toContain('ids = {anoncache}');
  });
});

describe('a key that another paper had earlier (M51-05)', () => {
  const w = (id: string, citationKey: string, keyAliases: string[] = []) => ({ id, citationKey, keyAliases });
  it('is a question too, whatever its case, and one paper alone is none', () => {
    expect(sharedNow([w('a', 'new2021', ['Smith2020deep']), w('b', 'smith2020deep'), w('c', 'other', ['other'])], [])).toEqual([{ key: 'Smith2020deep', workIds: ['a', 'b'], same: true }]);
  });
});
