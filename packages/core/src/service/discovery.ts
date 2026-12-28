// Searches outside the library (REQ-GRF-03 to 06, 11, 13 to 15). A search goes on only by the reader's click: it is prepared, so
// that they see what would be sent; started, when the papers it begins with are looked up; and continued step by step. What it
// finds is kept in memory until it is closed, and is in no record, log or cache (TC-GRF-03).
import type { DiscoveryAsk, DiscoveryPreview, DiscoveryView, FoundView, NamedView } from '@researchbase/domain/client';
import { isNamed, type Named } from '@researchbase/domain/discovery/agent';
import {
  arxiv, arxivList, asksForParts, AT_ONCE, crossref, crossrefList, crossrefReferences, crossrefWork, openAlex, openAlexList, openAlexWork, PAGE, plainWords, Pool, S2_MOST, s2List, s2Work, semanticScholar, SERVICES, type Found, type SeedIdentifier, type Service, type Step,
} from '@researchbase/domain/discovery/found';
import { apart, byWords, rank, type Seed } from '@researchbase/domain/discovery/rank';
import { survey, type Survey, type SurveyPaper } from '@researchbase/domain/discovery/survey';
import type { Id } from '@researchbase/domain/types';
import { SearchError } from '../adapters/scholarly';

export interface DiscoveryHost {
  /** The services that are switched on. */
  services(): Service[];
  ask(service: Service, url: string, signal: AbortSignal): Promise<unknown>;
  /** A paper to start from: its public identifier, or why it is not sent. */
  seed(workId: Id): { title: string; identifier: SeedIdentifier | null; why: string | null; named?: boolean } | null;
  /** The paper of the reader that stays here and that a name may mean, with why. */
  kept(n: Named): { title: string; why: string } | null;
  /** Which papers of the library each may be, in the order given. */
  known(found: readonly Found[]): FoundView['library'][];
  sizes(): { cut: number; far: number; below: number };
  /** The nearest first to what the reader has read and works on; `library` names what each may be there. */
  fit(found: readonly Found[], library: readonly FoundView['library'][]): { id: Id; score: number; reasons: string[] }[];
  newId(): Id;
  year(): number;
  random(): number;
}

interface Stream {
  key: string;
  label: string;
  service: Service;
  total: number | null;
  seen: number;
  more: boolean;
  problem?: string;
  /** A key of the person's own would help with what went wrong (Run 4 W3). */
  keyHelps?: boolean;
  /** Entries left out as parts of papers: figures, tables, supplements (review R4-2-05). */
  parts?: number;
  /** Said of a paper that came with it where no other reason is known. */
  why?: string;
  /** Its next page; `done` where there is no further one. */
  next: (signal: AbortSignal) => Promise<Step & { done: boolean }>;
}
interface Search {
  id: Id;
  kind: 'around' | 'words' | 'agent';
  /** Of a search by words: its words, by which what came is ordered. */
  words: string;
  seeds: (Seed & { opened?: true })[];
  unknown: (DiscoveryView['unknown'][number] & { workId: Id })[];
  relations: readonly string[];
  pool: Pool;
  /** Why a paper came, where its links do not say it. */
  why: Map<Id, string>;
  /** In the order they came: that of a search by words. */
  came: Id[];
  streams: Stream[];
  named: (NamedView & { it: Named })[];
  /** Drawn once for each paper, so that the same ones are named below the cut while the search goes on. */
  draw: Map<Id, number>;
  stop: AbortController;
}

/** What one search holds; so many are ranked and shown without a wait. */
export const MOST_FOUND = 1_000;
export const MOST_SEEDS = 25;
/** Three ways to search, and the fields around the last papers looked at. */
const SEARCHES = 6;
const PREPARED = 10;
const GONE = 'it is not in your library any more';
const CLOSED = 'This search is not open any more. Search again.';

export class Discovery {
  private readonly prepared = new Map<Id, { ask: DiscoveryAsk; shown: string }>();
  private readonly searches = new Map<Id, Search>();

  constructor(private readonly host: DiscoveryHost) {}

  /** What a search would send, and to whom. Nothing is sent. */
  prepare(ask: DiscoveryAsk): DiscoveryPreview {
    const p = this.goes(ask);
    if (!p.ok) return p;
    const id = this.host.newId();
    this.prepared.set(id, { ask, shown: JSON.stringify(p) });
    for (const old of this.prepared.keys()) if (this.prepared.size > PREPARED) this.prepared.delete(old);
    return { ...p, id };
  }

