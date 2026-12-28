import { describe, expect, it, vi } from 'vitest';
import type { DiscoveryView, FoundView, NamedView } from '@researchbase/domain/client';
import { ringOf, searchesOf, SearchStore, type Sent } from './searches';

// A search goes page by page and can be stopped between any two (REQ-GRF-11); what belongs to an older one is never shown.
const sent = (id = 's1'): Sent => ({ ok: true, id, to: [{ name: 'OpenAlex', host: 'api.openalex.org' }], words: null, identifiers: [{ title: 'A', value: 'doi:10.5555/a' }], withheld: [] });
const stream = (key: string, more = true) => ({ key, label: key, service: 'OpenAlex', total: null, seen: 0, more });
const view = (o: Partial<DiscoveryView> = {}): DiscoveryView => ({ searchId: 's1', kind: 'around', streams: [stream('citing'), stream('done', false), stream('recent')], unknown: [], found: [], cut: 10, asked: { far: 5, below: 5 }, survey: null, full: false, named: [], ...o });
const named = (state: NamedView['state']): NamedView => ({ title: 'T', authors: '', year: null, identifier: null, why: '', state, foundId: null, note: '' });
const gate = <T>() => { let open!: (v: T) => void; let fail!: (e: Error) => void; const p = new Promise<T>((a, b) => { open = a; fail = b; }); return { p, open, fail }; };
function make(over: Record<string, unknown> = {}) {
  const calls = {
    startDiscovery: vi.fn(async (_: string) => view()), moreDiscovery: vi.fn(async (_: string, _key: string) => view()), expandDiscovery: vi.fn(async () => view({ streams: [stream('reference:x')] })),
    confirmNamed: vi.fn(async () => view()), seeDiscovery: vi.fn(async () => view()), stopDiscovery: vi.fn(), closeDiscovery: vi.fn(), searchWeb: vi.fn(), stopWebSearch: vi.fn(), ...over,
  };
  return { calls, store: new SearchStore(calls as never) };
}

