// Completing papers from scholarly services (U-11, REQ-LIB-11, D-108). What would be sent is shown first; only what the
// person ticked goes, and each paper is asked about anew right before. What comes back is kept in memory until it is
// taken over in the table of details; nothing changes a paper here.
import { arxivAtomToList, type Identifier, type LookupResult } from '@researchbase/domain/biblio/identifiers';
import type { BibRecord } from '@researchbase/domain/biblio/interchange';
import { crossref, crossrefList, openAlex, openAlexList, arxiv, arxivList, type Found, type Service } from '@researchbase/domain/discovery/found';
import {
  doubtsAbout, doubtsAboutIdentifier, otherVersion, ownIdentifier, searchable, theSure,
  type CompletionAnswer, type CompletionAsk, type CompletionFound, type CompletionPreview, type CompletionSource, type CompletionView,
} from '@researchbase/domain/library/complete';
import type { Id, Work } from '@researchbase/domain/types';
import { LookupError } from '../adapters/identifierLookup';
import { SearchError } from '../adapters/scholarly';

export interface CompletionHost {
  /** Whether identifiers may be looked up, and which services may be searched. */
  identifiers(): boolean;
  services(): Service[];
  /** A paper, and why nothing of it may go; `open`: a person said that it is public. */
  paper(id: Id): { work: Work; kept: string | null; open: boolean } | null;
  /** The text of its first pages, or ''. */
  front(id: Id): string;
  lookUp(id: Identifier, signal: AbortSignal): Promise<LookupResult>;
  /** What arXiv answers about several identifiers asked at once. */
  atArxiv(ids: readonly string[], signal: AbortSignal): Promise<string>;
  ask(service: Service, url: string, signal: AbortSignal): Promise<unknown>;
  newId(): Id;
  /** What was kept when the program last ran, and keeping what is found now; null as `found`: it was not wanted. */
  saved(): Answered[];
  save(a: Answered): void;
}

/** What a paper's identifier or title brought. It is kept, so that nothing is asked twice and a restart loses nothing (M52-06). */
export interface Answered { workId: Id; value: string; found: CompletionFound | null }

/** Semantic Scholar completes no paper: what it answers is not written into the library (ADR 0048). */
const NAME: Record<Exclude<Service, 'semanticscholar'>, CompletionSource> = { crossref: 'Crossref', openalex: 'OpenAlex', arxiv: 'arXiv' };
/** So many arXiv identifiers go in one question. */
const MANY = 50;
const SHOWN = 4;
/** After so many failures one after the other a service is not asked again in this run. */
const ENOUGH = 3;
const KEEP = 5_000;

export class Completion {
  private readonly prepared = new Map<Id, CompletionAsk[]>();
  private queue: CompletionAsk[] = [];
  private readonly found = new Map<Id, CompletionFound>();
  private done = 0;
  private total = 0;
  private running = false;
  private stopper = new AbortController();
  /** Resolves when nothing is under way; for tests and for closing. */
  idle: Promise<void> = Promise.resolve();

  /** The value each paper was asked about, where an answer came. */
  private readonly answered = new Map<Id, string>();

  constructor(private readonly host: CompletionHost) {
    for (const a of host.saved()) {
      this.answered.set(a.workId, a.value);
      const work = a.found && host.paper(a.workId)?.work;
      if (a.found && work && (a.found.how === 'title' ? work.title : ownIdentifier(work)?.value) === a.value) this.found.set(a.workId, a.found);
    }
  }

  /** What would be sent of each paper, and to whom. Nothing is sent. `titles`: by title, also where there is an identifier. */
  prepare(workIds: readonly Id[], titles: boolean): CompletionPreview {
    const asks: CompletionAsk[] = [];
    const withheld: CompletionPreview['withheld'] = [];
    for (const workId of new Set(workIds)) {
      const a = this.askFor(workId, titles);
      if (!a) continue;
      if ('why' in a) withheld.push({ workId, ...a }); else asks.push(a);
    }
    const id = this.host.newId();
    this.prepared.set(id, asks);
    for (const old of this.prepared.keys()) if (this.prepared.size > 5) this.prepared.delete(old);
    return { id, asks, withheld };
  }

  private askFor(workId: Id, titles: boolean): CompletionAsk | { title: string; why: string } | null {
    const p = this.host.paper(workId);
    if (!p) return null;
    const title = p.work.title || 'Untitled paper';
    if (p.kept) return { title, why: p.kept };
    const id = titles ? null : ownIdentifier(p.work);
    if (id) return this.host.identifiers() ? { workId, title, how: id.kind, value: id.value, to: id.kind === 'doi' ? ['Crossref', 'doi.org'] : ['arXiv'], ticked: true } : { title, why: 'looking up identifiers is turned off in Settings › Discovery services' };
    const on = this.host.services();
    const to = (['crossref', 'openalex', ...(on.includes('openalex') ? [] : ['arxiv' as const])] as (keyof typeof NAME)[]).filter((s) => on.includes(s));
    if (!to.length) return { title, why: 'every service is turned off in Settings › Discovery services' };
    if (p.work.metadataReview === 'file-name') return { title, why: 'its title is only the name of the file' };
    if (!searchable(p.work.title)) return { title, why: 'its title is too short to be searched for' };
    return { workId, title, how: 'title', value: p.work.title, to: to.map((s) => NAME[s]), ticked: p.open };
  }

