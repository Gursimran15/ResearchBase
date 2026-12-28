import type { Idea, Nugget, NuggetLink, OpenProblem, WikiPage } from '../types';
import { knowledgeOf, type Records } from './knowledge';

const nugget = (id: string, workId: string) => ({ id, workId, kind: 'claim', text: `Nugget ${id}` }) as Nugget;
const link = (workId: string, nuggetId: string | null, to: string, relation = 'extends') => ({ id: `${nuggetId}-${to}`, workId, nuggetId, target: { kind: 'work', id: to }, relation }) as NuggetLink;
const problem = (id: string, o: Partial<OpenProblem>) => ({ id, title: `Problem ${id}`, nuggetId: null, workId: null, status: 'open', ...o }) as OpenProblem;
const idea = (id: string, o: Partial<Idea>) => ({ id, title: `Idea ${id}`, linkedWorkIds: [], fromProblemId: null, ...o }) as Idea;
const page = (id: string, body: string, title = `Page ${id}`) => ({ id, title, body, audience: { kind: 'private' } }) as WikiPage;
const of = (papers: string[], o: Partial<Records>) => {
  const k = knowledgeOf(papers, { topics: () => [], nuggets: [], links: [], problems: [], ideas: [], pages: [], merged: [], other: () => false, ...o });
  return { things: k.things.map((t) => `${t.kind} ${t.id}`), ties: k.ties.map((t) => `${t.from} ${t.label} ${t.to}`), k };
};

describe('what is connected to papers (REQ-GRF-09)', () => {
  it('a topic stands there where two of the papers have it, however it is written', () => {
    const topics: Record<string, string[]> = { a: ['Caching', 'Flash'], b: ['caching ', ''], c: ['Sieves', ''] };
    const r = of(['a', 'b', 'c'], { topics: (id) => topics[id]! });
    expect(r.things).toEqual(['topic topic:caching']);
    expect(r.ties).toEqual(['a is about topic:caching', 'b is about topic:caching']);
    expect(r.k.things[0]).toMatchObject({ title: 'Caching', opens: null });
  });

  it('nuggets, problems and ideas of these papers, each tied to what it comes from', () => {
    const r = of(['a', 'b'], {
      nuggets: [nugget('n1', 'a'), nugget('n9', 'elsewhere')],
      problems: [problem('p1', { nuggetId: 'n1', workId: 'a' }), problem('p2', { nuggetId: 'gone', workId: 'b' }), problem('p3', { workId: 'a', status: 'dropped' }), problem('p4', { nuggetId: 'n9', workId: 'elsewhere' }), problem('p5', {})],
      ideas: [idea('i1', { nuggetIds: ['n1', 'n9'], fromProblemId: 'p1', linkedWorkIds: ['b', 'elsewhere'] }), idea('i2', { linkedWorkIds: ['elsewhere'], nuggetIds: ['n9'], fromProblemId: 'p3' }), idea('i3', {})],
    });
    expect(r.things).toEqual(['nugget n1', 'problem p1', 'problem p2', 'idea i1']);
    expect(r.ties).toEqual(['n1 comes from a', 'p1 raised by n1', 'p2 raised by b', 'i1 builds on n1', 'i1 began with p1', 'i1 is linked to b']);
    expect(r.k.things.map((t) => t.opens)).toEqual([{ kind: 'paper', id: 'a' }, { kind: 'problems', id: 'p1' }, { kind: 'problems', id: 'p2' }, { kind: 'idea', id: 'i1' }]);
  });

  it('a relation to another paper goes out from the nugget, or from the paper where the papers were compared', () => {
    const links = [link('a', 'n1', 'b'), link('a', null, 'b', 'agrees'), link('a', 'n1', 'c'), link('a', 'n1', 'hidden'), link('a', 'gone', 'b'), link('elsewhere', null, 'a'), { ...link('a', 'n1', 'p'), target: { kind: 'project', id: 'p' } } as NuggetLink];
    const r = of(['a', 'b'], { nuggets: [nugget('n1', 'a')], links, other: (id) => id === 'c' || id === 'p' });
    expect(r.ties).toEqual(['n1 comes from a', 'n1 extends b', 'a agrees b', 'n1 extends c']);
    expect(r.k.ties.map((t) => t.kind)).toEqual(['tie', 'researcher', 'researcher', 'researcher']);
  });

  it('wiki pages that name one of them, also under a merged paper, and what such pages link to', () => {
    const pages = [page('w1', 'See [[paper:a#p2]], [[paper:a]], [[Page w2]], [[Page w3]] and [[Page w1]].'), page('w2', 'On ![[paper:old]]'), page('w3', 'Names [[paper:elsewhere]]'), page('w4', '`[[paper:a]]`')];
    const r = of(['a', 'b'], { pages, merged: [{ from: 'old', to: 'b' }] });
    expect(r.things).toEqual(['page w1', 'page w2']);
    expect(r.ties).toEqual(['w1 names a', 'w2 names b', 'w1 links to w2']);
  });
});
