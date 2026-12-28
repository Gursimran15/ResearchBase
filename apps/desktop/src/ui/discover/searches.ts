import { useSyncExternalStore } from 'react';
import type { DiscoveryAsk, DiscoveryPreview, DiscoveryRelation, DiscoveryView } from '@researchbase/domain/client';
import type { WebPage } from '@researchbase/domain/discovery/web';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';

/** Ways to search outside the library that end in papers; each keeps its last search while the program runs. */
export type Way = 'around' | 'words' | 'agent';
export type Sent = Extract<DiscoveryPreview, { ok: true }>;
export interface OneSearch {
  /** Its name in the core, known before its first answer. */
  id: Id | null;
  view: DiscoveryView | null;
  /** What was sent for it, as it was shown. */
  sent: Sent | null;
  busy: boolean;
  problem: string;
  selected: Id[];
}
export interface WebState { words: string; asked: string; service: string; pages: WebPage[]; page: number; more: boolean; busy: boolean; problem: string }
export interface Searches {
  around: OneSearch;
  words: OneSearch;
  agent: OneSearch;
  web: WebState;
  relations: DiscoveryRelation[];
  text: string;
  /** The paper whose title was not filled in, since nobody said that it is public. */
  unfilled: string;
  question: string;
}
export const RELATIONS_OF: { value: DiscoveryRelation; label: string }[] = [
  { value: 'reference', label: 'What they cite' },
  { value: 'citing', label: 'What cites them' },
  { value: 'shared-reference', label: 'What cites the same papers' },
  { value: 'same-author', label: 'By the same authors' },
  { value: 'recent', label: 'Recent work around them' },
];
const NONE: OneSearch = { id: null, view: null, sent: null, busy: false, problem: '', selected: [] };
type Calls = Pick<RemoteCore, 'startDiscovery' | 'moreDiscovery' | 'expandDiscovery' | 'recentDiscovery' | 'confirmNamed' | 'seeDiscovery' | 'stopDiscovery' | 'closeDiscovery' | 'searchWeb' | 'stopWebSearch'>;
const said = (e: unknown) => (e instanceof Error ? e.message : 'This did not work.');

/**
 * The searches of the window, apart from its screens: one goes on while the reader looks at a paper in another tab. They are in
 * memory only (REQ-GRF-05). A search goes page by page, each asked for from here, so it can be stopped between any two.
 */
export class SearchStore {
  private state: Searches = { around: NONE, words: NONE, agent: NONE, web: { words: '', asked: '', service: '', pages: [], page: 0, more: false, busy: false, problem: '' }, relations: RELATIONS_OF.map((r) => r.value), text: '', unfilled: '', question: '' };
  private readonly listeners = new Set<() => void>();
  /** Goes up with each thing begun: what belongs to an older one puts nothing on the screen. */
  private readonly turn: Record<Way | 'web', number> = { around: 0, words: 0, agent: 0, web: 0 };

  constructor(private readonly core: Calls) {}

  get = (): Searches => this.state;
  subscribe = (f: () => void): (() => void) => { this.listeners.add(f); return () => { this.listeners.delete(f); }; };
  set(patch: Partial<Searches>): void {
    this.state = { ...this.state, ...patch };
    for (const f of this.listeners) f();
  }
  private put(way: Way, patch: Partial<OneSearch>): void { this.set({ [way]: { ...this.state[way], ...patch } }); }
  select(way: Way, selected: Id[]): void { this.put(way, { selected }); }

  /** Runs steps one after the other until one is stopped, another search is begun, or a step fails as a whole. */
  private async steps(way: Way, next: () => Promise<DiscoveryView> | null): Promise<void> {
    const turn = ++this.turn[way];
    this.put(way, { busy: true, problem: '' });
    try {
      for (let step = next(); step; step = next()) {
        const view = await step;
        if (turn !== this.turn[way]) return;
        this.put(way, { view });
      }
    } catch (e) {
      if (turn === this.turn[way]) this.put(way, { problem: said(e) });
    }
    if (turn === this.turn[way]) this.put(way, { busy: false });
  }

  /**
   * The search as it was shown, and then the first page of each thing that can be asked for, all at once: each service is asked
   * at its own pace, so a slow or refusing one keeps no other waiting (Run 4 W3). Every answer is the whole search as the core
   * holds it when it is given, so the last one to come is the newest.
   */
  async run(way: Exclude<Way, 'agent'>, sent: Sent): Promise<void> {
    this.close(way);
    this.put(way, { id: sent.id, sent });
    const turn = ++this.turn[way];
    this.put(way, { busy: true, problem: '' });
    const mine = () => turn === this.turn[way];
    try {
      const view = await this.core.startDiscovery(sent.id);
      if (!mine()) return;
      this.put(way, { view });
      // One that failed at the start is asked again when the reader says so.
      const keys = view.streams.filter((s) => s.more && !s.problem).map((s) => s.key);
      const failed: unknown[] = [];
      await Promise.all(keys.map((key) => this.core.moreDiscovery(view.searchId, key).then((v) => { if (mine()) this.put(way, { view: v }); }, (e: unknown) => { failed.push(e); })));
      if (failed.length && mine()) this.put(way, { problem: said(failed[0]) });
    } catch (e) {
      if (mine()) this.put(way, { problem: said(e) });
    }
    if (mine()) this.put(way, { busy: false });
  }

