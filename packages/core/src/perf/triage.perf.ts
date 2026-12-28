// What triage costs the core's one thread (READ-TRI-01): all papers of a library of 10,000, of which 2,000 were read and 300 have
// nuggets, each with a title of 13 words, an abstract of 150 and, in a second library of 2,000, a list of 30 references.
// `longest` is the longest stretch in which the core answered nothing else. Nothing is asked elsewhere. Not part of
// `npm test`; `npm run perf`. Prints JSON.
import { performance } from 'node:perf_hooks';
import { LocalCore } from '../service/localCore';
import { tempDir } from '../testing';
import { seedLargeLibrary } from './seed';

async function measure(n: number, read: number, o: { references?: number }) {
  const t = tempDir();
  const open = () => LocalCore.open({ dataDir: t.dir });
  let core = await open();
  const { works } = await seedLargeLibrary(core, n, 0, { ...(o.references ? { references: o.references } : { textMaps: false }), readerShare: 0, textChars: o.references ? 2_000 : 100, abstractWords: 150 });
  // The papers were put in beside the commands: they are seen after opening again.
  core.close();
  core = await open();
  expect(core.getSnapshot().works).toHaveLength(n);
  await core.setReadingStatus(works.slice(0, read), 'read');
  for (const workId of works.slice(0, 300)) await core.saveNugget({ workId, kind: 'claim', text: `${core.getSnapshot().works.find((w) => w.work.id === workId)!.work.abstract.split(' ').slice(0, 20).join(' ')}`, quote: '', pieceId: 'page-1', checked: true });
  if (o.references) { await core.paperLinks(works.slice(0, 1), 'no'); await core.whenCitationsFound(); }
  const time = async (ids: string[]) => {
    let [last, longest, on] = [performance.now(), 0, true];
    const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (on) setImmediate(tick); };
    setImmediate(tick);
    const at = performance.now();
    const v = await core.triage(ids);
    const ms = Math.round(performance.now() - at);
    on = false;
    tick();
    const with_ = (x: RegExp) => v.ranked.filter((r) => r.reasons.some((y) => x.test(y))).length;
    return { ms, longest: Math.round(longest), papers: v.ranked.length, words: with_(/^shares/), citations: with_(/^cite[sd]/), read: v.against.read };
  };
  const first = await time(works);
  const again = [await time(works), await time(works)];
  const programme = await time(works.slice(-300));
  const at = performance.now();
  await core.surveyLibrary(works.slice(0, 25));
  process.stdout.write(`${JSON.stringify({ papers: n, ...o, first, again, programme, surveyMs: Math.round(performance.now() - at) })}\n`);
  core.close();
  t.cleanup();
}

it('triage of a large library', () => measure(10_000, 2_000, {}));
it('triage where the papers have lists of references', () => measure(2_000, 500, { references: 30 }));