  private goes(ask: DiscoveryAsk): DiscoveryPreview {
    const on = this.host.services();
    if (!on.length) return { ok: false, reason: 'Every scholarly service is switched off. Turn one on in Settings › Discovery services.' };
    if (ask.kind === 'words') {
      const words = plainWords(ask.words);
      return /[\p{L}\p{N}]/u.test(words) ? { ok: true, id: '', to: on.map((s) => SERVICES[s]), words, identifiers: [], withheld: [] } : { ok: false, reason: 'Enter the words to search for.' };
    }
    const to = on.filter((s) => s !== 'arxiv');
    if (!to.length) return { ok: false, reason: 'arXiv cannot say who cites whom. Switch on OpenAlex in Settings › Discovery services.' };
    const seeds = [...new Set(ask.workIds)].slice(0, MOST_SEEDS).flatMap((id) => { const x = this.host.seed(id); return x ? [{ ...x, id }] : []; });
    const withheld = seeds.flatMap((s) => (s.why ? [{ title: s.title, why: s.why, ...(s.named ? { named: s.id } : {}) }] : []));
    const identifiers = seeds.flatMap((s) => (s.identifier && !s.why ? [{ title: s.title, value: `${{ doi: 'doi', arxiv: 'arXiv', openalex: 'OpenAlex' }[s.identifier.kind]}:${s.identifier.value}` }] : []));
    if (identifiers.length) return { ok: true, id: '', to: to.map((s) => SERVICES[s]), words: null, identifiers, withheld };
    return withheld.length ? { ok: false, reason: 'None of these papers can be sent. Choose other papers, or check their projects’ rules.', withheld } : { ok: false, reason: 'Choose a paper to start from.' };
  }

  /** Sends what was shown: looks up the papers to start from. What follows is asked for with `more`. */
  async start(preparedId: Id): Promise<DiscoveryView> {
    const p = this.prepared.get(preparedId);
    this.prepared.delete(preparedId);
    if (!p) throw new SearchError('This search was started already. Search again.', 'refused');
    const now = this.goes(p.ask);
    if (JSON.stringify(now) !== p.shown) throw new SearchError('What would be sent has changed since it was shown. Look at it again.', 'refused');
    // It has the name it was shown under, so that it can be stopped while the first papers are looked up.
    const s = this.open(p.ask.kind, preparedId);
    if (p.ask.kind === 'words') {
      const words = plainWords(p.ask.words);
      s.words = words;
      s.streams = this.host.services().map((service) => this.byWords(service, words));
      return this.view(s);
    }
    const ids = [...new Set(p.ask.workIds)].slice(0, MOST_SEEDS).filter((id) => { const x = this.host.seed(id); return x?.identifier && !x.why; });
    s.relations = p.ask.relations;
    // `stop` gives the search a new signal, so that it can go on: this start ends by the one it began with.
    const { signal } = s.stop;
    try {
      for (const workId of ids) {
        // Asked again for each: a rule may have changed while the ones before it were looked up (review M40-04).
        const now = this.host.seed(workId);
        if (!now?.identifier || now.why) { s.unknown.push({ workId, title: now?.title ?? 'A paper', why: now?.why ?? GONE, how: 'kept' }); continue; }
        await this.lookUpSeed(s, workId, now.title, now.identifier, signal);
        if (signal.aborted) throw new SearchError('Stopped.', 'stopped');
      }
    } catch (e) {
      this.close(s.id);
      throw e;
    }
    this.aroundStreams(s);
    return this.view(s);
  }

  private open(kind: Search['kind'], id = this.host.newId()): Search {
    const s: Search = { id, kind, words: '', seeds: [], unknown: [], relations: [], pool: new Pool(), why: new Map(), came: [], streams: [], named: [], draw: new Map(), stop: new AbortController() };
    this.searches.set(s.id, s);
    for (const [old, x] of this.searches) if (this.searches.size > SEARCHES) { x.stop.abort(); this.searches.delete(old); }
    return s;
  }

