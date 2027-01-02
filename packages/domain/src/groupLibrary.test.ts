import { mayEdit, readDirectory } from './groupLibrary';
import { applyWorkPatch, type EditableWork } from './library/workPatch';

const project = (over: object = {}) => ({ id: 'p1', name: 'Shared', ownerId: 'm1', visibility: 'group', role: 'viewer', canRead: true, ownerActive: true, version: 3, ...over });
const member = (over: object = {}) => ({ id: 'm1', name: 'Ada', role: 'owner', status: 'active', ...over });

describe('the list of projects and people a server gives', () => {
  it('keeps what is shown and nothing else', () => {
    expect(readDirectory({ projects: [project()] }, { members: [member({ email: 'ada@example.org' })] })).toEqual({
      // A server older than rc.7 says nothing of internal reading: the window says it is not offered (D-235, ADR 0063 §3).
      projects: [{ id: 'p1', name: 'Shared', visibility: 'group', ownerId: 'm1', role: 'viewer', readingNotOffered: true }], people: [{ id: 'm1', name: 'Ada', role: 'owner' }],
    });
  });

  it('Internal Research Group Reading as a newer server says it: on, off, or not offered (D-235)', () => {
    const one = (over: object) => readDirectory({ projects: [project(over)] }, { members: [member()] })!.projects[0]!;
    expect(one({ internalReading: true })).toMatchObject({ internalReading: true });
    expect(one({ internalReading: true })).not.toHaveProperty('readingNotOffered');
    expect(one({ internalReading: false })).not.toHaveProperty('internalReading');
    expect(one({ internalReading: false })).not.toHaveProperty('readingNotOffered');
    // Anything but a boolean is a server that does not offer it, never an option turned on.
    for (const odd of ['yes', 1, null]) {
      expect(one({ internalReading: odd })).toMatchObject({ readingNotOffered: true });
      expect(one({ internalReading: odd })).not.toHaveProperty('internalReading');
    }
  });

  it('leaves out projects that may not be read, and people not active', () => {
    const d = readDirectory({ projects: [project({ canRead: false }), project({ id: 'p2' })] }, { members: [member({ status: 'pending' }), member({ id: 'm2', name: null })] })!;
    expect(d.projects.map((p) => p.id)).toEqual(['p2']);
    expect(d.people).toEqual([{ id: 'm2', name: 'Unnamed member', role: 'owner' }]);
  });

  it.each([
    ['no list', {}, { members: [] }], ['not an object', null, { members: [] }], ['no members', { projects: [] }, []],
    ['an unknown role', { projects: [project({ role: 'god' })] }, { members: [] }], ['an unknown visibility', { projects: [project({ visibility: 'world' })] }, { members: [] }],
    ['a path as identifier', { projects: [project({ id: '../x' })] }, { members: [] }], ['no word on reading', { projects: [project({ canRead: undefined })] }, { members: [] }],
    ['a member without a role', { projects: [] }, { members: [member({ role: undefined })] }], ['a name that is no text', { projects: [project({ name: 4 })] }, { members: [] }],
  ])('refuses the whole answer for %s', (_n, p, m) => {
    expect(readDirectory(p, m)).toBeNull();
  });

  it('lets everyone but a viewer edit', () => {
    expect((['owner', 'admin', 'researcher', 'contributor', 'viewer'] as const).map(mayEdit)).toEqual([true, true, true, true, false]);
  });
});

describe('edited paper details', () => {
  const w: EditableWork = { title: 'Old', authors: [], citationKey: 'old', venue: '', year: null, status: 'unknown', entryType: 'article', keyAliases: ['older'], keySource: 'researchbase' };
  const ok = (patch: Parameters<typeof applyWorkPatch>[1]) => {
    const r = applyWorkPatch(w, patch);
    if (!r.ok) throw new Error(r.problem);
    return r.work;
  };

  it('tidies them and leaves the paper given unchanged', () => {
    const before = JSON.stringify(w);
    expect(ok({ title: ' New ', venue: ' V ', authors: [{ given: ' A ', family: ' B ' }, { given: 'x', family: ' ' }] })).toMatchObject({ title: 'New', venue: 'V', authors: [{ given: 'A', family: 'B' }] });
    expect(ok({ title: '   ' }).title).toBe('Old');
    expect(ok({ doi: 'https://doi.org/10.1234/x' }).doi).toBe('10.1234/x');
    expect(ok({ doi: ' ' }).doi).toBeUndefined();
    expect(ok({ arxiv: 'arXiv:2507.01234v3' }).arxiv).toBe('2507.01234');
    expect(JSON.stringify(w)).toBe(before);
  });

  it('keeps the earlier citation key as an alias, once', () => {
    expect(ok({ citationKey: 'new' })).toMatchObject({ citationKey: 'new', keyAliases: ['older', 'old'], keySource: 'user' });
    expect(ok({ citationKey: 'older' }).keyAliases).toEqual(['old']);
    expect(ok({ citationKey: 'old' })).toMatchObject({ keyAliases: ['older'], keySource: 'researchbase' });
  });

  it.each([[{ doi: '11.1/x' }], [{ arxiv: 'abc' }], [{ citationKey: 'a b' }], [{ citationKey: '' }], [{ year: 999 }], [{ year: 2201 }], [{ year: 2020.5 }]])('refuses %j', (patch) => {
    expect(applyWorkPatch(w, patch).ok).toBe(false);
  });
});
