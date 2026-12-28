import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, DiscoveryPreview, DiscoveryView, FoundView, NamedView } from '@researchbase/domain/client';
import { SimulatedCore } from '../../demo/simulatedCore';
import { navProbe, renderWithCore } from '../graph/testUtils';
import { remoteFake } from '../groups/testCore';
import { setUnshown } from '../reader/aiPrefs';
import { DiscoverScreen } from '../screens/Discover';
import { DiscoverySettings } from './DiscoverySettings';
import { searchesOf } from './searches';

// Discover in the application (REQ-GRF-03 to 06, 13 to 15). The core is a fake: what it does is tested in discovery.test.ts of the core.
const base = new SimulatedCore({ persist: false }).getSnapshot();
const on = { openalex: true, crossref: true, arxiv: true } as AppSettings['discoveryProviders'];
const settings: AppSettings = { ...base.settings, aiEnabled: true, aiMode: 'cloud-allowed', discoveryProviders: on, webSearch: { kind: 'none', address: '' }, lookupAgent: null, aiProvider: { kind: 'local', label: '', endpoint: 'http://127.0.0.1:11434/v1', model: 'agent-1' } };
const found = (n: number, o: Partial<FoundView> = {}): FoundView => ({
  id: `openalex:W${n}`, title: `Found paper ${n}`, authors: [{ given: 'Ada', family: 'Example' }], year: 2000 + n, venue: 'Journal of Tests', doi: `10.5555/w${n}`, arxiv: null, citations: n, open: 'unknown', copy: null, topics: [], retracted: false,
  from: ['OpenAlex'], differs: [], score: 0.5, reasons: ['cited by “Lattice”'], to: [{ workId: 'w-lattice', how: 'cited' }], library: [], canOpen: true, fit: { score: 0, reasons: ['nothing in common with what you have read or work on'], place: n }, apart: false, draw: n / 100, ...o,
});
const view = (o: Partial<DiscoveryView> = {}): DiscoveryView => ({ searchId: 's1', kind: 'around', streams: [], unknown: [], found: [], cut: 10, asked: { far: 5, below: 5 }, survey: null, full: false, named: [], ...o });
const shown: DiscoveryPreview = { ok: true, id: 's1', to: [{ name: 'OpenAlex', host: 'api.openalex.org' }, { name: 'Crossref', host: 'api.crossref.org' }], words: null, identifiers: [{ title: 'Lattice', value: 'doi:10.5555/lattice' }], withheld: [{ title: 'A secret draft', why: 'it is not public' }] };

let calls: Record<string, ReturnType<typeof vi.fn>>;
function show(o: { view?: DiscoveryView; works?: typeof base.works; settings?: Partial<AppSettings>; params?: Record<string, string>; calls?: Record<string, unknown> } = {}) {
  calls = {
    previewDiscovery: vi.fn(async () => shown), startDiscovery: vi.fn(async () => o.view ?? view()), moreDiscovery: vi.fn(async () => o.view ?? view()), expandDiscovery: vi.fn(async () => o.view ?? view()), seeDiscovery: vi.fn(async () => o.view ?? view()),
    confirmNamed: vi.fn(async () => o.view ?? view()), stopDiscovery: vi.fn(), closeDiscovery: vi.fn(), searchWeb: vi.fn(), stopWebSearch: vi.fn(), paperLinks: vi.fn(async () => ({ edges: [], listed: [] })),
    planDiscovered: vi.fn(), planReferences: vi.fn(), ...(o.calls as object),
  };
  return renderWithCore(<DiscoverScreen params={o.params ?? { seed: 'w-lattice' }} />, remoteFake({ settings: { ...settings, ...o.settings }, ...(o.works ? { works: o.works } : {}) }, calls) as never);
}
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const way = (value: string) => fireEvent.change(screen.getByLabelText('How to search'), { target: { value } });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const search = async (v: DiscoveryView, o: Parameters<typeof show>[0] = {}) => { const r = show({ view: v, ...o }); await click(/^Search around/); await click('Send and search'); return r; };
beforeEach(() => localStorage.clear());