  /** One paper at OpenAlex. Where it does not know an arXiv identifier as such, it may know the DOI that arXiv gives each paper (review M40-03). */
  private async atOpenAlex(id: SeedIdentifier, signal: AbortSignal): Promise<Found | null> {
    const ask = async (i: SeedIdentifier) => openAlexWork(await this.host.ask('openalex', openAlex.one(i), signal));
    try {
      return await ask(id);
    } catch (e) {
      if (id.kind !== 'arxiv' || !(e instanceof SearchError) || e.reason !== 'not-found') throw e;
      return ask({ kind: 'doi', value: `10.48550/arxiv.${id.value}` });
    }
  }

  /** Why a paper is not used any more, where a rule keeps it here since the search began. */
  private keptSince(workId: Id, title: string): string | null {
    const now = this.host.seed(workId);
    return !now || now.why ? `“${title}” is not used for searches any more: ${now?.why ?? GONE}. Search again without it.` : null;
  }

  private async lookUpSeed(s: Search, workId: Id, title: string, id: SeedIdentifier, signal: AbortSignal): Promise<void> {
    const why: string[] = [];
    // That a service could not answer is not that it does not know the paper (review M40-02).
    let failed = false;
    const trouble = (e: unknown) => { why.push(this.problem(e)); const f = (e as SearchError).reason !== 'not-found'; failed ||= f; return f; };
    if (this.on('openalex')) {
      try {
        const f = await this.atOpenAlex(id, signal);
        if (f) { s.seeds.push({ workId, title, found: f }); return; }
      } catch (e) {
        if (trouble(e)) s.streams.push(this.again(s, workId, title, id, why[0]!));
      }
    }
    // Semantic Scholar knows what cites a paper and what its authors wrote, where OpenAlex cannot be asked or does not know it (ADR 0048).
    const s2url = this.on('semanticscholar') ? semanticScholar.one(id) : null;
    if (s2url) {
      try {
        const f = s2Work(await this.host.ask('semanticscholar', s2url, signal));
        if (f) {
          const seed = { workId, title, found: f };
          s.seeds.push(seed);
          this.s2Streams(s, seed);
          return;
        }
      } catch (e) {
        trouble(e);
      }
    }
    if (this.on('crossref') && id.kind === 'doi') {
      try {
        const v = await this.host.ask('crossref', crossref.one(id.value), signal);
        const f = crossrefWork((v as { message?: unknown } | null)?.message);
        if (f) {
          const refs = crossrefReferences(v);
          s.seeds.push({ workId, title, found: f, names: new Set() });
          s.streams.push(this.fromCrossref(s.seeds.at(-1)!, refs));
          return;
        }
      } catch (e) {
        trouble(e);
      }
    }
    s.unknown.push({ workId, title, why: why.join(' ') || 'No service that is switched on knows it.', how: failed ? 'failed' : 'unknown' });
  }

  /** A paper to start from that OpenAlex could not be asked about: asked again, it brings everything the others have. */
  private again(s: Search, workId: Id, title: string, id: SeedIdentifier, problem: string): Stream {
    return {
      key: `seed:${workId}`, label: `“${title}” at OpenAlex`, service: 'openalex', total: null, seen: 0, more: true, problem,
      next: async (signal) => {
        // Not among the papers the search began with yet, so its rule is asked here (review M41-05).
        const kept = this.keptSince(workId, title);
        if (kept) throw new SearchError(kept, 'refused');
        let f: Found | null;
        try {
          f = await this.atOpenAlex(id, signal);
        } catch (e) {
          if (e instanceof SearchError && e.reason === 'not-found') return { found: [], total: 0, came: 0, done: true };
          throw e;
        }
        if (!f) throw new SearchError('OpenAlex answered in a form ResearchBase cannot read. Try again later.', 'bad-answer');
        const was = s.seeds.find((x) => x.workId === workId);
        if (was) was.found = f; else s.seeds.push({ workId, title, found: f });
        s.unknown = s.unknown.filter((x) => x.workId !== workId);
        this.aroundStreams(s, { workId, title, found: f });
        return { found: [], total: 1, came: 1, done: true };
      },
    };
  }

  /** The references that came with a paper from Crossref: known already, and added when they are asked for. */
  private fromCrossref(seed: Seed, refs: ReturnType<typeof crossrefReferences>): Stream {
    return {
      key: `crossref:${seed.workId}`, label: `References of “${seed.title}”, as its publisher gave them${refs.left ? ` (${refs.left} more without a title)` : ''}`, service: 'crossref', total: refs.found.length, seen: 0, more: refs.found.length > 0,
      next: async () => ({ found: refs.found, total: refs.found.length, came: refs.found.length, done: true }),
    };
  }

