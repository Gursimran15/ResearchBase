import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { EXTERNAL } from '../../demo/fixtures/papers';
import { STATUS_LABEL } from '../format';
import { buildGraph, CitationGraph, edgeDescription } from './CitationGraph';
import { GraphList } from './GraphList';
import { GraphPanel } from './GraphPanel';
import { drawable, groupLayout, lineageLayout, nearestInDirection, networkLayout, radialLayout, timelineLayout, type GraphNode } from './layout';
import { navProbe, renderWithCore } from './testUtils';

const node = (id: string, year: number | null, topic = 't'): GraphNode => ({ id, title: id, year, citations: 1, kind: 'scope', status: '–', topic, why: '' });

describe('graph layouts', () => {
  it('network layout is deterministic and stays inside the canvas', () => {
    const nodes = [node('a', 2020), node('b', 2021), node('c', 2022), node('d', 2019)];
    const edges = [{ id: 'e1', from: 'a', to: 'b', kind: 'cites' as const, evidence: 'reference-matched' as const, source: 's' }];
    const one = networkLayout(nodes, edges);
    const two = networkLayout([...nodes].reverse(), edges);
    const pos = (xs: typeof one) => Object.fromEntries(xs.map((n) => [n.id, [Math.round(n.x), Math.round(n.y)]]));
    expect(pos(one)).toEqual(pos(two));
    for (const n of one) {
      expect(n.x).toBeGreaterThanOrEqual(40);
      expect(n.x).toBeLessThanOrEqual(960);
      expect(n.y).toBeGreaterThanOrEqual(30);
      expect(n.y).toBeLessThanOrEqual(610);
    }
    // Linked nodes end up closer than an unlinked pair on average.
    const d = (p: string, q: string) => Math.hypot(one.find((n) => n.id === p)!.x - one.find((n) => n.id === q)!.x, one.find((n) => n.id === p)!.y - one.find((n) => n.id === q)!.y);
    expect(d('a', 'b')).toBeLessThan(Math.max(d('c', 'd'), d('a', 'c'), d('b', 'd')));
  });

  it('handles empty and single-node input', () => {
    expect(networkLayout([], [])).toEqual([]);
    expect(timelineLayout([]).nodes).toEqual([]);
    expect(networkLayout([node('x', 2000)], [])).toHaveLength(1);
  });

  it('timeline places later years to the right and topics in lanes', () => {
    const t = timelineLayout([node('old', 2010, 'a'), node('new', 2020, 'b'), node('mid', 2015, 'a')]);
    const x = (id: string) => t.nodes.find((n) => n.id === id)!.x;
    expect(x('old')).toBeLessThan(x('mid'));
    expect(x('mid')).toBeLessThan(x('new'));
    expect(t.lanes).toEqual(['a', 'b']);
    expect(t.years[0]).toBe(2010);
    expect(t.years.at(-1)).toBe(2020);
  });

  it('groups stand apart, the largest first, each named with its number', () => {
    const { nodes, marks } = groupLayout([node('a', 2020, 'x'), node('b', 2010, 'y'), node('c', 2000, 'y'), node('d', null, 'y'), node('e', 1999, 'z')], (n) => n.topic);
    expect(marks.map((m) => m.text)).toEqual(['y (3)', 'x (1)', 'z (1)']);
    const at = (id: string) => nodes.find((n) => n.id === id)!;
    const near = (id: string) => marks.map((m) => Math.hypot(m.x - at(id).x, m.y - at(id).y)).reduce((best, d, i, all) => (d < all[best]! ? i : best), 0);
    expect(['a', 'b', 'c', 'd', 'e'].map(near)).toEqual([1, 0, 0, 0, 2]);
    // The oldest is in the middle of its place.
    expect(at('c').x).toBe(marks[0]!.x);
    expect(groupLayout([], (n) => n.topic)).toEqual({ nodes: [], marks: [] });
    for (const n of groupLayout(Array.from({ length: 300 }, (_, i) => node(`n${i}`, 2000, `t${i % 40}`)), (x) => x.topic).nodes) {
      expect(n.x > 0 && n.x < 1000 && n.y > 0 && n.y < 640).toBe(true);
    }
  });

  it('around a paper: ring by ring how many links away, those without a way last (REQ-GRF-09)', () => {
    const nodes = ['a', 'b', 'c', 'd', 'lone'].map((id) => node(id, 2000));
    const edges = [{ from: 'b', to: 'a' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }, { from: 'a', to: 'b' }, { from: 'd', to: 'elsewhere' }];
    const r = radialLayout(nodes, edges, 'a');
    const far = (id: string) => { const n = r.nodes.find((x) => x.id === id)!; return Math.hypot((n.x - 500) / 1.45, n.y - 320); };
    expect(r.centre).toBe('a');
    expect(r.marks.map((m) => m.text)).toEqual(['1 link away', '2 links away', '3 links away', 'not linked to it']);
    expect(['a', 'b', 'c', 'd', 'lone'].map((id) => Math.round(far(id) / r.marks[0]!.r!))).toEqual([0, 1, 2, 3, 4]);
    // Without a choice, or with one that is not drawn, the paper with the most links.
    expect(radialLayout(nodes, edges).centre).toBe('b');
    expect(radialLayout(nodes, edges, 'gone').centre).toBe('b');
    expect(radialLayout([], [])).toEqual({ nodes: [], marks: [], centre: null });
    expect([...r.where!]).toEqual([['a', 'in the middle'], ['b', '1 link away'], ['c', '2 links away'], ['d', '3 links away'], ['lone', 'not linked to it']]);
  });

  it('a line of research: what it builds on to the left, what builds on it to the right, step by step (REQ-GRF-09)', () => {
    const nodes = ['old', 'mid', 'me', 'new', 'newer', 'same', 'lone'].map((id) => node(id, 2000));
    const cites = (from: string, to: string) => ({ from, to, kind: 'cites' as const });
    const edges = [cites('me', 'mid'), cites('mid', 'old'), cites('new', 'me'), cites('newer', 'new'), cites('old', 'mid'), cites('me', 'me'), cites('me', 'gone'),
      { from: 'same', to: 'me', kind: 'researcher' as const, label: 'extends (2)' }, { from: 'lone', to: 'me', kind: 'researcher' as const, label: 'contradicts' }, { from: 'lone', to: 'me', kind: 'similar' as const, label: 'extends' }];
    const r = lineageLayout(nodes, edges, 'me');
    const x = (id: string) => r.nodes.find((n) => n.id === id)!.x;
    expect(r.centre).toBe('me');
    expect(r.marks.map((m) => m.text)).toEqual(['2 steps back', '1 step back', '1 step on', '2 steps on', 'not in its line (1)']);
    expect(x('old')).toBeLessThan(x('mid'));
    expect(x('mid')).toBeLessThan(x('me'));
    expect(x('me')).toBeLessThan(Math.min(x('new'), x('same')));
    expect(Math.max(x('new'), x('same'))).toBeLessThan(x('newer'));
    const y = (id: string) => r.nodes.find((n) => n.id === id)!.y;
    expect(y('lone')).toBeGreaterThan(Math.max(...['old', 'mid', 'me', 'new', 'newer', 'same'].map(y)));
    // Without a choice, the one with the most links of this kind.
    expect(lineageLayout(nodes, edges).centre).toBe('me');
    expect(lineageLayout(nodes, edges, 'gone').centre).toBe('me');
    expect(lineageLayout([node('a', 2000)], [])).toMatchObject({ centre: 'a', marks: [], nodes: [{ x: 500 }] });
    expect(lineageLayout([], [])).toEqual({ nodes: [], marks: [], centre: null });
  });

  it('a long line keeps all 300 papers inside the drawing, each in its own place', () => {
    const nodes = Array.from({ length: 300 }, (_, i) => node(`n${String(i).padStart(3, '0')}`, 1900 + (i % 120)));
    const edges = nodes.slice(1, 200).map((n) => ({ from: 'n000', to: n.id, kind: 'cites' as const })).concat(nodes.slice(1, 30).map((_, i) => ({ from: nodes[200 + i]!.id, to: i ? nodes[199 + i]!.id : 'n000', kind: 'cites' as const })));
    const out = lineageLayout(nodes, edges, 'n000').nodes;
    for (const n of out) expect(n.x >= 20 && n.x <= 980 && n.y >= 20 && n.y <= 630, `${n.id} ${n.x} ${n.y}`).toBe(true);
    expect(new Set(out.map((n) => `${Math.round(n.x * 10)} ${Math.round(n.y * 10)}`)).size).toBe(300);
  });

  it('what is not in the line stands below all of it, also where a step is long', () => {
    const nodes = Array.from({ length: 160 }, (_, i) => node(`n${String(i).padStart(3, '0')}`, 1900 + i));
    const out = lineageLayout(nodes, nodes.slice(1, 120).map((n) => ({ from: 'n000', to: n.id, kind: 'cites' as const })), 'n000').nodes;
    expect(Math.min(...out.slice(120).map((n) => n.y))).toBeGreaterThan(Math.max(...out.slice(0, 120).map((n) => n.y)) + 20);
  });

  it('arrow navigation picks the nearest node in that direction, or none', () => {
    const pts = [
      { id: 'c', x: 100, y: 100 },
      { id: 'r', x: 200, y: 105 },
      { id: 'far', x: 400, y: 100 },
      { id: 'd', x: 100, y: 300 },
    ];
    expect(nearestInDirection(pts, 'c', 'right')).toBe('r');
    expect(nearestInDirection(pts, 'c', 'down')).toBe('d');
    expect(nearestInDirection(pts, 'c', 'left')).toBeNull();
    expect(nearestInDirection(pts, 'missing', 'left')).toBe('c');
  });
});