  /** Sends what was shown, for the papers that are ticked. It runs on; `view` says how far it is. */
  start(preparedId: Id, workIds: readonly Id[]): CompletionView {
    const asks = this.prepared.get(preparedId);
    if (!asks) throw new SearchError('This was started already. Look at the list again.', 'refused');
    this.prepared.delete(preparedId);
    const ticked = new Set(workIds);
    this.add(asks.filter((a) => ticked.has(a.workId)));
    return this.view();
  }

  /** Looks up the identifiers of new papers, where the person allowed it once and for all (D-94). Never a title. */
  auto(workIds: readonly Id[]): void {
    this.add(workIds.flatMap((id) => { const a = this.askFor(id, false); return a && !('why' in a) && a.how !== 'title' && this.answered.get(id) !== a.value ? [a] : []; }));
  }

  private add(asks: CompletionAsk[]): void {
    const waiting = new Set(this.queue.map((a) => a.workId));
    const more = asks.filter((a) => !waiting.has(a.workId));
    if (!more.length) return;
    if (!this.running) { this.done = 0; this.total = 0; this.stopper = new AbortController(); }
    for (const a of more) this.found.delete(a.workId);
    this.queue.push(...more);
    this.total += more.length;
    if (this.running) return;
    this.running = true;
    const { stopper, idle: before } = this;
    const now = this.run(stopper.signal).finally(() => { if (this.stopper === stopper) this.running = false; });
    // One that was stopped may still wait for its last answer, which it throws away.
    this.idle = Promise.all([now, before.catch(() => undefined)]).then(() => undefined);
  }

  view(): CompletionView { return { running: this.running, done: this.done, total: this.total, found: [...this.found.values()] }; }

  /** What was found for these papers is taken over, or is not wanted. */
  forget(workIds: readonly Id[]): void {
    for (const id of workIds) {
      const value = this.answered.get(id);
      if (this.found.delete(id) && value !== undefined) this.host.save({ workId: id, value, found: null });
    }
  }

  /** The papers were deleted for good; what was kept of them is deleted with them. */
  erased(workIds: readonly Id[]): void { for (const id of workIds) { this.found.delete(id); this.answered.delete(id); } }

  stop(): void {
    this.total = this.done;
    this.queue = [];
    this.stopper.abort();
    // What is started next does not wait for a service that never answers (M52-05).
    this.running = false;
  }

  private put(f: CompletionFound, value: string): void {
    this.done++;
    this.found.set(f.workId, f);
    // What did not come is asked for again another time.
    if (f.state === 'found' || f.state === 'nothing') { this.answered.set(f.workId, value); this.host.save({ workId: f.workId, value, found: f }); }
    for (const old of this.found.keys()) if (this.found.size > KEEP) this.found.delete(old);
  }

  private async run(signal: AbortSignal): Promise<void> {
    const failures = new Map<string, number>();
    while (this.queue.length && !signal.aborted) {
      // What can be asked about together goes first: arXiv allows one question in three seconds.
      const ax = this.queue.filter((a) => a.how === 'arxiv').slice(0, MANY);
      const now = ax.length ? ax : [this.queue[0]!];
      this.queue = this.queue.filter((a) => !now.includes(a));
      // A rule, a title or an identifier may have changed since it was shown.
      const asks = now.filter((a) => {
        const p = this.host.paper(a.workId);
        const own = p && ownIdentifier(p.work);
        const changed = !p ? 'it is not in your library any more' : p.kept ?? ((a.how === 'title' ? p.work.title !== a.value : own?.value !== a.value || !this.host.identifiers()) ? 'its details or your settings have changed since you saw the list' : null);
        if (changed) this.put({ workId: a.workId, how: a.how, state: 'kept', message: `Not looked up: ${changed}.`, answers: [] }, a.value);
        return !changed;
      });
      if (!asks.length) continue;
      const to = asks[0]!.to.join();
      if ((failures.get(to) ?? 0) >= ENOUGH) {
        for (const a of asks) this.put({ workId: a.workId, how: a.how, state: 'failed', message: `${a.to[0]} did not answer several times. Look it up again later.`, answers: [] }, a.value);
        continue;
      }
      try {
        const out = asks[0]!.how === 'arxiv' ? await this.atArxiv(asks, signal) : [asks[0]!.how === 'doi' ? await this.atCrossref(asks[0]!, signal) : await this.byTitle(asks[0]!, signal)];
        if (signal.aborted) return;
        for (const f of out) this.put(f, asks.find((a) => a.workId === f.workId)!.value);
        failures.delete(to);
      } catch (e) {
        if (signal.aborted) return;
        if (!(e instanceof SearchError) && !(e instanceof LookupError)) throw e;
        failures.set(to, (failures.get(to) ?? 0) + 1);
        for (const a of asks) this.put({ workId: a.workId, how: a.how, state: 'failed', message: e.message, answers: [] }, a.value);
      }
    }
  }

