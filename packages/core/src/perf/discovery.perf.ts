// What a step of a search costs the core's one thread (TC-GRF-04): up to 1,000 papers found, compared each time with a
// library of 10,000, of which 2,000 were read, all with abstracts of 150 words. Services are stand-ins that answer at once. Not part of `npm test`; `npm run perf`. Prints JSON.
import { performance } from 'node:perf_hooks';
import { LocalCore } from '../service/localCore';
import { tempDir } from '../testing';
import { seedLargeLibrary, seedWord } from './seed';

const W = (n: number) => `https://openalex.org/W${n}`;
const work = (n: number) => ({
  id: W(n), doi: `https://doi.org/10.5555/w${n}`, ids: {}, title: `Paper ${n * 7} on topic ${(n * 7) % 97}`, publication_year: 2015, type: 'article', cited_by_count: n, referenced_works: Array.from({ length: 40 }, (_, i) => W((n + i) % 3_000 + 1)),
  authorships: Array.from({ length: 5 }, (_, i) => ({ author: { id: `https://openalex.org/A${n + i}`, display_name: `Ada Author${n + i}`, type: 'human' } })), primary_location: { source: { display_name: 'Journal of Tests' } }, open_access: { is_oa: false },
  topics: [{ display_name: `Topic ${n % 9}` }], abstract_inverted_index: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [seedWord(Math.floor(((n * 31 + i * 17) % 400) ** 1.5)), [i]])), is_retracted: false,
});

it('steps of a search in a large library', async () => {
  const t = tempDir();
  const fetch = async (url: string) => {
    const u = new URL(url);
    if (u.pathname !== '/works') return new Response(JSON.stringify(work(1)));
    const page = Number(u.searchParams.get('page'));
    return new Response(JSON.stringify({ meta: { count: 5_000 }, results: Array.from({ length: 50 }, (_, i) => work(page * 50 + i)) }));
  };
  const open = () => LocalCore.open({ dataDir: t.dir, network: { fetch }, pacing: { now: () => Date.now(), sleep: async () => {} } });
  let core = await open();
  const { works } = await seedLargeLibrary(core, 10_000, 0, { textMaps: false, readerShare: 0, textChars: 100, abstractWords: 150 });
  // The papers were put in beside the commands: they are seen after opening again.
  core.close();
  core = await open();
  expect(core.getSnapshot().works).toHaveLength(10_000);
  await core.updateWork(works[0]!, { doi: '10.5555/w1' });
  await core.setReadingStatus(works.slice(0, 2_000), 'read');
  const p = core.previewDiscovery({ kind: 'around', workIds: [works[0]!], relations: ['citing'] });
  if (!p.ok) throw new Error(p.reason);
  let v = await core.startDiscovery(p.id);
  const ms: number[] = [];
  while (!v.full) { const at = performance.now(); v = await core.moreDiscovery(v.searchId, 'citing'); ms.push(Math.round(performance.now() - at)); }
  process.stdout.write(`${JSON.stringify({ works: works.length, found: v.found.length, perhapsInLibrary: v.found.filter((f) => f.library.length).length, stepMs: ms, answerMb: Math.round(JSON.stringify(v).length / 1e4) / 100 })}\n`);
  core.close();
  t.cleanup();
});
