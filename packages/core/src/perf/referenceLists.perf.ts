// Reference lists that are very long, and texts that arrive one after the other (review M39-05, M39-10): how long the
// core's one thread is held. 10,000 papers. Not part of `npm test`; `npm run perf`. Prints JSON.
import { gzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import type { CitableWork } from '@researchbase/domain/graph/references';
import type { Work } from '@researchbase/domain/types';
import type { Db } from '../db/sqlite';
import { uuidv7 } from '../ids';
import { Citations } from '../service/citations';
import { LocalCore } from '../service/localCore';
import { tempDir } from '../testing';
import { seedLargeLibrary, seedTextMap, seedWord } from './seed';

const round = (n: number) => Math.round(n * 10) / 10;

it('long reference lists, and texts that arrive one by one', async () => {
  const t = tempDir();
  let core = await LocalCore.open({ dataDir: t.dir });
  await seedLargeLibrary(core, 10_000, 0, { textMaps: false, readerShare: 0, textChars: 100 });
  // The papers were put in beside the commands: they are seen after opening again.
  core.close();
  core = await LocalCore.open({ dataDir: t.dir });
  const db = (core as unknown as { personal: { db: Db } }).personal.db;
  const works: CitableWork[] = core.getSnapshot().works.map((w) => w.work as Work);
  expect(works).toHaveLength(10_000);
  const citations = new Citations(db);
  const put = db.prepare('insert into text_map(version_id, file_hash, extractor, page_count, map, created_at) values (?, ?, ?, ?, ?, ?)');
  const arrives = (text: string, pages: number) => {
    const id = uuidv7();
    const map = seedTextMap(text, pages);
    // The heading has a line of its own, on the first page.
    map.pages[0]!.text = `References\n${map.pages[0]!.text}`;
    put.run(id, 'x'.repeat(64), '{}', pages, gzipSync(JSON.stringify(map)), '2026-01-01T00:00:00.000Z');
    citations.textRead(id);
  };
  /** Every step until nothing is left; the longest of them is how long other work waits. */
  const steps = (list: readonly CitableWork[]) => {
    let [n, longest, whole] = [0, 0, 0];
    for (let more = true; more; n++) { const at = performance.now(); more = citations.step(list); const ms = performance.now() - at; whole += ms; longest = Math.max(longest, ms); }
    return { steps: n, wholeMs: round(whole), longestMs: round(longest) };
  };
  const entries = (chars: number) => { const out: string[] = []; for (let i = 0, n = 0; n < chars; i++) { const e = `[${i}] Ruiz, A. ${seedWord(i % 999)} ${seedWord(i % 777)}. Paper ${i % 20_000} on topic ${i % 97}. ${1990 + (i % 35)}.`; out.push(e); n += e.length + 1; } return out.join(' ').slice(0, chars); };
  const out: Record<string, unknown> = { works: works.length, firstPass: steps(works) };
  for (const [name, chars, pages] of [['usual 8,000', 8_000, 3], ['longest that is read, 390,000', 390_000, 130], ['a book, 2,000,000', 2_000_000, 600], ['the most a file may have, 30,000,000', 30_000_000, 5_000]] as const) {
    arrives(entries(chars), pages);
    const before = process.resourceUsage().maxRSS;
    const r = steps(works);
    const kept = db.prepare('select recognised, length(folded) n, (select count(*) from citation c where c.version_id = reference_list.version_id) cited from reference_list order by rowid desc limit 1').get();
    out[name] = { ...r, ...(kept as object), peakGrewMb: round((process.resourceUsage().maxRSS - before) / 1024) };
  }
  // An import: each text comes with a paper, so that the list of papers is another one each time.
  let list: CitableWork[] = works;
  const each: number[] = [];
  for (let i = 0; i < 200; i++) {
    list = [...list, { id: uuidv7(), title: `Paper ${20_000 + i} on topic ${i % 97}`, authors: [{ given: 'A', family: 'Ruiz' }], year: 2000 }];
    arrives(entries(8_000), 3);
    each.push(steps(list).longestMs);
  }
  each.sort((a, b) => a - b);
  out.importOf200 = { medianLongestMs: each[100], p95Ms: each[190], worstMs: each.at(-1) };
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
  core.close();
  t.cleanup();
});