  private on(s: Service): boolean { return this.host.services().includes(s); }

  private problem(e: unknown): string {
    if (!(e instanceof SearchError)) throw e;
    return e.message;
  }

  // ---------------------------------------------------------------- what can be asked for

  /** `papersOnly`: of Crossref, figures, tables and supplements are left out; `within`: of Semantic Scholar, how each paper is wrapped. */
  private paged(key: string, label: string, service: Service, url: (page: number) => string, within?: 'citingPaper' | 'citedPaper', papersOnly = false): Stream {
    let page = 0;
    return {
      key, label, service, total: null, seen: 0, more: true,
      next: async (signal) => {
        const v = await this.host.ask(service, url(page + 1), signal);
        const step = service === 'openalex' ? openAlexList(v) : service === 'crossref' ? crossrefList(v, papersOnly) : service === 'semanticscholar' ? s2List(v, within) : arxivList(String(v));
        if (!step) throw new SearchError(`${SERVICES[service].name} answered in a form ResearchBase cannot read. Try again later.`, 'bad-answer');
        page++;
        // A short page is no sign of the end where the service says how many there are (review M40-05). Semantic Scholar gives no
        // more than its first thousand of any list.
        return { ...step, done: step.came === 0 || (step.total === null ? step.came < PAGE : page * PAGE >= step.total) || (service === 'semanticscholar' && page * PAGE >= S2_MOST) };
      },
    };
  }

  private byWords(service: Service, words: string): Stream {
    const url = { openalex: openAlex.words, crossref: crossref.words, arxiv: arxiv.words, semanticscholar: semanticScholar.words }[service];
    // Figures, tables and supplements are no papers, unless the words ask for them (Run 4 W3).
    return this.paged(`words:${service}`, SERVICES[service].name, service, (page) => url(words, page), undefined, !asksForParts(words));
  }

  /** Papers by OpenAlex’s identifiers, some at a time: those that more of the papers name come first. */
  private listed(key: string, label: string, lists: readonly (readonly string[])[]): Stream {
    const n = new Map<string, number>();
    for (const l of lists) for (const id of new Set(l)) n.set(id, (n.get(id) ?? 0) + 1);
    const ids = [...n].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    let at = 0;
    return {
      key, label, service: 'openalex', total: ids.length, seen: 0, more: ids.length > 0,
      next: async (signal) => {
        const step = openAlexList(await this.host.ask('openalex', openAlex.these(ids.slice(at, at + PAGE)), signal));
        if (!step) throw new SearchError('OpenAlex answered in a form ResearchBase cannot read. Try again later.', 'bad-answer');
        at += PAGE;
        return { ...step, total: ids.length, done: at >= ids.length };
      },
    };
  }

  /** `only`: what can be asked about one paper that OpenAlex knew later than the others. */
  private aroundStreams(s: Search, only?: Seed): void {
    const own = (only ? [only] : s.seeds).flatMap((x) => x.found.openalex ?? []);
    if (!own.length) return;
    const ids = own.map((o) => o.id);
    const cites = own.map((o) => o.cites);
    const asks = (r: string) => s.relations.includes(r);
    const key = (r: string) => (only ? `${r}:${only.workId}` : r);
    const it = only ? ` (“${only.title}”)` : '';
    // One question names so many at most; that the others are left out is said.
    const first = (n: number, what: string) => (n > AT_ONCE ? `, the first ${AT_ONCE} of ${n} ${what}` : '');
    const refs = this.listed(key('reference'), `What they cite${it}`, cites);
    if (asks('reference') && refs.more) s.streams.push(refs);
    if (asks('citing')) s.streams.push(this.paged(key('citing'), `What cites them${it}`, 'openalex', (page) => openAlex.citing(ids, page)));
    const all = [...new Set(cites.flat())];
    const shared = all.slice(0, AT_ONCE);
    if (asks('shared-reference') && shared.length) s.streams.push(this.paged(key('shared-reference'), `What cites the same papers${it}${first(all.length, 'that they cite')}`, 'openalex', (page) => openAlex.citing(shared, page)));
    const everyone = [...new Set(own.flatMap((o) => [...o.authors.slice(0, 5), ...o.authors.slice(-1)].map((a) => a.id)))];
    const people = everyone.slice(0, AT_ONCE);
    if (asks('same-author') && people.length) s.streams.push(this.paged(key('same-author'), `By the same authors, the newest first${it}${first(everyone.length, 'people')}`, 'openalex', (page) => openAlex.by(people, page)));
    const since = this.host.year() - 2;
    // One of the starting papers can cite another: it is asked about once.
    const both = [...new Set([...ids, ...all])];
    if (asks('recent')) s.streams.push(this.paged(key('recent'), `Since ${since}, citing them or what they cite${it}${first(both.length, 'papers')}`, 'openalex', (page) => openAlex.citing(both, page, `${since}-01-01`)));
  }