  private readonly nothing = (a: CompletionAsk, message: string): CompletionFound => ({ workId: a.workId, how: a.how, state: 'nothing', message, answers: [] });

  private answer(source: CompletionSource, record: BibRecord, more: { openalex?: string; retracted?: boolean; doubts: string[]; version?: string | null }): CompletionAnswer {
    return { source, record, ...(more.openalex ? { openalex: more.openalex } : {}), ...(more.version ? { version: more.version } : {}), retracted: more.retracted ?? false, doubts: more.doubts, sure: !more.doubts.length };
  }
  private byIdentifier(a: CompletionAsk, source: CompletionSource, record: BibRecord): CompletionFound {
    const work = this.host.paper(a.workId)?.work;
    if (!work) return this.nothing(a, 'It is not in your library any more.');
    return { workId: a.workId, how: a.how, state: 'found', message: '', answers: [this.answer(source, record, { doubts: doubtsAboutIdentifier(work, record, this.host.front(a.workId)) })] };
  }

  private async atCrossref(a: CompletionAsk, signal: AbortSignal): Promise<CompletionFound> {
    try {
      const r = await this.host.lookUp({ kind: 'doi', value: a.value }, signal);
      return r.record ? this.byIdentifier(a, 'Crossref', r.record) : this.nothing(a, r.problem ?? 'Crossref gave no usable record. Check the identifier, or fill in the details by hand.');
    } catch (e) {
      if (e instanceof LookupError && (e.reason === 'not-found' || e.reason === 'bad-answer')) return this.nothing(a, e.message);
      throw e;
    }
  }

  private async atArxiv(asks: readonly CompletionAsk[], signal: AbortSignal): Promise<CompletionFound[]> {
    let got: ReturnType<typeof arxivAtomToList>;
    try {
      got = arxivAtomToList(await this.host.atArxiv(asks.map((a) => a.value), signal), MANY);
    } catch (e) {
      if (!(e instanceof LookupError) || e.reason !== 'not-found') throw e;
      got = { records: [], total: null, problem: e.message };
    }
    // One identifier that arXiv cannot read spoils the whole answer: then each is asked by itself.
    if (got.problem && asks.length > 1) {
      const out: CompletionFound[] = [];
      for (const a of asks) { if (signal.aborted) break; out.push(...(await this.atArxiv([a], signal))); }
      return out;
    }
    const by = new Map(got.records.map((r) => [r.arxiv, r]));
    return asks.map((a) => { const r = by.get(a.value); return r ? this.byIdentifier(a, 'arXiv', r) : this.nothing(a, `arXiv has no paper ${a.value}.`); });
  }

  /** Crossref first; OpenAlex, which gives few searches a day to one without a key, only where that brought nothing sure. */
  private async byTitle(a: CompletionAsk, signal: AbortSignal): Promise<CompletionFound> {
    const answers: CompletionAnswer[] = [];
    const troubles: SearchError[] = [];
    const answered: string[] = [];
    const on = this.host.services();
    for (const service of (Object.keys(NAME) as (keyof typeof NAME)[]).sort((x, y) => a.to.indexOf(NAME[x]) - a.to.indexOf(NAME[y])).filter((s) => a.to.includes(NAME[s]) && on.includes(s))) {
      let found: Found[];
      try {
        const v = await this.host.ask(service, service === 'crossref' ? crossref.title(a.value) : service === 'openalex' ? openAlex.title(a.value) : arxiv.words(a.value, 1), signal);
        const step = service === 'crossref' ? crossrefList(v) : service === 'openalex' ? openAlexList(v) : arxivList(String(v));
        if (!step) throw new SearchError(`${NAME[service]} answered in a form ResearchBase cannot read. Try again later.`, 'bad-answer');
        found = step.found;
      } catch (e) {
        if (!(e instanceof SearchError) || signal.aborted) throw e;
        troubles.push(e);
        continue;
      }
      answered.push(NAME[service]);
      const work = this.host.paper(a.workId)?.work;
      if (!work) return this.nothing(a, 'It is not in your library any more.');
      const front = this.host.front(a.workId);
      for (const f of found) {
        const doubts = doubtsAbout(work, f.record, front);
        if (doubts) answers.push(this.answer(NAME[service], f.record, { doubts, version: otherVersion(work, f.record), retracted: f.retracted, ...(f.openalex ? { openalex: f.openalex.id } : {}) }));
      }
      if (theSure(answers)) break;
    }
    // A failure only where no service answered: one that answered with nothing is an answer (review M53-A-11), and
    // the others are asked on at the next paper.
    if (!answers.length && !answered.length && troubles.length) throw troubles[0]!;
    if (!answers.length) {
      const known = `${answered.join(' and ')} ${answered.length > 1 ? 'know' : 'knows'} no paper with this title.`;
      return this.nothing(a, troubles.length ? `${known} ${troubles.map((t) => t.message).join(' ')}` : known);
    }
    return { workId: a.workId, how: 'title', state: 'found', message: '', answers: answers.sort((x, y) => x.doubts.length - y.doubts.length).slice(0, SHOWN) };
  }
}