describe('around papers', () => {
  it('shows what would go, to whom, and what stays, and sends nothing before the reader says so (REQ-GRF-03)', async () => {
    show();
    expect(calls.previewDiscovery).not.toHaveBeenCalled();
    await click('Search around 1 paper');
    expect(calls.previewDiscovery).toHaveBeenCalledExactlyOnceWith({ kind: 'around', workIds: ['w-lattice'], relations: ['reference', 'citing', 'shared-reference', 'same-author', 'recent'] });
    const dialog = screen.getByRole('dialog', { name: 'Before it is sent' });
    expect(dialog.textContent).toContain('OpenAlex (api.openalex.org) and Crossref (api.crossref.org)');
    expect(within(dialog).getByRole('list', { name: 'What is sent' }).textContent).toBe('doi:10.5555/lattice');
    expect(within(dialog).getByRole('list', { name: 'What is not sent' }).textContent).toContain('“A secret draft”: it is not public');
    await click('Do not send');
    expect(calls.startDiscovery).not.toHaveBeenCalled();
    await click('Search around 1 paper');
    await click('Send and search');
    expect(calls.startDiscovery).toHaveBeenCalledExactlyOnceWith('s1');
    // Agreed to once, it is not asked again; what went stands above the results.
    await click('Search around 1 paper');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.startDiscovery).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('region', { name: 'What was asked' }).textContent).toContain('Sent to OpenAlex and Crossref: doi:10.5555/lattice. Not sent: “A secret draft” (it is not public)');
  });

  it('only what is ticked is asked for, and nothing without a paper or a kind', async () => {
    const { unmount } = show();
    for (const l of ['What cites them', 'By the same authors']) fireEvent.click(screen.getByLabelText(l));
    await click(/^Search around/);
    expect(calls.previewDiscovery!.mock.calls[0]![0]).toMatchObject({ relations: ['reference', 'shared-reference', 'recent'] });
    await click('Do not send');
    for (const l of ['What they cite', 'What cites the same papers', 'Recent work around them']) fireEvent.click(screen.getByLabelText(l));
    expect(screen.getByRole('button', { name: /^Search around/ })).toBeDisabled();
    unmount();
    show({ params: { seed: '' } });
    expect(screen.getByRole('button', { name: 'Search around papers' })).toBeDisabled();
  });

  it('a refusal is said with what is kept back', async () => {
    show({ calls: { previewDiscovery: async () => ({ ok: false, reason: 'None of these papers can be sent. Choose other papers, or check their projects’ rules.', withheld: [{ title: 'A secret draft', why: 'it is not public' }] }) } });
    await click(/^Search around/);
    expect(screen.getByRole('alert').textContent).toBe('None of these papers can be sent. Choose other papers, or check their projects’ rules. “A secret draft”: it is not public.');
  });

  it('goes on by words with the title only where a person said that the paper is public (M52-04)', async () => {
    const at = '2026-12-20T09:00:00.000Z';
    for (const open of [false, true]) {
      const works = base.works.map((w) => (w.work.id === 'w-lattice' ? { ...w, work: { ...w.work, title: 'A secret lattice', status: 'published' as const, statusConfirmed: open ? { status: 'published' as const, at } : undefined } } : w)) as typeof base.works;
      const { unmount } = show({ works, calls: { previewDiscovery: async () => ({ ok: false, reason: 'None of these papers can be sent. Choose other papers, or check their projects’ rules.', withheld: [{ title: 'A secret lattice', why: 'it has no DOI', named: 'w-lattice' }] }) } });
      await click(/^Search around/);
      await click('Search by words');
      expect(screen.getByLabelText<HTMLInputElement>('Words to search for').value).toBe(open ? 'A secret lattice' : '');
      expect(screen.queryByText(/is not filled in, because nobody has confirmed/) !== null).toBe(!open);
      unmount();
    }
  });

  it('a search that failed says so and that the library goes on working', async () => {
    show({ calls: { startDiscovery: async () => { throw new Error('OpenAlex could not be reached. Try again later.'); } } });
    await click(/^Search around/);
    await click('Send and search');
    expect(screen.getByText('This search did not work')).toBeTruthy();
    expect(document.body.textContent).toContain('OpenAlex could not be reached. Try again later. Your library, your notes and the graph keep working.');
  });
});