  /** What Semantic Scholar can say around one paper it knows: each relation the reader asked for, from it alone (ADR 0048). */
  private s2Streams(s: Search, seed: Seed): void {
    const paper = seed.found.s2;
    if (!paper) return;
    const asks = (r: string) => s.relations.includes(r);
    const of = `“${seed.title}”`;
    const add = (key: string, label: string, why: string, url: (page: number) => string, within?: 'citingPaper' | 'citedPaper') => {
      const x = this.paged(`s2-${key}:${seed.workId}`, label, 'semanticscholar', url, within);
      x.why = why;
      s.streams.push(x);
    };
    if (asks('reference')) add('reference', `What ${of} cites`, `cited by ${of}`, (page) => semanticScholar.references(paper.id, page), 'citedPaper');
    if (asks('citing')) add('citing', `What cites ${of}`, `cites ${of}`, (page) => semanticScholar.citing(paper.id, page), 'citingPaper');
    const since = this.host.year() - 2;
    if (asks('recent')) add('recent', `Since ${since}, citing ${of}`, `cites ${of}, since ${since}`, (page) => semanticScholar.citing(paper.id, page, String(since)), 'citingPaper');
    // The first and the last author: who began it and, often, whose group it is.
    const people = [...new Map([paper.authors[0], paper.authors.at(-1)].flatMap((a) => (a ? [[a.id, a] as const] : []))).values()];
    if (asks('same-author')) for (const a of people) add(`author-${a.id}`, `By ${a.name}`, `by ${a.name}, who also wrote ${of}`, (page) => semanticScholar.by(a.id, page));
  }

  /** What one paper that was found cites, or is cited by (REQ-GRF-06). */
  expand(searchId: Id, foundId: Id, how: 'reference' | 'citing'): DiscoveryView {
    const s = this.search(searchId);
    const f = s.pool.get(foundId);
    const s2 = f?.s2 && (!f.openalex || !this.on('openalex')) && this.on('semanticscholar') ? f.s2 : null;
    if (!f || (!f.openalex && !s2)) throw new SearchError('No service that is switched on knows this paper well enough, so nothing can be asked about it. Search by words instead.', 'refused');
    const key = `${how}:${foundId}`;
    if (!s.streams.some((x) => x.key === key)) {
      if (!s.seeds.some((x) => x.workId === foundId)) s.seeds.push({ workId: foundId, title: f.record.title, found: f, opened: true });
      const of = `“${f.record.title}”`;
      const stream = s2
        ? this.paged(key, how === 'reference' ? `What ${of} cites` : `What cites ${of}`, 'semanticscholar', (page) => (how === 'reference' ? semanticScholar.references(s2.id, page) : semanticScholar.citing(s2.id, page)), how === 'reference' ? 'citedPaper' : 'citingPaper')
        : how === 'reference' ? this.listed(key, `What ${of} cites`, [f.openalex!.cites]) : this.paged(key, `What cites ${of}`, 'openalex', (page) => openAlex.citing([f.openalex!.id], page));
      if (s2) stream.why = how === 'reference' ? `cited by ${of}` : `cites ${of}`;
      s.streams.push(stream);
    }
    return this.view(s);
  }

