// TC-PERF-01, core side: citations from the reference lists of a large library (service/citations.ts). 10,000 papers
// with 40 references each, ten of them papers of the library. Not part of `npm test`; `npm run perf`. Prints JSON.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { LocalCore } from '../service/localCore';
import { tempDir } from '../testing';
import { seedLargeLibrary } from './seed';

const N_WORKS = Number(process.env.RB_PERF_WORKS ?? 10_000);
const round = (n: number) => Math.round(n * 10) / 10;

it('citations of a large library', async () => {
  const t = tempDir();
  let core = await LocalCore.open({ dataDir: t.dir });
  const { works } = await seedLargeLibrary(core, N_WORKS, 0, { references: 40, readerShare: 0 });
  core.close();
  core = await LocalCore.open({ dataDir: t.dir });
  /** How long it takes until all is found, and how long other work has to wait for it meanwhile. */
  const measured = async (act: () => Promise<unknown> | void) => {
    const own0 = performance.now();
    await act();
    const actMs = performance.now() - own0;
    const delay = monitorEventLoopDelay({ resolution: 1 });
    delay.enable();
    const at = performance.now();
    await core.whenCitationsFound();
    const ms = performance.now() - at;
    delay.disable();
    return { actMs: round(actMs), untilFoundMs: round(ms), waitP50Ms: round(delay.percentile(50) / 1e6), waitP99Ms: round(delay.percentile(99) / 1e6), waitMaxMs: round(delay.max / 1e6), rev: core.getSnapshot().citationsRev };
  };
  const { db } = (core as unknown as { personal: { db: import('../db/sqlite').Db } }).personal;
  const size = () => (db.prepare('select sum(length(folded)) n from reference_list').get() as { n: number }).n;
  const out: Record<string, unknown> = { works: N_WORKS, wholeLibrary: await measured(() => undefined), keptListsMb: round(size() / 1e6) };
  out.oneTitleCorrected = await measured(() => core.updateWork(works[5]!, { title: 'Paper 77 on another topic' }));
  out.oneDetailThatChangesNothing = await measured(() => core.updateWork(works[6]!, { venue: 'Elsewhere' }));
  out.hundredTitlesNew = await measured(async () => {
    const plan = core.planReferences('a.bib', new TextEncoder().encode(Array.from({ length: 100 }, (_, i) => `@article{n${i}, title = {Paper ${N_WORKS + i * 100 + 1} on topic ${(N_WORKS + i * 100 + 1) % 97}}, author = {Ruiz, Ana}, year = ${1990 + ((N_WORKS + i * 100 + 1) % 35)}}`).join('\n')));
    await core.applyReferences(plan.planId, [], { projectId: null, collectionId: null });
  });
  const asking = async (n: number, similar: 'no' | 'among' | 'around') => {
    const from = performance.now();
    const l = await core.paperLinks(works.slice(0, n), similar);
    return { ms: round(performance.now() - from), links: l.edges.length };
  };
  out.ask = { one: await asking(1, 'around'), three_hundred: await asking(300, 'among'), two_thousand: await asking(2_000, 'among'), all: await asking(works.length, 'no'), allSimilar: await asking(works.length, 'among') };
  core.close();
  const at = performance.now();
  core = await LocalCore.open({ dataDir: t.dir });
  core.getSnapshot();
  out.openAgainMs = round(performance.now() - at);
  out.nothingNewAfterOpening = await measured(() => undefined);
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
  core.close();
  t.cleanup();
});