describe('a search of the window', () => {
  it('asks every service at once, so a slow one keeps no other waiting, and shows each answer as it comes (Run 4 W3)', async () => {
    const slow = gate<DiscoveryView>();
    const moreDiscovery = vi.fn((_: string, key: string) => (key === 'citing' ? slow.p : Promise.resolve(view({ streams: [{ ...stream('citing'), seen: 0 }, stream('done', false), { ...stream('recent'), seen: 3 }] }))));
    const { store } = make({ moreDiscovery });
    const running = store.run('around', sent());
    await vi.waitFor(() => expect(moreDiscovery.mock.calls.map((c) => c[1])).toEqual(['citing', 'recent']));
    // The quick one is shown while the slow one is still on its way.
    await vi.waitFor(() => expect(store.get().around.view?.streams.find((x) => x.key === 'recent')?.seen).toBe(3));
    expect(store.get().around.busy).toBe(true);
    slow.open(view({ streams: [{ ...stream('citing'), seen: 2 }, stream('done', false), { ...stream('recent'), seen: 3 }] }));
    await running;
    expect(store.get().around).toMatchObject({ busy: false, problem: '' });
    expect(store.get().around.view!.streams.map((x) => x.seen)).toEqual([2, 0, 3]);
  });

  it('one service failing as a whole is said, and the others still come (Run 4 W3)', async () => {
    const moreDiscovery = vi.fn(async (_: string, key: string) => { if (key === 'citing') throw new Error('The core stopped.'); return view({ streams: [stream('citing'), stream('done', false), { ...stream('recent'), seen: 1 }] }); });
    const { store } = make({ moreDiscovery });
    await store.run('around', sent());
    expect(store.get().around).toMatchObject({ busy: false, problem: 'The core stopped.' });
    expect(store.get().around.view!.streams.find((x) => x.key === 'recent')!.seen).toBe(1);
  });

  it('starts as it was shown and asks for one page of each thing that has more', async () => {
    const { calls, store } = make();
    await store.run('around', sent());
    expect(calls.startDiscovery).toHaveBeenCalledExactlyOnceWith('s1');
    expect(calls.moreDiscovery.mock.calls).toEqual([['s1', 'citing'], ['s1', 'recent']]);
    expect(store.get().around).toMatchObject({ busy: false, problem: '', view: { searchId: 's1' }, sent: { id: 's1' } });
    expect(store.get().words.view).toBeNull();
  });

  it('what failed at the start is asked again only by the reader, and then also for what it makes possible (review M40-02)', async () => {
    const failed = { ...stream('seed:w1'), problem: 'OpenAlex failed (500).' };
    const moreDiscovery = vi.fn(async (_: string, key: string) => view({ streams: key === 'seed:w1' ? [stream('seed:w1', false), stream('citing:w1'), stream('reference:w1'), stream('recent')] : [stream('recent')] }));
    const { store } = make({ startDiscovery: vi.fn(async () => view({ streams: [failed, stream('recent')] })), moreDiscovery });
    await store.run('around', sent());
    expect(moreDiscovery.mock.calls.map((c) => c[1])).toEqual(['recent']);
    store.set({ around: { ...store.get().around, view: view({ streams: [failed, stream('recent')] }) } });
    moreDiscovery.mockClear();
    await store.more('around', 'seed:w1');
    expect(moreDiscovery.mock.calls.map((c) => c[1])).toEqual(['seed:w1', 'citing:w1', 'reference:w1']);
  });

  it('what the core holds no more goes with an agent’s names, and is said for another search (review M40-07)', async () => {
    const { store } = make({ seeDiscovery: vi.fn(async () => { throw new Error('This search is not open any more. Search again.'); }), confirmNamed: vi.fn(async () => view({ named: [] })) });
    for (const way of ['around', 'agent'] as const) store.set({ [way]: { id: 's1', view: view(), sent: null, busy: false, problem: '', selected: [] } });
    await store.see('around');
    await store.see('agent');
    expect(store.get().around).toMatchObject({ view: { searchId: 's1' }, problem: 'This search is not open any more. Search again.' });
    expect(store.get().agent).toMatchObject({ view: null, id: null });
  });

  it('keeps the fields around the last three papers apart from the searches of Discover (READ-PONE-03)', () => {
    const { calls } = make();
    const a = ringOf(calls as never, 'a');
    expect(ringOf(calls as never, 'a')).toBe(a);
    expect(a).not.toBe(searchesOf(calls as never));
    a.set({ around: { ...a.get().around, id: 's-a' } });
    for (const w of ['b', 'c']) ringOf(calls as never, w);
    expect(calls.closeDiscovery).not.toHaveBeenCalled();
    ringOf(calls as never, 'd');
    expect(calls.closeDiscovery).toHaveBeenCalledExactlyOnceWith('s-a');
    expect(ringOf(calls as never, 'a')).not.toBe(a);
  });

  it('recent work of somebody who recurs is opened and its first page asked for (READ-TRI-04)', async () => {
    const recentDiscovery = vi.fn(async () => view());
    const { calls, store } = make({ recentDiscovery });
    await store.recent('around', 'author', 'A1');
    expect(recentDiscovery).not.toHaveBeenCalled();
    store.set({ around: { ...store.get().around, view: view() } });
    await store.recent('around', 'author', 'A1');
    expect(recentDiscovery).toHaveBeenCalledExactlyOnceWith('s1', 'author', 'A1');
    expect(calls.moreDiscovery.mock.calls).toEqual([['s1', 'author:A1']]);
  });

  it('can be stopped before its first answer and between two pages; what came stays', async () => {
    const first = gate<DiscoveryView>();
    const { calls, store } = make({ startDiscovery: vi.fn(() => first.p) });
    const running = store.run('around', sent());
    expect(store.get().around.busy).toBe(true);
    store.stop('around');
    expect(calls.stopDiscovery).toHaveBeenCalledExactlyOnceWith('s1');
    expect(store.get().around.busy).toBe(false);
    first.fail(new Error('Stopped.'));
    await running;
    expect(store.get().around).toMatchObject({ view: null, problem: '' });

    // The first page of every service is asked at once (Run 4 W3); after Stop nothing more is asked, and what still comes is not shown.
    const page = gate<DiscoveryView>();
    const two = make({ moreDiscovery: vi.fn(() => page.p) });
    const again = two.store.run('around', sent());
    await vi.waitFor(() => expect(two.calls.moreDiscovery).toHaveBeenCalledTimes(2));
    two.store.stop('around');
    page.open(view({ cut: 99 }));
    await again;
    expect(two.calls.moreDiscovery).toHaveBeenCalledTimes(2);
    expect(two.store.get().around).toMatchObject({ busy: false, view: { cut: 10 } });
  });

  it('a new one closes the one before, whose answers are not shown any more', async () => {
    const old = gate<DiscoveryView>();
    const startDiscovery = vi.fn((id: string) => (id === 's1' ? old.p : Promise.resolve(view({ searchId: 's2', streams: [] }))));
    const { calls, store } = make({ startDiscovery });
    const first = store.run('around', sent('s1'));
    store.select('around', ['x']);
    await store.run('around', sent('s2'));
    expect(calls.closeDiscovery).toHaveBeenCalledWith('s1');
    old.open(view({ cut: 99 }));
    await first;
    expect(calls.moreDiscovery).not.toHaveBeenCalled();
    expect(store.get().around).toMatchObject({ view: { searchId: 's2' }, selected: [], busy: false });
  });

  it('a step that fails as a whole is said, and leaves what came', async () => {
    const { store } = make({ moreDiscovery: vi.fn(async () => { throw new Error('This search is not open any more.'); }) });
    await store.run('around', sent());
    expect(store.get().around).toMatchObject({ busy: false, problem: 'This search is not open any more.', view: { searchId: 's1' } });
  });

  it('opens what a paper cites and asks for its first page', async () => {
    const { calls, store } = make();
    await store.run('around', sent());
    calls.moreDiscovery.mockClear();
    await store.expand('around', 'x', 'reference');
    expect(calls.expandDiscovery).toHaveBeenCalledExactlyOnceWith('s1', 'x', 'reference');
    expect(calls.moreDiscovery.mock.calls).toEqual([['s1', 'reference:x']]);
    await store.more('around', 'citing');
    expect(calls.moreDiscovery).toHaveBeenLastCalledWith('s1', 'citing');
    expect(calls.moreDiscovery).toHaveBeenCalledTimes(2);
  });

  it('looks up what an agent named one after the other, and goes on after a stop', async () => {
    let left = 3;
    const now = () => view({ kind: 'agent', streams: [], named: Array.from({ length: 4 }, (_, i) => named(i < left ? 'waiting' : 'found')) });
    const confirmNamed = vi.fn(async () => { left--; return now(); });
    const { calls, store } = make({ confirmNamed, seeDiscovery: vi.fn(async () => now()) });
    await store.confirm('s1');
    expect(confirmNamed).toHaveBeenCalledTimes(3);
    await store.goOn();
    expect(confirmNamed).toHaveBeenCalledTimes(3);
    left = 4;
    const running = store.confirm('s9');
    store.stop('agent');
    // The search an agent began has its name before anything of it was shown.
    expect(calls.stopDiscovery).toHaveBeenCalledWith('s9');
    await running;
    expect(confirmNamed).toHaveBeenCalledTimes(3);
    expect(store.get().agent.busy).toBe(false);
    const page = gate<DiscoveryView>();
    confirmNamed.mockReturnValueOnce(page.p);
    const second = store.confirm('s9');
    await vi.waitFor(() => expect(confirmNamed).toHaveBeenCalledTimes(4));
    // What it named is there before the first is looked up, and stays after a stop.
    expect(store.get().agent.view!.named).toHaveLength(4);
    store.stop('agent');
    page.open(now());
    await second;
    expect(store.get().agent).toMatchObject({ busy: false, view: { named: { length: 4 } } });
    await store.goOn();
    expect(store.get().agent.view!.named.every((n) => n.state !== 'waiting')).toBe(true);
  });

  it('looks again at what it has, as after an import, without asking a service', async () => {
    const mine = view({ found: [{ id: 'x', library: [{ workId: 'w', reason: 'doi' }] } as unknown as FoundView] });
    const { calls, store } = make({ seeDiscovery: vi.fn(async () => mine) });
    await store.see('around');
    expect(calls.seeDiscovery).not.toHaveBeenCalled();
    await store.run('around', sent());
    calls.moreDiscovery.mockClear();
    await store.see('around');
    expect(store.get().around.view).toBe(mine);
    expect(calls.moreDiscovery).not.toHaveBeenCalled();
  });
});