  /** The recent work of a person, or at a place, that recurs in the area (READ-TRI-04). */
  recent(searchId: Id, what: 'author' | 'venue', id: string): DiscoveryView {
    const s = this.search(searchId);
    const of = this.surveyOf(s)?.[what === 'author' ? 'authors' : 'venues'].find((x) => x.id === id);
    if (!of) throw new SearchError('This does not recur in this search any more. Search again.', 'refused');
    const key = `${what}:${id}`;
    const since = this.host.year() - 2;
    if (!s.streams.some((x) => x.key === key)) {
      const stream = what === 'author' ? this.paged(key, `By ${of.name} since ${since}`, 'openalex', (page) => openAlex.by([id], page, `${since}-01-01`))
        : this.paged(key, `In ${of.name} since ${since}`, 'openalex', (page) => openAlex.at(id, page, `${since}-01-01`));
      stream.why = what === 'author' ? `by ${of.name}, who recurs in this area` : `in ${of.name}, which recurs in this area`;
      s.streams.push(stream);
    }
    return this.view(s);
  }

  private surveyOf(s: Search): Survey | null {
    const seeds = s.seeds.flatMap((x) => (x.opened || !x.found.openalex ? [] : [x.found.openalex]));
    if (!seeds.length) return null;
    const known = new Map(s.pool.values().flatMap((f): [string, SurveyPaper][] => (f.openalex ? [[f.openalex.id, f.openalex]] : [])));
    const [one] = seeds;
    return survey(seeds, (id) => known.get(id), seeds.length > 1 ? [] : [...known.values()].filter((p) => one!.cites.includes(p.id) || p.cites.includes(one!.id)));
  }

  /** The next page of one of them. What came before a failure stays, and the failure is said where it happened. */
  async more(searchId: Id, key: string): Promise<DiscoveryView> {
    const s = this.search(searchId);
    const stream = s.streams.find((x) => x.key === key);
    if (!stream) throw new SearchError(CLOSED, 'refused');
    if (!stream.more || s.pool.size >= MOST_FOUND) return this.view(s);
    // What a rule keeps here since is not asked about any more, nor what was made of it.
    for (const x of s.kind === 'around' ? s.seeds.filter((y) => !y.opened) : []) {
      const kept = this.keptSince(x.workId, x.title);
      if (kept) { stream.problem = kept; return this.view(s); }
    }
    if (!this.on(stream.service)) { stream.problem = `${SERVICES[stream.service].name} was switched off.`; return this.view(s); }
    const signal = s.stop.signal;
    try {
      const step = await stream.next(signal);
      delete stream.problem;
      delete stream.keyHelps;
      stream.total = step.total;
      stream.seen += step.came;
      if (step.parts) stream.parts = (stream.parts ?? 0) + step.parts;
      stream.more = !step.done;
      for (const f of step.found) {
        if (s.pool.size >= MOST_FOUND) break;
        const id = this.add(s, f);
        s.seeds.find((x) => key === `crossref:${x.workId}`)?.names?.add(id);
        if (stream.why && !s.why.has(id)) s.why.set(id, stream.why);
      }
    } catch (e) {
      if (!(e instanceof SearchError)) throw e;
      stream.problem = signal.aborted ? 'Stopped.' : e.message;
      if (!signal.aborted && e.hint === 'key') stream.keyHelps = true; else delete stream.keyHelps;
    }
    return this.view(s);
  }

  private add(s: Search, f: Found): Id {
    const n = s.pool.size;
    const id = s.pool.add(f);
    if (s.pool.size > n) s.came.push(id);
    return id;
  }

  // ---------------------------------------------------------------- what an agent named

  /** A search of the papers an agent named: each is looked up by `confirm`, and none is a paper before. */
  named(names: readonly Named[]): Id {
    const s = this.open('agent');
    s.named = names.map((it) => ({ it, title: it.title, authors: it.authors, year: it.year, identifier: it.identifier?.value ?? null, why: it.why, state: 'waiting', foundId: null, note: '' }));
    return s.id;
  }