  more(way: Way, key: string): Promise<void> {
    const view = this.state[way].view;
    const had = new Set(view?.streams.map((s) => s.key));
    let left = view ? [key] : [];
    return this.steps(way, () => {
      const next = left.shift();
      if (next !== undefined) return this.core.moreDiscovery(view!.searchId, next);
      // What became possible by it is asked for too: a paper to start from that a service knew only now.
      left = (this.state[way].view?.streams ?? []).filter((s) => s.more && !s.problem && !had.has(s.key)).map((s) => s.key);
      for (const k of left) had.add(k);
      const first = left.shift();
      return first === undefined ? null : this.core.moreDiscovery(view!.searchId, first);
    });
  }

  /** What a paper that was found cites, or what cites it (REQ-GRF-06): its first page at once. */
  expand(way: Way, foundId: Id, how: 'reference' | 'citing'): Promise<void> {
    const view = this.state[way].view;
    let left = view ? 2 : 0;
    return this.steps(way, () => {
      if (left-- <= 0) return null;
      return left ? this.core.expandDiscovery(view!.searchId, foundId, how) : this.core.moreDiscovery(view!.searchId, `${how}:${foundId}`);
    });
  }

  /** Recent work of a person, or at a place, that recurs: its first page at once. */
  recent(way: Way, what: 'author' | 'venue', of: string): Promise<void> {
    const view = this.state[way].view;
    let left = view ? 2 : 0;
    return this.steps(way, () => {
      if (left-- <= 0) return null;
      return left ? this.core.recentDiscovery(view!.searchId, what, of) : this.core.moreDiscovery(view!.searchId, `${what}:${of}`);
    });
  }

  /** What an agent named stands there at once; then each is looked up, one after the other. */
  async confirm(searchId: Id): Promise<void> {
    this.close('agent');
    this.put('agent', { id: searchId });
    await this.steps('agent', () => {
      const view = this.state.agent.view;
      if (!view) return this.core.seeDiscovery(searchId);
      return view.named.some((n) => n.state === 'waiting') ? this.core.confirmNamed(searchId) : null;
    });
  }
  /** What is in the library may have changed since a search was shown. */
  async see(way: Way): Promise<void> {
    const { view, busy } = this.state[way];
    if (!view || busy) return;
    const turn = this.turn[way];
    try {
      const now = await this.core.seeDiscovery(view.searchId);
      if (turn === this.turn[way]) this.put(way, { view: now });
    } catch (e) {
      if (turn !== this.turn[way]) return;
      // The core holds it no more. What an agent named goes with it; of another search the papers stay readable (review M40-07).
      if (way === 'agent') this.close(way);
      else this.put(way, { problem: said(e) });
    }
  }

  goOn(): Promise<void> {
    const view = this.state.agent.view;
    return this.steps('agent', () => (this.state.agent.view?.named.some((n) => n.state === 'waiting') ? this.core.confirmNamed(view!.searchId) : null));
  }

  stop(way: Way): void {
    this.turn[way]++;
    const { id } = this.state[way];
    if (id) this.core.stopDiscovery(id);
    this.put(way, { busy: false });
  }
  close(way: Way): void {
    this.turn[way]++;
    const { id } = this.state[way];
    if (id) this.core.closeDiscovery(id);
    this.put(way, NONE);
  }

  /** One page of results from the internet; they replace those of other words. */
  async web(next: boolean): Promise<void> {
    const turn = ++this.turn.web;
    const was = this.state.web;
    const words = next ? was.asked : was.words.trim();
    const page = next ? was.page + 1 : 1;
    if (!words) return;
    this.set({ web: { ...was, ...(next ? {} : { pages: [], more: false, page: 0, asked: words }), busy: true, problem: '' } });
    try {
      const r = await this.core.searchWeb(words, page);
      if (turn !== this.turn.web) return;
      const now = this.state.web;
      const seen = new Set(now.pages.map((p) => p.url));
      this.set({ web: { ...now, service: r.service, pages: [...now.pages, ...r.pages.filter((p) => !seen.has(p.url))], more: r.more, page, busy: false } });
    } catch (e) {
      if (turn === this.turn.web) this.set({ web: { ...this.state.web, busy: false, problem: said(e) } });
    }
  }
  stopWeb(): void {
    this.turn.web++;
    this.core.stopWebSearch();
    this.set({ web: { ...this.state.web, busy: false } });
  }
}

const stores = new WeakMap<object, SearchStore>();
export function searchesOf(core: Calls): SearchStore {
  let s = stores.get(core);
  if (!s) stores.set(core, (s = new SearchStore(core)));
  return s;
}
/** The field around one paper, apart from the searches of Discover; those of the last papers are kept. */
const RINGS = 3;
const rings = new WeakMap<object, Map<Id, SearchStore>>();
export function ringOf(core: Calls, workId: Id): SearchStore {
  let of = rings.get(core);
  if (!of) rings.set(core, (of = new Map()));
  const was = of.get(workId);
  if (was) return was;
  const s = new SearchStore(core);
  of.set(workId, s);
  for (const [id, old] of of) if (of.size > RINGS) { old.close('around'); of.delete(id); }
  return s;
}
export function useSearches(store: SearchStore): Searches {
  return useSyncExternalStore(store.subscribe, store.get);
}
export type { DiscoveryAsk };