describe('what came', () => {
  const rows = (name = 'Results in order') => within(screen.getByRole('region', { name })).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label')!.replace('Select ', ''));

  it('each result says why it is there, whose word it is, and what is known of it', async () => {
    await search(view({ found: [
      found(1, { title: 'A <b>bold</b> title', open: 'open', copy: { url: 'https://repo.example.org/1', licence: 'cc-by' }, retracted: true, library: [{ workId: 'w-lattice', reason: 'doi' }], differs: [{ field: 'year', service: 'Crossref', value: '1999' }], from: ['OpenAlex', 'Crossref'], citations: 1 }),
      found(2, { year: null, citations: null, authors: [], open: 'closed', copy: { url: 'http://repo.example.org/2', licence: null }, doi: null, canOpen: false, library: [{ workId: 'w-lattice', reason: 'title' } as never] }),
    ] }));
    const [one, two] = [...document.querySelectorAll('.result-item')].map((e) => e as HTMLElement);
    expect(one!.querySelector('b')).toBeNull();
    for (const t of ['A <b>bold</b> title', 'cited 1 time', 'Cited by “Lattice”.', 'Retracted', 'In your library', 'Open access', 'Year at Crossref: 1999.', 'Closeness 0.50', 'from OpenAlex and Crossref', 'Free copy (cc-by)']) expect(one!.textContent).toContain(t);
    for (const t of ['No authors given', 'year unknown', 'citations unknown', 'May be in your library', 'No free copy known']) expect(two!.textContent).toContain(t);
    expect(within(one!).getByRole('link', { name: /Open the page/ }).getAttribute('href')).toBe('https://doi.org/10.5555/w1');
    // An address that is not secure is not offered, nor a question nobody can answer.
    expect(within(two!).queryAllByRole('link')).toEqual([]);
    expect(within(two!).queryByRole('button', { name: /cites/ })).toBeNull();
  });

  it('marks the cut, and always names papers from below it (READ-TRI-03)', async () => {
    const all = Array.from({ length: 14 }, (_, i) => found(i + 1, { apart: i === 11, draw: i === 12 ? 0 : 0.5 }));
    await search(view({ found: all, cut: 10, asked: { far: 5, below: 1 } }));
    expect(rows()).toHaveLength(10);
    expect(rows('Outside your interests')).toEqual(['Found paper 12']);
    expect(rows('Drawn from further down')).toEqual(['Found paper 13']);
    expect(rows('Further down')).toHaveLength(4);
    fireEvent.change(screen.getByLabelText('Sort results'), { target: { value: 'year' } });
    expect(rows()).toHaveLength(14);
    expect(rows()[0]).toBe('Found paper 14');
    expect(screen.queryByRole('region', { name: 'Outside your interests' })).toBeNull();
  });

  it('names as hidden only what this list hides, whatever its order and filter (review M41-01)', async () => {
    // Nothing tells them apart but their citations, and the services gave the least cited first.
    const all = Array.from({ length: 20 }, (_, i) => found(i + 1, { apart: true, citations: i + 1, fit: { score: 0, reasons: ['nothing in common with what you have read or work on'], place: 19 - i }, ...(i % 2 ? { library: [{ workId: 'w-lattice', reason: 'title-author-year' }] as FoundView['library'] } : {}) }));
    await search(view({ found: all, cut: 4, asked: { far: 3, below: 3 } }));
    const check = (top: string[]) => {
      expect(rows()).toEqual(top);
      const named = [...rows('Outside your interests'), ...rows('Drawn from further down')];
      expect(new Set(named).size).toBe(6);
      expect(named.filter((x) => top.includes(x))).toEqual([]);
      for (const x of named) expect(rows('Further down')).toContain(x);
    };
    const of = (...n: number[]) => n.map((x) => `Found paper ${x}`);
    check(of(1, 2, 3, 4));
    fireEvent.change(screen.getByLabelText('Sort results'), { target: { value: 'fit' } });
    check(of(20, 19, 18, 17));
    fireEvent.click(screen.getByLabelText(/Only papers I do not have/));
    check(of(19, 17, 15, 13));
    fireEvent.change(screen.getByLabelText('Sort results'), { target: { value: 'order' } });
    check(of(1, 3, 5, 7));
  });

  it('can be ordered by how they fit the reader, with the papers this order would hide (READ-TRI-01, READ-TRI-03)', async () => {
    const all = Array.from({ length: 14 }, (_, i) => found(i + 1, { fit: i === 13 ? { score: 0.4, reasons: ['about “caching”, as “Lattice”, which you read'], place: 0 } : { score: 0, reasons: ['nothing in common with what you have read or work on'], place: i + 1 } }));
    await search(view({ kind: 'words', found: all, asked: { far: 3, below: 0 } }));
    expect(screen.queryByRole('region', { name: 'Outside your interests' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Sort results'), { target: { value: 'fit' } });
    expect(rows()[0]).toBe('Found paper 14');
    expect(rows()).toHaveLength(10);
    expect(document.querySelector('.result-item')!.textContent).toContain('For you: about “caching”, as “Lattice”, which you read (fit 0.40).');
    expect(document.body.textContent).not.toContain('For you: nothing in common');
    expect(rows('Outside your interests')).toEqual(['Found paper 13', 'Found paper 12', 'Found paper 11']);
    // What the reader switched off is said to be off, not to be nothing.
    expect(screen.getByRole('region', { name: 'Drawn from further down' }).textContent).toContain('Switched off in Settings › Appearance.');
  });

  it('shows the area: what is cited together, who and where recurs, and asks for recent work of these (READ-TRI-04)', async () => {
    const recentDiscovery = vi.fn(async () => v);
    const v = view({ found: [found(1)], survey: { shared: [{ id: 'openalex:W1', title: 'Found paper 1', by: 2 }], waiting: 3, authors: [{ id: 'A7', name: 'Ada Example', papers: 4 }], venues: [{ id: 'S2', name: 'Symposium on Sieves', papers: 2 }] } });
    const two = { ...shown, identifiers: [{ title: 'Lattice', value: 'doi:1' }, { title: 'Tessera', value: 'doi:2' }] };
    await search(v, { calls: { recentDiscovery, previewDiscovery: vi.fn(async () => two) } });
    fireEvent.click(screen.getByRole('radio', { name: /Area/ }));
    expect(screen.getByRole('region', { name: 'Cited together' }).textContent).toMatch(/Found paper 1by 2 of 2.*3 more papers cited together are not looked up yet/);
    expect(screen.getByRole('region', { name: 'People who recur' }).textContent).toContain('Ada Example on 4 papers');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Found paper 1' }));
    expect(screen.getByRole('button', { name: 'Preview and import' })).toBeEnabled();
    const before = calls.moreDiscovery!.mock.calls.length;
    await click('Recent work: Symposium on Sieves');
    expect(recentDiscovery).toHaveBeenCalledExactlyOnceWith('s1', 'venue', 'S2');
    expect(calls.moreDiscovery!.mock.calls.slice(before)).toEqual([['s1', 'venue:S2']]);
  });

  it('an address that is too long is not offered, and that is said (review M40-05)', () => {
    show();
    way('web');
    type('Words to search for', '\u7f13\u5b58 '.repeat(120));
    expect(screen.queryByRole('link', { name: /Google Scholar/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Google Scholar' })).toBeDisabled();
    expect(screen.getByRole('status').textContent).toContain('too long for the address');
    type('Words to search for', 'caches');
    expect(screen.getByRole('link', { name: /Google Scholar/ })).toBeTruthy();
  });

  it('an area needs two papers, and a search by words has none', async () => {
    const empty = { shared: [], waiting: 0, authors: [], venues: [] };
    const { unmount } = await search(view({ survey: empty }));
    fireEvent.click(screen.getByRole('radio', { name: /Area/ }));
    expect(screen.getByText('Start from two papers or more')).toBeTruthy();
    unmount();
    await search(view({ kind: 'words' }));
    expect(screen.queryByRole('radio', { name: /Area/ })).toBeNull();
  });

  it('can be narrowed to papers that are new, in portions', async () => {
    await search(view({ kind: 'words', found: Array.from({ length: 60 }, (_, i) => found(i + 1, i < 3 ? { library: [{ workId: 'w-lattice', reason: 'doi' }] } : {})) }));
    expect(rows()).toHaveLength(50);
    await click('Show more');
    expect(rows()).toHaveLength(60);
    fireEvent.click(screen.getByLabelText('Only papers I do not have'));
    expect(rows()).toHaveLength(57);
  });

  it('each source says how far it got and why it failed, and can be asked for more', async () => {
    const streams = [
      { key: 'reference', label: 'What they cite', service: 'OpenAlex', total: 1_200, seen: 50, more: true }, { key: 'citing', label: 'What cites them', service: 'OpenAlex', total: null, seen: 0, more: true, problem: 'OpenAlex failed (500). Try again later.' },
      { key: 'recent', label: 'Since 2024', service: 'OpenAlex', total: 2, seen: 2, more: false },
      { key: 'words:crossref', label: 'Words', service: 'Crossref', total: 300, seen: 20, more: true, parts: 3 },
    ];
    await search(view({ streams, found: [found(1)], unknown: [{ title: 'Lost', why: 'No service that is switched on knows it.', how: 'unknown' }, { title: 'Late', why: 'OpenAlex failed (500).', how: 'failed' }, { title: 'Quiet', why: 'it is not public', how: 'kept' }] }));
    expect(screen.getByRole('region', { name: 'What was asked' }).textContent).toMatch(/Not found: “Lost” .*Could not be looked up: “Late” \(OpenAlex failed \(500\)\.\)Not sent: “Quiet” \(it is not public\)/);
    const asked = screen.getByRole('region', { name: 'What was asked' });
    expect(within(asked).getAllByRole('listitem').map((l) => l.textContent)).toEqual([
      'What they cite (OpenAlex): 50 of 1,200 More', 'What cites them (OpenAlex): no answer · OpenAlex failed (500). Try again later. Ask again', 'Since 2024 (OpenAlex): 2 of 2',
      // Review R4-2-05: what was left out is said.
      'Words (Crossref): 20 of 300; 3 left out as figures, tables or supplements More',
    ]);
    expect(asked.textContent).toContain('Not found: “Lost” (No service that is switched on knows it.)');
    calls.moreDiscovery!.mockClear();
    await click('Ask again: What cites them');
    expect(calls.moreDiscovery).toHaveBeenCalledExactlyOnceWith('s1', 'citing');
    await click('What “Found paper 1” cites');
    expect(calls.expandDiscovery).toHaveBeenCalledExactlyOnceWith('s1', 'openalex:W1', 'reference');
  });

  it('is imported only through the preview, and looked at again afterwards (REQ-GRF-04)', async () => {
    const planDiscovered = vi.fn(async () => ({ planId: 'plan', fileName: 'a search', format: 'json', formatLabel: 'What was found', counts: { new: 1, candidate: 0, repeated: 0, keyConflicts: 0 }, errors: [], errorCount: 0, warnings: [], items: [] }));
    await search(view({ found: [found(1), found(2)] }), { calls: { planDiscovered } });
    expect(screen.getByRole('button', { name: 'Preview and import' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Select Found paper 2'));
    await click('Preview and import');
    expect(planDiscovered).toHaveBeenCalledExactlyOnceWith('s1', ['openalex:W2']);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /another file/ })).toBeNull();
    calls.seeDiscovery!.mockClear();
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.seeDiscovery).toHaveBeenCalledExactlyOnceWith('s1');
  });

  it('stays while the reader looks at something else, and can be drawn and stopped', async () => {
    const never = new Promise<DiscoveryView>(() => {});
    const v = view({ found: [found(1)], streams: [{ key: 'citing', label: 'What cites them', service: 'OpenAlex', total: null, seen: 0, more: true }] });
    const { unmount, core } = await search(v, { calls: { moreDiscovery: vi.fn(() => never) } });
    await click('Stop');
    expect(calls.stopDiscovery).toHaveBeenCalledWith('s1');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    unmount();
    renderWithCore(<DiscoverScreen />, core);
    await act(async () => undefined);
    expect(rows()).toEqual(['Found paper 1']);
    // The papers it began with are still chosen too.
    expect(screen.getByRole('button', { name: 'Search around 1 paper' })).toBeTruthy();
    const graph = screen.getByRole('radio', { name: 'Graph' });
    await act(async () => { fireEvent.click(graph); });
    expect(document.querySelectorAll('[data-node-kind="external"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-edge-kind="cites"]')).toHaveLength(1);
  });
});

describe('Google Scholar and the internet (REQ-GRF-13, 14)', () => {
  it('opens the words typed here in the browser, and sends nothing itself', () => {
    show();
    way('web');
    expect(screen.queryByRole('link', { name: 'Google Scholar' })).toBeNull();
    type('Words to search for', 'caches & "learning"');
    expect(screen.getByRole('link', { name: 'Google Scholar' }).getAttribute('href')).toBe('https://scholar.google.com/scholar?q=caches%20%26%20%22learning%22');
    expect(screen.getAllByRole('link').map((a) => a.textContent!.trim())).toEqual(['Google Scholar', 'DuckDuckGo', 'Google', 'Bing']);
    expect(screen.queryByRole('button', { name: 'Search the internet here' })).toBeNull();
    for (const c of ['previewDiscovery', 'searchWeb']) expect(calls[c]).not.toHaveBeenCalled();
  });

  it('what was copied from Scholar is read as the kind it is', async () => {
    const planReferences = vi.fn(async (_: string, _b: ArrayBuffer): Promise<never> => { throw new Error('No entry was found.'); });
    show({ calls: { planReferences } });
    way('web');
    for (const [text, name] of [['@article{a, title={T}}', 'pasted.bib'], ['TY  - JOUR\nTI  - T\nER  - ', 'pasted.ris']]) {
      type('Paste references', text!);
      await click('Read and preview');
      expect(planReferences.mock.lastCall![0]).toBe(name);
      expect(new TextDecoder().decode(planReferences.mock.lastCall![1])).toBe(text);
    }
    expect(screen.getByRole('alert').textContent).toBe('No entry was found.');
    // What was typed stays where it could not be read.
    expect(screen.getByLabelText('Paste references')).toHaveProperty('value', 'TY  - JOUR\nTI  - T\nER  - ');
  });

  it('pages of the reader’s own service are links, not papers; an identifier can be looked up', async () => {
    const searchWeb = vi.fn(async () => ({ service: 'Brave Search', more: false, pages: [
      { title: 'A <i>page</i>', url: 'https://example.org/1', host: 'example.org', words: 'Some <script>words</script>', identifier: { kind: 'doi', value: '10.5555/w2' } }, { title: 'Plain', url: 'http://example.org/2', host: 'example.org', words: '' },
    ] }));
    show({ settings: { webSearch: { kind: 'brave', address: '', keyKept: true } }, calls: { searchWeb } });
    way('web');
    type('Words to search for', 'caches');
    expect(searchWeb).not.toHaveBeenCalled();
    await click('Search the internet here');
    expect(searchWeb).toHaveBeenCalledExactlyOnceWith('caches', 1);
    const list = screen.getByRole('list', { name: 'Pages found' });
    expect(list.querySelector('i, script')).toBeNull();
    expect(within(list).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['https://example.org/1']);
    expect(list.textContent).toContain('not a secure address, so it is not opened from here');
    await click('Look up 10.5555/w2');
    expect(within(screen.getByRole('dialog')).getByDisplayValue('10.5555/w2')).toBeTruthy();
  });
});

describe('with the help of an agent (REQ-GRF-15)', () => {
  const ready = { ok: true, id: 'ask-1', place: 'local', host: '127.0.0.1:11434', model: 'agent-1', mode: 'cloud-allowed', confirm: false, scope: 'selection', scopes: [{ id: 'selection', label: 'nothing of any paper' }], messages: [{ role: 'user', content: 'The question: Which caches learn?' }], tokens: 10, left: [], cut: [] };
  const named = (o: Partial<NamedView>): NamedView => ({ title: 'T', authors: 'Example', year: 2020, identifier: null, why: '', state: 'waiting', foundId: null, note: '', ...o });

  it('is not offered while AI is off or no agent is set up, and then nothing it said is shown', async () => {
    for (const s of [{ aiEnabled: false }, { aiMode: 'disabled' as const }]) {
      const { unmount } = show({ settings: s });
      way('agent');
      expect(screen.queryByLabelText('What are you looking for?')).toBeNull();
      expect(document.body.textContent).toContain('AI is turned off');
      unmount();
    }
    show({ settings: { aiProvider: { kind: 'none', label: '', endpoint: '' } } });
    way('agent');
    expect(screen.queryByLabelText('What are you looking for?')).toBeNull();
    await click('Settings › Discovery services');
    expect(navProbe.active!.target).toMatchObject({ kind: 'area', area: 'settings', params: { section: 'discovery' } });
  });

  it('what it named before AI was turned off is not shown (READ-MODE-05)', () => {
    for (const aiEnabled of [true, false]) {
      const { core, unmount } = show({ settings: { aiEnabled } });
      act(() => searchesOf(core as never).set({ agent: { id: 's7', view: view({ kind: 'agent', named: [named({ title: 'Said before' })] }), sent: null, busy: false, problem: '', selected: [] } }));
      way('agent');
      expect(screen.queryByText('Said before', { exact: false }) !== null).toBe(aiEnabled);
      unmount();
    }
  });

  it('the request is always shown, with where the words go on to, and what it names is looked up one by one', async () => {
    setUnshown('local', true);
    const steps = [[named({ title: 'Real', state: 'found', foundId: 'openalex:W1', why: 'It began this' }), named({ title: 'Invented' })], [named({ title: 'Real', state: 'found', foundId: 'openalex:W1', why: 'It began this' }), named({ title: 'Invented', state: 'not-found', note: 'No service that was asked has a paper with this title.' })]];
    const confirmNamed = vi.fn(async () => view({ kind: 'agent', found: [found(1, { title: 'Real', score: null, reasons: [], to: [] })], named: steps.shift()! }));
    const prepareLookupAi = vi.fn(async () => ready);
    const seeDiscovery = vi.fn(async () => view({ kind: 'agent', named: [named({ title: 'Real' }), named({ title: 'Invented' })] }));
    const sendAi = vi.fn(async () => ({ ok: true, fragmentIds: [], searchId: 's7' }));
    show({ calls: { prepareLookupAi, sendAi, confirmNamed, seeDiscovery, cancelAi: vi.fn() } });
    way('agent');
    type('What are you looking for?', 'Which caches learn?');
    await click('Ask the agent');
    expect(prepareLookupAi).toHaveBeenCalledExactlyOnceWith('Which caches learn?', []);
    expect(sendAi).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Before it is sent' });
    expect(dialog.textContent).toContain('passes your words on to services that ResearchBase does not see, also where the agent itself runs on this computer');
    expect(dialog.textContent).toContain('are then looked up at OpenAlex, Crossref and arXiv');
    expect(dialog.textContent).toContain('What goes with the question: nothing of any paper.');
    await click('Send to agent-1');
    await waitFor(() => expect(confirmNamed).toHaveBeenCalledTimes(2));
    expect(seeDiscovery).toHaveBeenCalledWith('s7');
    const list = await screen.findByRole('region', { name: 'What the agent named' });
    expect(screen.queryByRole('region', { name: 'What was asked' })).toBeNull();
    await waitFor(() => expect(within(list).getAllByRole('listitem').map((l) => l.textContent)).toEqual([expect.stringMatching(/^Found Real.*The agent: It began this$/), expect.stringMatching(/^Not found Invented.*No service that was asked/)]));
    expect(list.textContent).toContain('The agent named 2 papers; 1 was found at a scholarly service');
    expect(within(screen.getByRole('region', { name: 'Results in order' })).getAllByRole('checkbox')).toHaveLength(1);
  });

  it('the papers chosen go along only when the reader ticks it', async () => {
    const prepareLookupAi = vi.fn(async () => ({ ok: false, reason: 'A rule does not let “Lattice” go there. Nothing was sent.' }));
    show({ calls: { prepareLookupAi } });
    way('agent');
    type('What are you looking for?', 'More?');
    fireEvent.click(screen.getByLabelText('Tell it these papers, by title, year and identifier'));
    await click('Ask the agent');
    expect(prepareLookupAi).toHaveBeenCalledExactlyOnceWith('More?', ['w-lattice']);
    expect(screen.getByRole('alert').textContent).toBe('A rule does not let “Lattice” go there. Nothing was sent.');
  });

  it.each([[true, /it found a paper too new to have learnt/], [false, /it answers from memory, and may name papers that do not exist/], [undefined, /was not tested/]] as const)('says what a test of it showed: %s', (searches, says) => {
    show({ settings: { aiProvider: { ...settings.aiProvider, ...(searches === undefined ? {} : { searches }) } } });
    way('agent');
    expect(document.body.textContent).toMatch(says);
  });
});

describe('Settings › Discovery services', () => {
  const open = (s: Partial<AppSettings> = {}, more: Record<string, unknown> = {}) => {
    calls = { updateSettings: vi.fn(async () => undefined), setWebSearch: vi.fn(async () => undefined), setWebSearchKey: vi.fn(async () => undefined), setAiProvider: vi.fn(async () => undefined), setAiKey: vi.fn(async () => undefined), checkAi: vi.fn(async () => ({ ok: true, models: [], answers: true, place: 'cloud', json: true, pictures: null, searches: true })), ...(more as object) };
    const core = remoteFake({ settings: { ...settings, ...s } }, calls);
    renderWithCore(<DiscoverySettings core={core} />, core as never);
  };

  it('each service can be switched off', async () => {
    open();
    await act(async () => { fireEvent.click(screen.getByLabelText('Use Crossref (api.crossref.org)')); });
    expect(calls.updateSettings).toHaveBeenCalledExactlyOnceWith({ discoveryProviders: { ...on, crossref: false } });
  });

  it('a search service is saved before its key, and the typed key is forgotten', async () => {
    open();
    const form = within(screen.getByRole('form', { name: 'Internet search service' }));
    fireEvent.change(form.getByLabelText('Service'), { target: { value: 'brave' } });
    fireEvent.change(form.getByLabelText('Key'), { target: { value: 'synthetic-key' } });
    await click('Save the search service');
    expect(calls.setWebSearch).toHaveBeenCalledExactlyOnceWith('brave', '');
    expect(calls.setWebSearchKey).toHaveBeenCalledExactlyOnceWith('synthetic-key');
    expect(calls.setWebSearch!.mock.invocationCallOrder[0]!).toBeLessThan(calls.setWebSearchKey!.mock.invocationCallOrder[0]!);
    expect(form.getByLabelText('Key')).toHaveProperty('value', '');
  });

  it('a refused address is said, and a kept key can be removed', async () => {
    open({ webSearch: { kind: 'searxng', address: 'https://search.example.org', keyKept: true } }, { setWebSearch: vi.fn(async () => { throw new Error('The address has to begin with https://.'); }) });
    await click('Save the search service');
    expect(screen.getByRole('status').textContent).toBe('The address has to begin with https://.');
    await click('Remove the key');
    expect(calls.setWebSearchKey).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('a key for OpenAlex or Semantic Scholar is kept, forgotten in the field, removable, and the budget is shown (Run 4 W3)', async () => {
    open({ discoveryKeys: { openalex: false, semanticscholar: true } }, { setDiscoveryKey: vi.fn(async () => undefined), discoveryBudget: vi.fn(async () => ({ left: 0.82, of: 1, key: true, said: '$0.82 of $1.00 left today on your key.' })) });
    const oa = within(screen.getByRole('form', { name: 'OpenAlex key' }));
    expect(oa.getByRole('link', { name: /Get a key at openalex\.org/ }).getAttribute('href')).toBe('https://openalex.org/settings/api-key');
    expect(oa.queryByRole('button', { name: 'Remove the key' })).toBeNull();
    expect(oa.getByRole('button', { name: 'Keep the key' })).toHaveProperty('disabled', true);
    fireEvent.change(oa.getByLabelText('OpenAlex key'), { target: { value: 'synthetic-openalex-key' } });
    await act(async () => { fireEvent.click(oa.getByRole('button', { name: 'Keep the key' })); });
    expect(calls.setDiscoveryKey).toHaveBeenCalledExactlyOnceWith('openalex', 'synthetic-openalex-key');
    expect(oa.getByLabelText('OpenAlex key')).toHaveProperty('value', '');
    expect(await screen.findByTestId('openalex-budget')).toHaveTextContent('$0.82 of $1.00 left today on your key.');
    const s2 = within(screen.getByRole('form', { name: 'Semantic Scholar key' }));
    expect(s2.getByLabelText('Semantic Scholar key').getAttribute('placeholder')).toBe('One is kept');
    await act(async () => { fireEvent.click(s2.getByRole('button', { name: 'Remove the key' })); });
    expect(calls.setDiscoveryKey).toHaveBeenLastCalledWith('semanticscholar', null);
  });

  it('an e-mail address for Crossref is saved, and a refusal is said (Run 4 W3)', async () => {
    open({ crossrefMailto: '' }, { setCrossrefMailto: vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('This is not an e-mail address. Check it, or leave the field empty.')) });
    const form = within(screen.getByRole('form', { name: 'E-mail for Crossref' }));
    fireEvent.change(form.getByLabelText('E-mail address for Crossref (optional)'), { target: { value: 'reader@example.org' } });
    await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Save the address' })); });
    expect(calls.setCrossrefMailto).toHaveBeenCalledExactlyOnceWith('reader@example.org');
    expect(form.getByRole('status')).toHaveTextContent('Saved. Crossref is sent it with each search.');
    await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Save the address' })); });
    expect(form.getByRole('status')).toHaveTextContent('This is not an e-mail address.');
  });

  it('an agent of one’s own is saved and tested as such; none is the model in use', async () => {
    open();
    const form = within(screen.getByRole('form', { name: 'Lookup agent' }));
    expect(form.getByLabelText('Which agent')).toHaveProperty('value', 'none');
    expect(form.queryByText('Show each request before it is sent')).toBeNull();
    await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Save and check' })); });
    expect(calls.setAiProvider!.mock.lastCall).toEqual([{ kind: 'none', endpoint: '', model: '', room: expect.any(Number) }, 'lookup']);
    expect(calls.checkAi).toHaveBeenCalledExactlyOnceWith('lookup');
    fireEvent.change(form.getByLabelText('Which agent'), { target: { value: 'cloud' } });
    fireEvent.change(form.getByLabelText('Address'), { target: { value: 'https://agent.example/v1' } });
    fireEvent.change(form.getByLabelText('Model'), { target: { value: 'searcher' } });
    fireEvent.change(form.getByLabelText('Key'), { target: { value: 'synthetic-key' } });
    await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Save and check' })); });
    expect(calls.setAiProvider!.mock.lastCall).toEqual([{ kind: 'cloud', endpoint: 'https://agent.example/v1', model: 'searcher', room: expect.any(Number) }, 'lookup']);
    expect(calls.setAiKey).toHaveBeenCalledExactlyOnceWith('synthetic-key', 'lookup');
    expect(form.getByRole('status').textContent).toContain('it can look things up');
  });
});

describe('a PDF where it is permitted (REQ-LIB-07, TC-GRF-05)', () => {
  const copy = { url: 'https://repo.example.org/1', licence: 'cc-by', pdf: { url: 'https://repo.example.org/files/1.pdf', by: 'OpenAlex', of: [`doi:${base.works.find((w) => w.work.id === 'w-lattice')!.work.doi!.toLowerCase()}`] } };
  const full = 'w-lattice';
  const bare = 'w-bare';
  const works = [...base.works, { ...base.works.find((w) => w.work.id === full)!, versions: [] }].map((w, i) => (i === base.works.length ? { ...w, work: { ...w.work, id: bare } } : w));
  const mine = (workId: string, reason = 'doi') => [{ workId, reason }] as FoundView['library'];
  const row = (n: number) => document.querySelector<HTMLElement>(`[data-result-id="openalex:W${n}"]`)!;

  it('is offered for a paper of the library without one, and only where its licence lets anyone keep it', async () => {
    await search(view({ found: [
      found(1, { open: 'open', copy, library: mine(bare) }), found(2, { open: 'open', copy, library: mine(full) }), found(3, { open: 'open', copy }), found(4, { open: 'open', copy: { url: copy.url, licence: 'other-oa' }, library: mine(bare) }), found(5, { open: 'open', copy, library: mine(bare, 'title-author-year') }),
    ] }), { works });
    expect([1, 2, 3, 4, 5].map((n) => within(row(n)).queryByRole('button', { name: /^Get the PDF/ }) !== null)).toEqual([true, false, false, false, false]);
    expect([1, 2, 3, 4, 5].map((n) => /once the paper is in your library/.test(row(n).textContent!))).toEqual([false, false, true, false, false]);
    expect(within(row(4)).getByRole('link', { name: /Open a free copy/ })).toBeTruthy();
  });

  it('is offered only for the paper the service itself names by an identifier, and says which version it is (review M42-06)', async () => {
    const of = (o: object) => ({ ...copy, pdf: { ...copy.pdf, ...o } });
    await search(view({ found: [
      found(1, { open: 'open', copy: of({ of: ['doi:10.5555/another'] }), library: mine(bare, 'arxiv') }), found(2, { open: 'open', copy: of({ version: 'submitted' }), library: mine(bare) }), found(3, { open: 'open', copy, library: mine(bare) }),
    ] }), { works });
    expect([1, 2, 3].map((n) => within(row(n)).queryByRole('button', { name: /^Get the PDF/ }) !== null)).toEqual([false, true, true]);
    await click('Get the PDF of “Found paper 2”…');
    expect(screen.getByRole('dialog').textContent).toContain('It is the version the authors submitted, before review.');
    await click('Do not fetch');
    await click('Get the PDF of “Found paper 3”…');
    expect(screen.getByRole('dialog').textContent).toContain('Which version of the paper it is, is not known.');
  });

  it('is stopped when its place leaves the screen while it comes, and only then (review M42-07)', async () => {
    let end: (v: unknown) => void;
    const getCopy = vi.fn(() => new Promise((ok) => { end = ok; }));
    const stopCopy = vi.fn();
    const { unmount } = await search(view({ found: [found(1, { open: 'open', copy, library: mine(bare) })] }), { works, calls: { getCopy, stopCopy } });
    await click('Get the PDF of “Found paper 1”…');
    await click('Fetch from repo.example.org');
    await act(async () => end({ workId: bare, duplicate: false }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(stopCopy).not.toHaveBeenCalled();
    await click('Get the PDF of “Found paper 1”…');
    await click('Fetch from repo.example.org');
    unmount();
    expect(stopCopy).toHaveBeenCalledTimes(1);
  });

  it('shows the address, who says so and who sees it before anything is asked; a refusal stays with the way to the browser', async () => {
    let end: { ok: (v: unknown) => void; no: (e: Error) => void };
    const getCopy = vi.fn(() => new Promise((ok, no) => { end = { ok, no }; }));
    const stopCopy = vi.fn();
    await search(view({ found: [found(1, { open: 'open', copy, library: mine(bare) })] }), { works, calls: { getCopy, stopCopy } });
    await click('Get the PDF of “Found paper 1”…');
    const dialog = () => screen.getByRole('dialog', { name: 'Fetch this PDF?' });
    expect(dialog().textContent).toContain(copy.pdf.url);
    expect(dialog().textContent).toContain('OpenAlex says that this copy may be kept by anyone, under the licence cc-by. ResearchBase does not check this.');
    expect(dialog().textContent).toContain('repo.example.org sees your internet address');
    await click('Do not fetch');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getCopy).not.toHaveBeenCalled();
    await click('Get the PDF of “Found paper 1”…');
    await click('Fetch from repo.example.org');
    expect(getCopy).toHaveBeenCalledExactlyOnceWith('s1', 'openalex:W1', bare, copy.pdf.url);
    expect(screen.getByRole('button', { name: 'Fetching…' })).toHaveProperty('disabled', true);
    await click('Stop');
    expect(stopCopy).toHaveBeenCalledTimes(1);
    await act(async () => end.no(new Error('Stopped. Nothing was kept.')));
    expect(within(dialog()).getByRole('alert').textContent).toContain('Stopped. Nothing was kept.');
    expect(within(dialog()).getByRole('link', { name: /Open it in your browser/ }).getAttribute('href')).toBe(copy.pdf.url);
    await click('Try again');
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => end.ok({ workId: bare, duplicate: false }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Closed while it comes, it is stopped.
    await click('Get the PDF of “Found paper 1”…');
    await click('Fetch from repo.example.org');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(stopCopy).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('what each service answered (Run 4 W3)', () => {
  it('a line where a key would help offers one; Semantic Scholar is named; what was sent lists Discover’s requests only, without content', async () => {
    const v = view({ streams: [{ key: 'seed:w', label: '“Lattice” at OpenAlex', service: 'OpenAlex', total: null, seen: 0, more: true, problem: 'OpenAlex: the free budget for this network is used up until 17:23. A free OpenAlex key gives you a budget of your own: add it in Settings › Discovery services.', keyHelps: true }, { key: 's2-citing:w', label: 'What cites “Lattice”', service: 'Semantic Scholar', total: null, seen: 1, more: false }],
      found: [found(1, { from: ['Semantic Scholar'] })] });
    const log = [{ at: '2026-12-21T10:00:00.000Z', route: 'discovery', host: 'api.openalex.org', method: 'GET', outcome: 'sent', status: 429, pauseS: 39527, bytesSent: 0, bytesReceived: 10 }, { at: '2026-12-21T10:00:01.000Z', route: 'zotero', host: '127.0.0.1:23119', method: 'GET', outcome: 'sent', status: 200, bytesSent: 0, bytesReceived: 10 }];
    await search(v, { calls: { networkLog: vi.fn(async () => log), discoveryBudget: vi.fn(async () => ({ left: 0, of: 0.1, key: false, said: '$0.00 of $0.10 left today for this network, without a key.' })) } });
    const asked = within(screen.getByRole('region', { name: 'What was asked' }));
    expect(asked.getByText(/free budget for this network is used up until 17:23/)).toBeInTheDocument();
    expect(await asked.findByTestId('discover-budget')).toHaveTextContent('$0.00 of $0.10 left today for this network, without a key.');
    expect(asked.getByText(/data from Semantic Scholar/)).toBeInTheDocument();
    expect(asked.getAllByRole('button', { name: 'Use a key' })).toHaveLength(1);
    const details = asked.getByText('What was sent').closest('details')!;
    await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')); });
    const rows = within(await asked.findByRole('table', { name: 'Requests of Discover' })).getAllByRole('row');
    expect(rows.map((r) => r.textContent)).toEqual(['WhenToAnswer', expect.stringMatching(/api\.openalex\.org429, asked for a pause of 39527 s$/)]);
    await act(async () => { fireEvent.click(asked.getByRole('button', { name: 'Use a key' })); });
    expect(navProbe.active!.target).toMatchObject({ kind: 'area', area: 'settings', params: { section: 'discovery' } });
  });
});