  /** Looks up the next paper an agent named. */
  async confirm(searchId: Id): Promise<DiscoveryView> {
    const s = this.search(searchId);
    const n = s.named.find((x) => x.state === 'waiting');
    if (!n) return this.view(s);
    if (!this.host.services().length) {
      for (const x of s.named) if (x.state === 'waiting') Object.assign(x, { state: 'not-asked', note: 'Every scholarly service is switched off, so it could not be looked up.' });
      return this.view(s);
    }
    // An agent may name a paper of the reader that is to stay here; its title does not go out by this way either (review M40-01).
    const own = this.host.kept(n.it);
    if (own) { Object.assign(n, { state: 'held', note: `Not looked up, so that its title stays here: it looks like “${own.title}” of yours (${own.why}). If it is another paper, search for it by words.` }); return this.view(s); }
    const { signal } = s.stop;
    const r = await this.lookUpNamed(n.it, signal);
    // Stopped: it was not looked up, and can be.
    if (signal.aborted) return this.view(s);
    Object.assign(n, r.found ? { state: 'found', foundId: this.add(s, r.found), note: r.note } : { state: r.asked ? 'not-found' : 'not-asked', note: r.note });
    return this.view(s);
  }

  private async lookUpNamed(it: Named, signal: AbortSignal): Promise<{ found: Found | null; asked: boolean; note: string }> {
    const problems: string[] = [];
    // Whether its title was searched for: without that nothing can be said of it.
    let answered = false;
    let other = '';
    const ask = async <T>(service: Service, url: string, read: (v: unknown) => T) => get(service, async () => read(await this.host.ask(service, url, signal)));
    const get = async <T>(service: Service, from: () => Promise<T>): Promise<T | null> => {
      if (!this.on(service)) return null;
      try {
        return await from();
      } catch (e) {
        if (!(e instanceof SearchError)) throw e;
        if (e.reason !== 'not-found') problems.push(e.message);
        return null;
      }
    };
    const id = it.identifier;
    if (id) {
      const f = (await get('openalex', () => this.atOpenAlex(id, signal))) ?? (id.kind === 'doi' ? await ask('crossref', crossref.one(id.value), (v) => crossrefWork((v as { message?: unknown } | null)?.message)) : null);
      if (f && isNamed(it, f, 'identifier')) return { found: f, asked: true, note: '' };
      if (f) other = `The identifier it gave, ${id.value}, belongs to another paper: “${f.record.title.slice(0, 200)}”.`;
    }
    const words = `${it.title} ${it.authors.split(/[,;&]/)[0] ?? ''}`;
    for (const [service, url, read] of [['openalex', openAlex.words(it.title, 1), openAlexList], ['crossref', crossref.words(words, 1), crossrefList], ['arxiv', arxiv.words(it.title, 1), (v: unknown) => arxivList(String(v))]] as const) {
      const step = await ask(service, url, read);
      answered ||= step !== null;
      const f = step?.found.find((x) => isNamed(it, x, 'title'));
      if (f) return { found: f, asked: true, note: other || (id ? `Found by its title: no service knows the identifier it gave, ${id.value}.` : '') };
      if (signal.aborted) break;
    }
    return { found: null, asked: answered, note: [other, answered ? 'No service that was asked has a paper with this title by these authors or from this year.' : '', ...new Set(problems)].filter(Boolean).join(' ') };
  }

  /** A paper too new for any model to have learnt it: for finding out whether an agent can look something up. */
  async newest(signal: AbortSignal): Promise<{ arxiv: string; title: string } | null> {
    if (!this.on('arxiv')) return null;
    try {
      const f = arxivList(String(await this.host.ask('arxiv', arxiv.newest(), signal)))?.found.find((x) => x.record.arxiv && x.record.title.split(' ').length >= 4);
      return f ? { arxiv: f.record.arxiv!, title: f.record.title } : null;
    } catch (e) {
      if (e instanceof SearchError) return null;
      throw e;
    }
  }

  // ---------------------------------------------------------------- what is shown

  private search(id: Id): Search {
    const s = this.searches.get(id);
    if (!s) throw new SearchError(CLOSED, 'refused');
    return s;
  }

  /** What a search holds now; nothing is asked. What is in the library may have changed since. */
  see(searchId: Id): DiscoveryView { return this.view(this.search(searchId)); }

  /** The papers chosen to be imported. */
  chosen(searchId: Id, ids: readonly Id[]): Found[] {
    const s = this.search(searchId);
    return [...new Set(ids)].map((id) => {
      const f = s.pool.get(id);
      if (!f) throw new SearchError('One of these papers is not in this search. Search again.', 'refused');
      return f;
    });
  }

  /** Ends what is running; what was found stays and the search can go on. */
  stop(searchId: Id): void {
    const s = this.searches.get(searchId);
    if (!s) return;
    s.stop.abort();
    s.stop = new AbortController();
  }

