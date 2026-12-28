// Discover against the real public services (Run 4 W3), outside `src` because it reaches them with Node's fetch rather than the
// application's network (the dependency rules keep every request of `src` in the gateway's hands), run on purpose by `node tools/live_discovery_check.mjs`. What goes: the
// words "citation graph visualization", and the arXiv identifier of one well-known public paper. No key is sent; a key can be
// given as RB_LIVE_OPENALEX_KEY or RB_LIVE_S2_KEY in the environment of this run and is never printed. Writes its report to RB_LIVE_OUT.
import type { DiscoveryView } from '@researchbase/domain/client';
import { notAPaper } from '@researchbase/domain/discovery/found';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { FetchLike } from '../src/net/gateway';
import { pdfjsPackageDir } from '../src/pdf/extract';
import { InProcessExtractor } from '../src/pdf/inProcess';
import { LocalCore } from '../src/service/localCore';
import type { SecretStore } from '../src/service/serverSession';
import { tempDir } from '../src/testing';

const kept = new Map<string, string>();
const secrets: SecretStore = { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, delete: async (k) => { kept.delete(k); } };
/** Hosts and answers only: what was asked is not printed. */
const log: { host: string; status: number; ms: number }[] = [];
const send: FetchLike = async (url, init) => {
  const t = performance.now();
  const r = await fetch(url, init as RequestInit);
  log.push({ host: new URL(url).host, status: r.status, ms: Math.round(performance.now() - t) });
  return r;
};
const streams = (v: DiscoveryView) => v.streams.map((s) => ({ service: s.service, label: s.label, seen: s.seen, total: s.total, problem: s.problem ?? null }));

it('Discover against the real services', async () => {
  const t = tempDir();
  const core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()), network: { fetch: send, files: send }, host: { secrets, openBrowser: async () => false } as never });
  try {
    await core.updateSettings({ discoveryProviders: { openalex: true, crossref: true, arxiv: true, semanticscholar: true, unpaywall: false, dblp: false } });
    if (process.env.RB_LIVE_OPENALEX_KEY) await core.setDiscoveryKey('openalex', process.env.RB_LIVE_OPENALEX_KEY);
    if (process.env.RB_LIVE_S2_KEY) await core.setDiscoveryKey('semanticscholar', process.env.RB_LIVE_S2_KEY);

    // 1. A search by words: every service at once, as the window asks them.
    const words = 'citation graph visualization';
    const p = core.previewDiscovery({ kind: 'words', words });
    if (!p.ok) throw new Error(p.reason);
    const began = performance.now();
    const first = await core.startDiscovery(p.id);
    const answered: Record<string, number> = {};
    let last = first;
    await Promise.all(first.streams.map(async (s) => { const v = await core.moreDiscovery(first.searchId, s.key); answered[s.service] = Math.round(performance.now() - began); last = v; }));
    const v = await core.seeDiscovery(first.searchId);
    const top = v.found.slice(0, 20);
    const withResults = v.streams.filter((s) => s.seen > 0).map((s) => s.service);
    const parts = top.filter((f) => notAPaper({ title: [f.title], type: '' }) || /supplement|^fig(ure)?\b/i.test(f.title));
    void last;

    // 2. Around a public paper with OpenAlex switched off: what Semantic Scholar gives.
    await core.updateSettings({ discoveryProviders: { openalex: false, crossref: true, arxiv: true, semanticscholar: true, unpaywall: false, dblp: false } });
    const plan = core.planReferences('a.bib', new TextEncoder().encode('@misc{v, title = {Attention Is All You Need}, year = 2017, eprint = {1706.03762}, archivePrefix = {arXiv}}'));
    await core.applyReferences(plan.planId, [], { projectId: null, collectionId: null });
    const work = core.getSnapshot().works[0]!.work;
    await core.updateWork(work.id, { status: 'published' } as never);
    const a = core.previewDiscovery({ kind: 'around', workIds: [work.id], relations: ['citing', 'same-author'] });
    let around: unknown = a.ok ? null : { refused: a.reason };
    if (a.ok) {
      const s = await core.startDiscovery(a.id);
      for (const x of s.streams) if (x.more && !x.problem) await core.moreDiscovery(s.searchId, x.key);
      const w = await core.seeDiscovery(s.searchId);
      around = { sent: a.identifiers.map((i) => i.value), unknown: w.unknown.map((u) => u.why), streams: streams(w), found: w.found.length, reasons: w.found.slice(0, 3).map((f) => f.reasons) };
    }

    const report = {
      at: new Date().toISOString(), keys: { openalex: !!process.env.RB_LIVE_OPENALEX_KEY, semanticscholar: !!process.env.RB_LIVE_S2_KEY },
      words: { firstAnswersMs: answered, servicesWithResults: withResults, streams: streams(v), first20: top.map((f) => `${f.title.slice(0, 90)} [${f.from.join(', ')}]`), partsAmongFirst20: parts.map((f) => f.title), budget: core.discoveryBudget() },
      around, requests: log,
    };
    // To the file the launcher names: the test runner holds back what a test prints.
    if (process.env.RB_LIVE_OUT) writeFileSync(process.env.RB_LIVE_OUT, JSON.stringify(report, null, 2));
    expect(JSON.stringify(report)).not.toMatch(new RegExp([process.env.RB_LIVE_OPENALEX_KEY, process.env.RB_LIVE_S2_KEY].filter(Boolean).join('|') || '^$'));
  } finally {
    core.close();
    t.cleanup();
  }
});
