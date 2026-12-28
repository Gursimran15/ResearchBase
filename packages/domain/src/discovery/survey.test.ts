import { survey, type SurveyPaper } from './survey';

// A synthetic citation graph with a planted centre (TC-GRF-06): three papers of an area share two references; one person wrote both of
// these and one of the three; the two appeared at one place.
const person = (n: number) => ({ id: `A${n}`, name: `Person ${n}` });
const paper = (id: string, o: Partial<SurveyPaper> = {}): SurveyPaper => ({ id, cites: [], authors: [], venue: null, ...o });
const CENTRE = { id: 'S1', name: 'Symposium on Sieves' };
const seeds = [
  paper('a', { cites: ['core1', 'core2', 'x1', 'x2'], authors: [person(1), person(2)], venue: { id: 'S2', name: 'Elsewhere' } }),
  paper('b', { cites: ['core1', 'core2', 'core1', 'y1'], authors: [person(3)] }),
  paper('c', { cites: ['core1', 'z1', 'a'], authors: [person(4)], venue: { id: 'S3', name: 'Nowhere' } }),
];
const rest = new Map([
  paper('core1', { authors: [person(1), person(9)], venue: CENTRE }), paper('core2', { authors: [person(1), person(1)], venue: CENTRE }),
  paper('x1', { authors: [person(8)], venue: { id: 'S4', name: 'Often' } }), paper('x2', { authors: [person(8)], venue: { id: 'S4', name: 'Often' } }),
].map((p) => [p.id, p]));

describe('getting to know an area from a few papers (READ-TRI-04, TC-GRF-06)', () => {
  it('finds the references they share, and the people and places that recur', () => {
    const s = survey(seeds, (id) => rest.get(id));
    expect(s.shared).toEqual([{ id: 'core1', by: ['a', 'b', 'c'] }, { id: 'core2', by: ['a', 'b'] }]);
    expect(s.authors).toEqual([{ id: 'A1', name: 'Person 1', papers: ['a', 'core1', 'core2'] }]);
    expect(s.venues).toEqual([{ ...CENTRE, papers: ['core1', 'core2'] }]);
  });

  it('a shared reference nothing is known about still counts, and one paper shares nothing', () => {
    expect(survey(seeds, () => undefined)).toMatchObject({ shared: [{ id: 'core1' }, { id: 'core2' }], authors: [], venues: [] });
    expect(survey([seeds[0]!], (id) => rest.get(id))).toEqual({ shared: [], authors: [], venues: [] });
    // One of the papers begun with that two others cite is a shared reference too, and is counted once among the people.
    const d = paper('d', { cites: ['a'] });
    expect(survey([...seeds, d], (id) => rest.get(id)).shared.map((x) => x.id)).toEqual(['core1', 'a', 'core2']);
    expect(survey([...seeds, d], (id) => rest.get(id) ?? (id === 'a' ? paper('a', { authors: [person(2)] }) : undefined)).authors.map((x) => x.id)).toEqual(['A1']);
  });

  it('for one paper alone, people and places are counted among the papers around it', () => {
    const near = [...rest.values()].filter((p) => p.id.startsWith('x'));
    expect(survey([seeds[0]!], (id) => rest.get(id), near)).toEqual({ shared: [], authors: [{ id: 'A8', name: 'Person 8', papers: ['x1', 'x2'] }], venues: [{ id: 'S4', name: 'Often', papers: ['x1', 'x2'] }] });
  });

  it('names at most ten, those on most papers first', () => {
    const many = Array.from({ length: 30 }, (_, i) => person(i));
    const s = survey([paper('a', { authors: many }), paper('b', { authors: many }), paper('c', { authors: [person(29)] })], () => undefined);
    expect(s.authors).toHaveLength(10);
    expect(s.authors[0]).toMatchObject({ id: 'A29', papers: ['a', 'b', 'c'] });
  });
});