  /** Forgets a search, and everything it found. */
  close(searchId: Id): void {
    this.stop(searchId);
    this.searches.delete(searchId);
  }

  /** What an agent named is gone with AI (READ-MODE-05). */
  closeAgents(): void {
    for (const s of [...this.searches.values()]) if (s.kind === 'agent') this.close(s.id);
  }

  closeAll(): void {
    for (const id of [...this.searches.keys()]) this.close(id);
    this.prepared.clear();
  }

  private view(s: Search): DiscoveryView {
    const { cut, far, below } = this.host.sizes();
    const seeds = s.seeds;
    const all = s.kind === 'around' || seeds.length ? s.pool.values() : s.came.map((id) => s.pool.get(id)!);
    const ranked = rank(all, seeds.filter((x) => !x.opened), this.host.year(), seeds.filter((x) => x.opened));
    // A search by words is ordered by how near each paper is to its words, whichever service it came from (Run 4 W3); what an agent
    // named keeps its order; around papers the rules order it.
    if (s.kind !== 'around') { const at = new Map((s.kind === 'words' && s.words ? byWords(s.came.map((id) => s.pool.get(id)!), s.words).map((f) => f.id) : s.came).map((id, i) => [id, i])); ranked.sort((a, b) => at.get(a.id)! - at.get(b.id)!); }
    const shown = new Map(all.map((f) => [f.id, f]));
    const order = ranked.map((r) => shown.get(r.id)!);
    const library = this.host.known(order);
    const fit = new Map(this.host.fit(order, library).map((x, place) => [x.id, { ...x, place }]));
    for (const f of all) if (!s.draw.has(f.id)) s.draw.set(f.id, this.host.random());
    const area = this.surveyOf(s);
    const byOpenAlex = new Map([...seeds.map((x) => x.found), ...all].flatMap((f): [string, Found][] => (f.openalex ? [[f.openalex.id, f]] : [])));
    return {
      searchId: s.id, kind: s.kind, unknown: s.unknown.map(({ workId: _id, ...u }) => u), cut, asked: { far, below }, full: s.pool.size >= MOST_FOUND,
      streams: s.streams.map(({ key, label, service, total, seen, more, problem, keyHelps, parts }) => ({ key, label, service: SERVICES[service].name, total, seen, more, ...(problem ? { problem } : {}), ...(keyHelps ? { keyHelps } : {}), ...(parts ? { parts } : {}) })),
      survey: area && {
        shared: area.shared.flatMap((x) => { const f = byOpenAlex.get(x.id); return f ? [{ id: f.id, title: f.record.title, by: x.by.length }] : []; }), waiting: area.shared.filter((x) => !byOpenAlex.has(x.id)).length,
        authors: area.authors.map(({ papers, ...x }) => ({ ...x, papers: papers.length })), venues: area.venues.map(({ papers, ...x }) => ({ ...x, papers: papers.length })),
      },
      named: s.named.map(({ it: _it, ...n }) => n),
      found: ranked.map((r, n): FoundView => {
        const f = shown.get(r.id)!;
        const { title, authors, year, venue, doi, arxiv: ax } = f.record;
        return {
          id: f.id, title, authors: authors.slice(0, 20), year, venue, doi: doi ?? null, arxiv: ax ?? null, citations: f.citations, open: f.open, copy: f.copy ? { url: f.copy.url, licence: f.copy.licence, ...(f.copy.pdf ? { pdf: { ...f.copy.pdf, by: SERVICES[f.copy.pdf.by].name } } : {}) } : null, topics: f.topics, retracted: f.retracted,
          from: f.from.map((x) => SERVICES[x].name), differs: f.differs.map((d) => ({ ...d, service: SERVICES[d.service].name })), score: s.kind === 'around' ? r.score : null, reasons: r.reasons.length || !s.why.has(f.id) ? r.reasons : [s.why.get(f.id)!], to: r.to, library: library[n]!, canOpen: !!f.openalex || (!!f.s2 && this.on('semanticscholar')),
          fit: { score: fit.get(f.id)!.score, reasons: fit.get(f.id)!.reasons, place: fit.get(f.id)!.place }, apart: apart(f, seeds), draw: s.draw.get(f.id)!,
        };
      }),
    };
  }
}