describe('buildGraph', () => {
  const core = new SimulatedCore({ persist: false });
  const snap = core.getSnapshot();

  it('marks scope nodes, pulls in linked library works as squares and keeps edge kinds', async () => {
    const m = buildGraph(snap, ['w-lattice'], (await core.paperLinks(['w-lattice'], 'around')).edges);
    expect(m.nodes.find((n) => n.id === 'w-lattice')?.kind).toBe('scope');
    expect(m.nodes.filter((n) => n.kind === 'library').length).toBeGreaterThan(0);
    expect(m.edges.every((e) => e.from === 'w-lattice' || e.to === 'w-lattice')).toBe(true);
  });

  it('shows a discovered duplicate as the existing library work, not a second node', () => {
    const dup = EXTERNAL.find((e) => e.duplicateOf === 'w-sketch')!;
    const m = buildGraph(snap, ['w-sizeaware'], [], [dup]);
    expect(m.nodes.some((n) => n.id === dup.id)).toBe(false);
    expect(m.nodes.find((n) => n.id === 'w-sketch')).toMatchObject({ kind: 'library' });
    // Also where nothing links it to what is drawn.
    expect(buildGraph(snap, ['w-lattice'], [], [{ ...dup, links: [] }]).nodes.map((n) => n.id)).toEqual(['w-lattice', 'w-sketch']);
    // Its links are those of the library's paper; one to itself is none.
    const linked = { ...dup, links: [{ to: 'w-lattice', how: 'cited' as const }, { to: 'w-sketch', how: 'cites' as const }] };
    expect(buildGraph(snap, ['w-lattice'], [], [linked]).edges).toEqual([expect.objectContaining({ from: 'w-lattice', to: 'w-sketch', kind: 'cites', evidence: 'provider-asserted' })]);
    const fresh = EXTERNAL.find((e) => e.relation === 'reference' && !e.duplicateOf)!;
    const m2 = buildGraph(snap, ['w-lattice'], [], [fresh]);
    expect(m2.nodes.find((n) => n.id === fresh.id)?.kind).toBe('external');
    // A reference is drawn as the seed citing the discovered paper.
    expect(m2.edges.some((e) => e.from === 'w-lattice' && e.to === fresh.id && e.kind === 'cites' && e.evidence === 'provider-asserted')).toBe(true);
  });

  it('describes evidence so a provider claim is never shown as verified', () => {
    expect(edgeDescription({ id: 'x', from: 'a', to: 'b', kind: 'cites', evidence: 'provider-asserted', source: 'p' })).toMatch(/unverified/);
    expect(edgeDescription({ id: 'x', from: 'a', to: 'b', kind: 'cites', evidence: 'reference-matched', source: 'p' })).toBe('Cites (found in its reference list)');
    expect(edgeDescription({ id: 'x', from: 'a', to: 'b', kind: 'cites', evidence: 'reference-matched', source: 'p', by: 'doi', page: 3, unchecked: true })).toMatch(/by DOI, page 3; .*not confirmed/);
    expect(edgeDescription({ id: 'x', from: 'a', to: 'b', kind: 'ai-suggested', evidence: 'pending', source: 'p' })).toMatch(/pending/);
  });
});

