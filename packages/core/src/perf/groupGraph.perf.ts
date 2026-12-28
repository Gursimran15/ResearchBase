// TC-PERF-01 for the graph of a group's papers (review M43-01): 3,000 papers, 1,000 of them with a text on this computer
// (60,000 characters, 40 references each). The group's list of papers is given, not read; that has its own line in ADR 0036.
// Not part of `npm test`; `npm run perf`. Prints JSON.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { GroupPaper } from '@researchbase/domain/groupLibrary';
import { LocalCore } from '../service/localCore';
import { transaction, type Db } from '../db/sqlite';
import { tempDir } from '../testing';
import { seedLargeLibrary } from './seed';

const [PAPERS, TEXTS] = [Number(process.env.RB_PERF_WORKS ?? 3_000), Number(process.env.RB_PERF_TEXTS ?? 1_000)];
const round = (n: number) => Math.round(n * 10) / 10;

it('the graph of a large group', async () => {
  const t = tempDir();
  let core = await LocalCore.open({ dataDir: t.dir });
  await seedLargeLibrary(core, TEXTS, 0, { references: 40, readerShare: 0, textChars: 60_000 });
  core.close();
  core = await LocalCore.open({ dataDir: t.dir });
  // Every own paper is one of the group's by an identifier that both have.
  const inner = core as unknown as { personal: { db: Db; records: { put: (type: string, data: object, o: { id: string; ownerId: string }) => void } }; identity: { memberId: string } };
  const seeded = core.getSnapshot().works.map((w) => w.work);
  transaction(inner.personal.db, () => { for (const [i, w] of seeded.entries()) inner.personal.records.put('work', { ...w, doi: `10.5555/own${i}` }, { id: w.id, ownerId: inner.identity.memberId }); });
  core.close();
  core = await LocalCore.open({ dataDir: t.dir });
  await core.whenCitationsFound();
  const own = core.getSnapshot().works.map((w) => w.work);
  let papers: GroupPaper[] = Array.from({ length: PAPERS }, (_, i): GroupPaper => {
    const w = own[i];
    return { id: `g${i}`, title: w?.title ?? `Paper ${i} of another topic ${i % 89}`, authors: w?.authors ?? [{ given: 'Ana', family: 'Ruiz' }], year: w?.year ?? 2000, venue: '', citationKey: `k${i}`, entryType: 'article', status: 'published', doi: w?.doi ?? `10.5555/g${i}`, places: [], unsent: false } as GroupPaper;
  });
  Object.assign(core, { group: async (f: (g: object) => unknown) => f({ library: () => ({ papers, memberId: 'm' }), paperIds: () => papers.map((p) => p.id) }) });
  const measured = async (act: () => Promise<{ edges: unknown[]; listed: unknown[] }>) => {
    const delay = monitorEventLoopDelay({ resolution: 1 });
    delay.enable();
    await new Promise((r) => setTimeout(r, 20));
    const at = performance.now();
    const r = await act();
    const ms = performance.now() - at;
    await new Promise((x) => setTimeout(x, 20));
    delay.disable();
    return { ms: round(ms), waitP99Ms: round(delay.percentile(99) / 1e6), waitMaxMs: round(delay.max / 1e6), links: r.edges.length, listed: r.listed.length };
  };
  const ask = (similar = false) => core.groupLinks('ws', similar);
  const changed = (n: number) => { papers = papers.map((p, i) => (i === n ? { ...p, title: `${p.title} corrected` } : { ...p })); };
  const out: Record<string, unknown> = { PAPERS, TEXTS, first: await measured(() => ask()), again: await measured(() => ask()) };
  changed(5);
  out.oneTitleCorrected = await measured(() => ask());
  changed(7);
  out.threeAtOnce = await measured(async () => { const all = [ask()]; changed(8); all.push(ask()); changed(9); all.push(ask()); const r = await Promise.allSettled(all); // The earlier ones are ended by the later.
    const last = r.at(-1)!;
    if (last.status === 'rejected') throw last.reason;
    return last.value; });
  out.similar = await measured(() => ask(true));
  expect([own.length, (out.first as { listed: number }).listed]).toEqual([TEXTS, TEXTS]);
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
  core.close();
  t.cleanup();
});