describe('pages of the internet', () => {
  const page = (n: number) => ({ title: `P${n}`, url: `https://example.org/${n}`, host: 'example.org', words: '' });
  it('further pages join those that came, each once; other words begin anew', async () => {
    const searchWeb = vi.fn(async (words: string, n: number) => ({ service: 'Brave Search', pages: words === 'a' ? [page(n), page(n + 1)] : [page(9)], more: n < 2 }));
    const { store } = make({ searchWeb });
    const type = (words: string) => store.set({ web: { ...store.get().web, words } });
    await store.web(false);
    expect(searchWeb).not.toHaveBeenCalled();
    type(' a ');
    await store.web(false);
    // Typing on does not change what the next page belongs to.
    type('b');
    await store.web(true);
    expect(searchWeb.mock.calls).toEqual([['a', 1], ['a', 2]]);
    expect(store.get().web).toMatchObject({ asked: 'a', page: 2, more: false, busy: false, service: 'Brave Search' });
    expect(store.get().web.pages.map((p) => p.title)).toEqual(['P1', 'P2', 'P3']);
    await store.web(false);
    expect(store.get().web).toMatchObject({ asked: 'b', pages: [{ title: 'P9' }] });
  });

  it('a failure is said and keeps what came; after a stop nothing arrives', async () => {
    const late = gate<{ service: string; pages: ReturnType<typeof page>[]; more: boolean }>();
    const searchWeb = vi.fn().mockResolvedValueOnce({ service: 'S', pages: [page(1)], more: true }).mockRejectedValueOnce(new Error('Your quota is used up.')).mockReturnValueOnce(late.p);
    const { calls, store } = make({ searchWeb });
    store.set({ web: { ...store.get().web, words: 'a' } });
    await store.web(false);
    await store.web(true);
    expect(store.get().web).toMatchObject({ problem: 'Your quota is used up.', pages: [{ title: 'P1' }], page: 1, busy: false });
    const running = store.web(true);
    store.stopWeb();
    expect(calls.stopWebSearch).toHaveBeenCalled();
    late.open({ service: 'S', pages: [page(2)], more: false });
    await running;
    expect(store.get().web).toMatchObject({ pages: [{ title: 'P1' }], busy: false, page: 1 });
  });
});