describe('CitationGraph component', () => {
  it('selects with click and ctrl+click, opens with Enter and clears with Escape', async () => {
    const core = new SimulatedCore({ persist: false });
    const { edges } = await core.paperLinks(['w-lattice', 'w-hashring'], 'around');
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    const { container, rerender } = renderWithCore(<CitationGraph workIds={['w-lattice', 'w-hashring']} edges={edges} selected={[]} onSelect={onSelect} onOpen={onOpen} layout="network" />, core);
    const lattice = container.querySelector('[data-node-id="w-lattice"]')!;
    expect(lattice.getAttribute('data-node-kind')).toBe('scope');
    fireEvent.click(lattice);
    expect(onSelect).toHaveBeenLastCalledWith(['w-lattice']);
    void rerender;
    const svg = screen.getByRole('application');
    fireEvent.focus(svg);
    fireEvent.keyDown(svg, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(onSelect).toHaveBeenLastCalledWith([]);
  });

  it('ctrl+click adds to an existing selection', () => {
    const core = new SimulatedCore({ persist: false });
    const onSelect = vi.fn();
    const { container } = renderWithCore(<CitationGraph workIds={['w-lattice', 'w-hashring']} edges={[]} selected={['w-lattice']} onSelect={onSelect} onOpen={() => {}} layout="timeline" />, core);
    fireEvent.click(container.querySelector('[data-node-id="w-hashring"]')!, { ctrlKey: true });
    expect(onSelect).toHaveBeenLastCalledWith(['w-lattice', 'w-hashring']);
    expect(container.querySelector('[data-node-id="w-lattice"]')!.classList.contains('is-selected')).toBe(true);
  });

  it('shows an empty state instead of an empty canvas', () => {
    renderWithCore(<CitationGraph workIds={[]} edges={[]} selected={[]} onSelect={() => {}} onOpen={() => {}} layout="network" />);
    expect(screen.getByText('Nothing to draw')).toBeInTheDocument();
  });

  it('draws discovered papers as dashed diamonds with a legend entry', () => {
    const fresh = EXTERNAL.filter((e) => !e.duplicateOf).slice(0, 3);
    const { container } = renderWithCore(<CitationGraph workIds={['w-lattice']} edges={[]} external={fresh} selected={[]} onSelect={() => {}} onOpen={() => {}} layout="network" />);
    expect(container.querySelectorAll('[data-node-kind="external"] polygon').length).toBe(3);
    expect(screen.getByText(/Discovered \(temporary until imported\)/)).toBeInTheDocument();
  });
});

describe('GraphList and GraphPanel', () => {
  it('the list view offers the same selection as the graph', async () => {
    const onSelect = vi.fn();
    const core = new SimulatedCore({ persist: false });
    const { edges } = await core.paperLinks(['w-lattice'], 'around');
    renderWithCore(<GraphList workIds={['w-lattice']} edges={edges} selected={[]} onSelect={onSelect} onOpen={() => {}} />, core);
    const table = screen.getByRole('table', { name: 'Papers in the graph' });
    fireEvent.click(within(table).getByRole('checkbox', { name: /Select Lattice/ }));
    expect(onSelect).toHaveBeenCalledWith(['w-lattice']);
    expect(screen.getByRole('table', { name: 'Links in the graph' })).toBeInTheDocument();
  });

  it('filters narrow the graph, and Discover from selection carries the seeds', () => {
    const core = new SimulatedCore({ persist: false });
    const ids = core.getSnapshot().works.filter((w) => w.projectIds.includes('p-cache')).map((w) => w.work.id);
    const { container } = renderWithCore(<GraphPanel workIds={ids} scopeLabel="Adaptive Edge Caching" />, core);
    const before = container.querySelectorAll('[data-node-kind="scope"]').length;
    expect(before).toBe(ids.length);
    fireEvent.change(screen.getByLabelText('From year'), { target: { value: '2024' } });
    const after = container.querySelectorAll('[data-node-kind="scope"]').length;
    expect(after).toBeLessThan(before);
    expect(screen.getByText(/Nothing is sent/)).toBeInTheDocument();
    act(() => {
      fireEvent.click(container.querySelector('[data-node-kind="scope"]')!);
    });
    fireEvent.click(screen.getByRole('button', { name: /Discover from selection/ }));
    const t = navProbe.active!.target;
    expect(t.kind === 'area' && t.area === 'discover' && t.params?.seed).toBeTruthy();
  });

  it('turning off a link kind removes those edges', async () => {
    const core = new SimulatedCore({ persist: false });
    const ids = core.getSnapshot().works.filter((w) => w.projectIds.includes('p-cache')).map((w) => w.work.id);
    const { container } = renderWithCore(<GraphPanel workIds={ids} scopeLabel="p" />, core);
    const cites = () => container.querySelectorAll('[data-edge-kind="cites"]').length;
    await waitFor(() => expect(cites()).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Citations' }));
    expect(cites()).toBe(0);
  });

  const work = (id: string, o: object = {}, w: object = {}) => ({ ...base.getSnapshot().works[0]!, reader: null, projectIds: [], collectionIds: [], ...w,
    work: { ...base.getSnapshot().works[0]!.work, id, title: `Paper ${id}`, year: 2020, citationCount: null, topics: [], tags: [], venue: '', authors: [], ...o } });
  const base = new SimulatedCore({ persist: false });
  const cite = (from: string, to: string) => ({ id: `cites:${from}:${to}`, from, to, kind: 'cites' as const, source: 'its own reference list', evidence: 'reference-matched' as const, by: 'doi' as const, page: 9 });
  /** A library made for the test, with what the core says is known between its papers. */
  function library(works: ReturnType<typeof work>[], edges: ReturnType<typeof cite>[], listed: string[], more: object = {}) {
    const core = new SimulatedCore({ persist: false });
    const snap = { ...core.getSnapshot(), works, tags: [{ id: 't1', name: 'storage' }], projects: [], ...more } as ReturnType<typeof core.getSnapshot>;
    vi.spyOn(core, 'getSnapshot').mockReturnValue(snap);
    const asked = vi.spyOn(core, 'paperLinks').mockImplementation(async () => ({ edges, listed }));
    return { core, asked, ids: works.map((w) => w.work.id) };
  }
  const shown = () => screen.getByText(/ papers in here\./).textContent;

  it('filters by author, venue, tag and project, and a paper left out does not come back as a neighbour (REQ-GRF-10)', async () => {
    const { core } = library([
      work('a', { authors: [{ given: 'Ada', family: 'Ruiz' }], venue: 'Proc. Caches', tags: ['t1'] }, { projectIds: ['p1', 'p2'] }),
      work('b', { authors: [{ given: 'Ben', family: 'Lee' }], venue: 'Journal of Sieves' }, { projectIds: ['p1'] }), work('out'),
    ], [cite('a', 'b'), cite('a', 'out')], ['a'], { projects: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }] });
    const { container } = renderWithCore(<GraphPanel workIds={['a', 'b']} scopeLabel="here" />, core);
    const nodes = () => [...container.querySelectorAll('[data-node-id]')].map((x) => x.getAttribute('data-node-id')).sort();
    await waitFor(() => expect(nodes()).toEqual(['a', 'b', 'out']));
    const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    set('Author', 'ada ru');
    await waitFor(() => expect(nodes()).toEqual(['a', 'out']));
    set('Author', '');
    set('Venue', 'sieves');
    await waitFor(() => expect(nodes()).toEqual(['b']));
    set('Venue', '');
    set('Topic or tag', 'storage');
    await waitFor(() => expect(nodes()).toEqual(['a', 'out']));
    set('Topic or tag', '');
    set('Also in project', 'p2');
    await waitFor(() => expect(nodes()).toEqual(['a', 'out']));
    set('Also in project', '');
    set('From year', '2021');
    await waitFor(() => expect(nodes()).toEqual([]));
    // An empty year is no year, not the year nought.
    set('From year', '');
    expect(screen.getByLabelText('From year')).toHaveValue(2020);
    await waitFor(() => expect(nodes()).toEqual(['a', 'b', 'out']));
  });

  it('says whose references are unknown, and how a citation was found', async () => {
    const { core } = library([work('a'), work('b'), work('c')], [cite('a', 'b')], ['a']);
    renderWithCore(<GraphPanel workIds={['a', 'b', 'c']} scopeLabel="here" />, core);
    expect(await screen.findByText(/What 2 of these papers cite is not known/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    const rows = within(screen.getByRole('table', { name: 'Papers in the graph' })).getAllByRole('row').slice(1).map((r) => r.textContent);
    expect(rows.map((r) => /unknown/.test(r!))).toEqual([false, true, true]);
    expect(screen.getByRole('table', { name: 'Links in the graph' })).toHaveTextContent('Cites (found in its reference list by DOI, page 9)');
  });

  it('offers the layouts, and puts the selected paper in the middle', async () => {
    const { core } = library([work('a'), work('b'), work('c')], [cite('b', 'a'), cite('b', 'c')], []);
    const { container } = renderWithCore(<GraphPanel workIds={['a', 'b', 'c']} scopeLabel="here" />, core);
    const circle = (id: string) => container.querySelector(`[data-node-id="${id}"] circle`)!;
    await waitFor(() => expect(container.querySelectorAll('[data-edge-kind="cites"]')).toHaveLength(2));
    const layout = (v: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: v } });
    layout('radial');
    expect([circle('b').getAttribute('cx'), circle('b').getAttribute('cy')]).toEqual(['500', '320']);
    fireEvent.click(container.querySelector('[data-node-id="c"]')!);
    expect([circle('c').getAttribute('cx'), circle('c').getAttribute('cy')]).toEqual(['500', '320']);
    expect(container.textContent).toContain('2 links away');
    layout('topics');
    expect(container.textContent).toContain('no topic (3)');
    layout('authors');
    expect(container.textContent).toContain('no author (3)');
    layout('timeline');
    expect(container.querySelector('.timeline-axis')).not.toBeNull();
  });

  it('the knowledge layout puts what the reader connected beside the papers, opens it, and lists it too (REQ-GRF-09)', async () => {
    const base = new SimulatedCore({ persist: false }).getSnapshot();
    const mine = { ...cite('b', 'a'), id: 'mine', kind: 'researcher' as const, label: 'extends' };
    const { core } = library([work('a', { topics: ['Sieves'] }), work('b', { topics: ['sieves'] }), work('c'), work('out')], [cite('b', 'a'), mine as never], []);
    const real = core.getSnapshot.bind(core);
    const more = {
      nuggets: [{ ...base.nuggets[0]!, id: 'n1', workId: 'b', text: 'A claim of b' }], nuggetLinks: [{ ...base.nuggetLinks[0]!, id: 'l1', workId: 'b', nuggetId: 'n1', target: { kind: 'work' as const, id: 'a' }, relation: 'extends' as const }, { ...base.nuggetLinks[0]!, id: 'l2', workId: 'b', nuggetId: 'n1', target: { kind: 'work' as const, id: 'out' }, relation: 'agrees' as const }],
      problems: [{ ...base.problems[0]!, id: 'p1', title: 'An open question', nuggetId: 'n1', workId: 'b', status: 'open' as const }], ideas: [{ ...base.ideas[0]!, id: 'i1', title: 'A new sieve', linkedWorkIds: ['a'], nuggetIds: [], fromProblemId: 'p1' }],
      wikiPages: [{ ...base.wikiPages[0]!, id: 'w1', title: 'On sieves', body: 'See [[paper:a]].' }], mergedPapers: [],
    };
    const snapshot = { ...real(), ...more };
    core.getSnapshot = () => snapshot;
    const { container } = renderWithCore(<GraphPanel workIds={['a', 'b', 'c']} scopeLabel="here" />, core);
    await waitFor(() => expect(container.querySelectorAll('[data-edge-kind]')).toHaveLength(2));
    const layout = (v: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: v } });
    layout('knowledge');
    const kinds = () => [...container.querySelectorAll('[data-node-id]')].map((n) => `${n.getAttribute('data-node-kind')} ${n.getAttribute('data-node-id')}`).sort();
    expect(kinds()).toEqual(['idea i1', 'library out', 'nugget n1', 'page w1', 'problem p1', 'scope a', 'scope b', 'scope c', 'topic topic:sieves']);
    // The reader's link goes out from the nugget and is not drawn between the papers as well.
    expect(container.querySelectorAll('[data-edge-kind="researcher"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-edge-kind="cites"]')).toHaveLength(1);
    expect(container.querySelector('svg.graph-svg')!.getAttribute('aria-label')).toContain('4 papers, 5 topics, notes and ideas, ');
    for (const name of ['Topic (#)', 'Nugget (N)', 'Open problem (O)', 'Idea (I)', 'Wiki page (W)']) expect(container.querySelector('.graph-legend')!.textContent).toContain(name);
    // No two kinds have the same outline.
    const outline = (id: string) => { const n = container.querySelector(`.graph-nodes [data-node-id="${id}"]`)!; const at = n.querySelector('polygon')!.getAttribute('points')!.split(' ').map((p) => Number(p.split(',')[1])); return `${at.length} ${Math.sign(Math.round(at[0]! - at.reduce((a, b) => a + b, 0) / at.length))}`; };
    // The last is the diamond of a paper that was found outside.
    expect(new Set([...['i1', 'n1', 'p1', 'topic:sieves'].map(outline), '4 0']).size).toBe(5);
    for (const [id, to] of [['i1', { kind: 'idea', ideaId: 'i1' }], ['w1', { kind: 'wiki', pageId: 'w1' }], ['p1', { kind: 'area', area: 'ideas' }], ['n1', { kind: 'paper', workId: 'b' }]] as const) {
      fireEvent.doubleClick(container.querySelector(`.graph-nodes [data-node-id="${id}"]`)!);
      expect(navProbe.active!.target).toMatchObject(to);
    }
    fireEvent.click(container.querySelector('.graph-nodes [data-node-id="topic:sieves"]')!);
    expect(screen.getByText('1 selected')).toBeTruthy();
    for (const name of [/^Open$/, /Export selection/, /Discover from selection/]) expect(within(screen.getByRole('toolbar', { name: 'Graph actions' })).getByRole('button', { name })).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    const table = screen.getByRole('table', { name: 'Topics, notes and ideas in the graph' });
    expect(within(table).getAllByRole('row').slice(1).map((x) => x.textContent)).toEqual(['TopicSieves2', 'NuggetA claim of b4Open', 'Open problemAn open question2Open', 'IdeaA new sieve2Open', 'Wiki pageOn sieves1Open']);
    expect(within(screen.getByRole('table', { name: 'Papers in the graph' })).getAllByRole('row')).toHaveLength(5);
    expect(screen.getByRole('table', { name: 'Links in the graph' }).textContent).toContain('A claim of bComes fromPaper b');
    fireEvent.click(within(table).getByRole('button', { name: 'Open On sieves' }));
    expect(navProbe.active!.target).toMatchObject({ kind: 'wiki', pageId: 'w1' });
    // In another layout they are gone, and so is what was chosen among them.
    layout('lineage');
    expect(screen.queryByRole('table', { name: 'Topics, notes and ideas in the graph' })).toBeNull();
    expect(screen.getByText('Click, Ctrl+click or Space to select')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Graph' }));
    // Without a choice the paper with the most links is in the middle; a chosen one takes its place.
    expect(container.querySelector('.graph-marks')!.textContent).toBe('1 step onnot in its line (1)');
    fireEvent.click(container.querySelector('.graph-nodes [data-node-id="b"]')!);
    expect(container.querySelector('.graph-marks')!.textContent).toBe('1 step backnot in its line (1)');
    layout('knowledge');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Researcher links' }));
    expect(container.querySelectorAll('[data-edge-kind="researcher"]')).toHaveLength(0);
    expect(kinds()).not.toContain('library out');
  });

  it('in the knowledge layout a link made from a paper outside stays, and what was deleted is not selected (review M43-05, M43-07)', async () => {
    const base = new SimulatedCore({ persist: false }).getSnapshot();
    const from = (id: string, f: string, t: string) => ({ ...cite(f, t), id, kind: 'researcher' as const, label: 'extends' });
    const { core } = library([work('a'), work('b'), work('out')], [from('l1', 'out', 'a') as never, from('l2', 'b', 'a') as never], []);
    const one = { ...core.getSnapshot(), nuggets: [{ ...base.nuggets[0]!, id: 'n1', workId: 'b', text: 'A claim of b' }], problems: [], ideas: [], wikiPages: [], mergedPapers: [],
      nuggetLinks: [{ ...base.nuggetLinks[0]!, id: 'l1', workId: 'out', nuggetId: null, target: { kind: 'work' as const, id: 'a' }, relation: 'extends' as const }, { ...base.nuggetLinks[0]!, id: 'l2', workId: 'b', nuggetId: 'n1', target: { kind: 'work' as const, id: 'a' }, relation: 'extends' as const }] };
    let snapshot = one;
    core.getSnapshot = () => snapshot;
    let tell = () => undefined as void;
    core.subscribe = ((f: () => void) => { tell = f; return () => undefined; }) as never;
    const { container } = renderWithCore(<GraphPanel workIds={['a', 'b']} scopeLabel="here" />, core);
    await waitFor(() => expect(container.querySelectorAll('[data-edge-kind]')).toHaveLength(2));
    fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: 'knowledge' } });
    expect(container.querySelectorAll('[data-edge-kind="researcher"]')).toHaveLength(2);
    expect(container.querySelector('[data-node-id="out"]')!.getAttribute('data-node-kind')).toBe('library');
    fireEvent.click(container.querySelector('.graph-nodes [data-node-id="n1"]')!);
    expect(screen.getByText('1 selected')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    expect(screen.getByRole('table', { name: 'Links in the graph' }).textContent).toContain('Paper out');
    act(() => { snapshot = { ...one, nuggets: [], nuggetLinks: [one.nuggetLinks[0]!] }; tell(); });
    expect(screen.getByText('Click, Ctrl+click or Space to select')).toBeTruthy();
    // The list says where each stands around the one in the middle.
    fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: 'lineage' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Paper b' }));
    const table = screen.getByRole('table', { name: 'Papers in the graph' });
    expect(within(table).getByRole('columnheader', { name: 'Place' })).toBeTruthy();
    const rows = within(table).getAllByRole('row').slice(1).map((r) => r.textContent!);
    expect(['a', 'b', 'out'].map((id) => /in the middle|\d steps? (?:back|on)/.exec(rows.find((r) => r.includes(`Paper ${id}`))!)?.[0])).toEqual(['1 step back', 'in the middle', undefined]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: 'network' } });
    expect(screen.queryByRole('columnheader', { name: 'Place' })).toBeNull();
  });

  it('the legend stays closed when the drawing is shown again (review M43-07)', () => {
    const { core } = library([work('a')], [], []);
    renderWithCore(<GraphPanel workIds={['a']} scopeLabel="here" />, core);
    const legend = () => document.querySelector<HTMLDetailsElement>('.graph-legend')!;
    const turn = (open: boolean) => { legend().open = open; fireEvent(legend(), new Event('toggle')); };
    expect(legend().open).toBe(true);
    turn(false);
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Graph' }));
    expect(legend().open).toBe(false);
    turn(true);
  });

  it('says so where nothing is connected, and draws what has the most links when it is too much (REQ-GRF-12)', async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `n${String(i).padStart(3, '0')}`);
    const { core } = library(ids.map((id) => work(id)), [], []);
    const real = core.getSnapshot.bind(core);
    let more = {};
    const nothing = { ...real(), nuggets: [], nuggetLinks: [], problems: [], ideas: [], wikiPages: [], mergedPapers: [] };
    let snapshot = nothing;
    core.getSnapshot = () => snapshot;
    const first = renderWithCore(<GraphPanel workIds={ids} scopeLabel="here" />, core);
    fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: 'knowledge' } });
    expect(screen.getByText(/^Nothing is connected to these papers yet\./)).toBeTruthy();
    first.unmount();
    const one = new SimulatedCore({ persist: false }).getSnapshot().nuggets[0]!;
    more = { nuggets: Array.from({ length: 150 }, (_, i) => ({ ...one, id: `g${i}`, workId: 'n199' })) };
    snapshot = { ...nothing, ...more };
    const { container } = renderWithCore(<GraphPanel workIds={ids} scopeLabel="here" />, core);
    fireEvent.change(screen.getByRole('combobox', { name: 'Layout' }), { target: { value: 'knowledge' } });
    expect(screen.getByText(/^The 300 papers, notes and ideas with the most links are drawn/).textContent).toContain('50 others are in the list');
    expect(container.querySelectorAll('.graph-nodes [data-node-id]')).toHaveLength(300);
    expect(container.querySelectorAll('.graph-nodes [data-node-kind="nugget"]')).toHaveLength(150);
    expect(container.querySelector('.graph-nodes [data-node-id="n199"]')).not.toBeNull();
  });

  it('several links between the same two papers stand beside each other, whichever way they point', async () => {
    const mine = { ...cite('b', 'a'), id: 'mine', kind: 'researcher' as const, label: 'extends' };
    const { core } = library([work('a'), work('b'), work('c')], [cite('a', 'b'), mine as never, cite('a', 'c')], []);
    const { container } = renderWithCore(<GraphPanel workIds={['a', 'b', 'c']} scopeLabel="here" />, core);
    await waitFor(() => expect(container.querySelectorAll('[data-edge-kind]')).toHaveLength(3));
    const at = (id: string) => { const c = container.querySelector(`[data-node-id="${id}"] circle`)!; return [Number(c.getAttribute('cx')), Number(c.getAttribute('cy'))] as const; };
    // How far the middle of each line is from the straight way between its papers, and on which side of the first.
    const off = [...container.querySelectorAll('[data-edge-kind] .edge-hit')].map((l, i) => {
      const [[ax, ay], [bx, by]] = [at('a'), at(i === 2 ? 'c' : 'b')];
      const n = (k: string) => Number(l.getAttribute(k));
      const [mx, my] = [(n('x1') + n('x2')) / 2 - ax, (n('y1') + n('y2')) / 2 - ay];
      return Math.round(((bx - ax) * my - (by - ay) * mx) / Math.hypot(bx - ax, by - ay));
    });
    expect(off.map((x) => x + 0)).toEqual([-4, 4, 0]);
  });

  it('moving the view draws no paper again', async () => {
    const { core } = library([work('a'), work('b')], [cite('a', 'b')], []);
    const { container } = renderWithCore(<GraphPanel workIds={['a', 'b']} scopeLabel="here" />, core);
    await waitFor(() => expect(container.querySelectorAll('[data-edge-kind]')).toHaveLength(1));
    const svg = container.querySelector('svg.graph-svg')!;
    const before = svg.getAttribute('viewBox');
    const changed: string[] = [];
    const watch = new MutationObserver((l) => changed.push(...l.map((m) => `${(m.target as Element).className}:${m.attributeName}`)));
    watch.observe(svg, { attributes: true, childList: true, subtree: true });
    fireEvent.wheel(svg, { deltaY: -100 });
    await Promise.resolve();
    watch.disconnect();
    expect(svg.getAttribute('viewBox')).not.toBe(before);
    expect(changed).toHaveLength(1);
  });

  it('computes similarity only when it is asked for (REQ-GRF-07)', async () => {
    const { core, asked } = library([work('a'), work('b')], [], []);
    renderWithCore(<GraphPanel workIds={['a', 'b']} scopeLabel="here" />, core);
    await waitFor(() => expect(asked).toHaveBeenLastCalledWith(['a', 'b'], 'no'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Computed similarity' }));
    await waitFor(() => expect(asked).toHaveBeenLastCalledWith(['a', 'b'], 'among'));
  });

  it('draws the papers with the most links when there are too many, says so, and the list has all (REQ-GRF-12)', async () => {
    const ids = Array.from({ length: 420 }, (_, i) => `n${String(i).padStart(3, '0')}`);
    const { core } = library(ids.map((id) => work(id)), ids.slice(101).map((id) => cite(id, 'n100')), []);
    const { container } = renderWithCore(<GraphPanel workIds={ids} scopeLabel="here" />, core);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('The 300 papers with the most links are drawn; 120 others are in the list.'));
    expect(container.querySelectorAll('[data-node-id]')).toHaveLength(300);
    expect(container.querySelector('[data-node-id="n100"]')).not.toBeNull();
    expect(container.querySelector('[data-node-id="n000"]')).toBeNull();
    expect(shown()).toMatch(/^420 of 420 papers in here\. 319 links\./);
    fireEvent.click(screen.getByRole('radio', { name: 'List' }));
    const rows = () => within(screen.getByRole('table', { name: 'Papers in the graph' })).getAllByRole('row').length - 1;
    expect(rows()).toBe(200);
    fireEvent.click(screen.getByRole('button', { name: /^Show more papers/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Show more papers/ }));
    expect(rows()).toBe(420);
  }, 30_000);
});

describe('drawable', () => {
  const e = (from: string, to: string) => ({ from, to });
  it('keeps all when they fit, and otherwise the papers asked for before their neighbours, by their links', () => {
    expect(drawable(['a', 'b'], [e('a', 'x')], 3)).toEqual({ workIds: ['a', 'b'], edges: [e('a', 'x')], left: 0 });
    expect(drawable(['a', 'b', 'c'], [e('c', 'x'), e('b', 'x'), e('c', 'b'), e('y', 'x')], 2)).toEqual({ workIds: ['b', 'c'], edges: [e('c', 'b')], left: 3 });
    expect(drawable(['a', 'b', 'c'], [e('c', 'x'), e('b', 'x')], 4)).toMatchObject({ workIds: ['a', 'b', 'c'], left: 0 });
    // Among the kept ones, but linked only to what is not drawn: left out, and counted (review M43-07).
    expect(drawable(['a', 'z'], [e('a', 'c1'), e('a', 'c2'), e('z', 'c0')], 2, true)).toEqual({ workIds: ['a'], edges: [], left: 4 });
  });
});

it('the legend names every letter that a circle can hold', () => {
  renderWithCore(<CitationGraph workIds={['w-lattice']} edges={[]} selected={[]} onSelect={() => {}} onOpen={() => {}} layout="network" />);
  const legend = screen.getByText(/^In the circle:/).textContent!;
  for (const { short, label } of Object.values(STATUS_LABEL)) expect(legend).toContain(`${short} ${label.toLowerCase()}`);
});
