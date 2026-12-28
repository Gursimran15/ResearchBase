import { gunzipSync, gzipSync } from 'node:zlib';
import { InProcessExtractor } from '../pdf/inProcess';
import { pdfjsPackageDir } from '../pdf/extract';
import { syntheticPdf, tempDir } from '../testing';
import { LocalCore } from './localCore';

let t: ReturnType<typeof tempDir>;
let core: LocalCore;
const open = async () => { core = await LocalCore.open({ dataDir: t.dir, extractor: new InProcessExtractor(pdfjsPackageDir()) }); };
beforeEach(async () => { t = tempDir(); await open(); });
afterEach(() => { core.close(); t.cleanup(); });

const NONE = { projectId: null, collectionId: null };
const ready = async () => { await core.whenTextReady(); await core.whenCitationsFound(); };
/** A paper with a PDF that names `refs`, one on each line of its list. */
const paper = async (title: string, refs: string[] | null, more: string[][] = []) => {
  const { workId } = await core.importPdf(syntheticPdf([[title, 'Some text.', ...(refs ? ['References', ...refs] : [])], ...more]), `${title}.pdf`, NONE);
  await core.whenTextReady();
  await core.updateWork(workId, { title });
  return workId;
};
/** A paper without a file. */
const entry = async (title: string, doi = '') => {
  const plan = core.planReferences('a.bib', new TextEncoder().encode(`@article{k${Math.random()}, title = {${title}}, author = {Ruiz, Ana}, year = 2020${doi && `, doi = {${doi}}`}}`));
  await core.applyReferences(plan.planId, [], NONE);
  return core.getSnapshot().works.find((w) => w.work.title === title)!.work.id;
};
/** Everything that is found between the papers that are there. */
const found = () => core.paperLinks(core.getSnapshot().works.map((w) => w.work.id), 'no');
const cites = async () => (await found()).edges.map((e) => [e.from, e.to]);
const ONE = 'Lattice Admission for Edge Caches';
const REF = `[1] A. Ruiz. ${ONE}. 2020.`;

describe('citations from the papers’ own reference lists (REQ-GRF-01, REQ-GRF-02)', () => {
  it('are found whichever paper comes first, with the page, and stay after a restart', async () => {
    const first = await paper('First Paper', null, [['References', REF, '[2] B. Lee. Second Thoughts on Edge Caches. 2021. doi:10.1234/two']]);
    const one = await entry(ONE);
    const two = await entry('Quite another title', '10.1234/two');
    await ready();
    const later = await paper('Later Paper', [REF]);
    await ready();
    expect(await cites()).toHaveLength(3);
    expect(await cites()).toEqual(expect.arrayContaining([[first, one], [first, two], [later, one]]));
    expect((await found()).edges.find((e) => e.from === first && e.to === two)).toEqual({
      id: `cites:${first}:${two}`, from: first, to: two, kind: 'cites', source: 'its own reference list', evidence: 'reference-matched', by: 'doi', page: 2,
    });
    const before = await found();
    core.close();
    await open();
    await core.whenCitationsFound();
    expect(await found()).toEqual(before);
  });

  it('say which papers have a list that was recognised: what the others cite is unknown', async () => {
    const a = await paper('First Paper', [REF]);
    await paper('Other Paper', null);
    await entry(ONE);
    await ready();
    expect((await found()).listed).toEqual([a]);
  });

  it('follow a title that is corrected, and an identifier that is added', async () => {
    const a = await paper('First Paper', [REF, 'doi:10.1234/two']);
    const one = await entry('A Wrong Title for It');
    await ready();
    expect(await cites()).toEqual([]);
    await core.updateWork(one, { title: ONE });
    await ready();
    expect(await cites()).toEqual([[a, one]]);
    await core.updateWork(one, { title: 'A Wrong Title for It' });
    await ready();
    expect(await cites()).toEqual([]);
    await core.updateWork(one, { doi: '10.1234/two' });
    await ready();
    expect(await cites()).toEqual([[a, one]]);
  });

  it('are not shown from or to a paper in Trash, and come back with it, also where a text was read meanwhile', async () => {
    const a = await paper('First Paper', [REF]);
    const one = await entry(ONE);
    await ready();
    await core.trashWorks([one]);
    expect(await cites()).toEqual([]);
    await ready();
    const { db } = (core as unknown as { personal: { db: import('../db/sqlite').Db } }).personal;
    expect(['citation', 'citable'].map((t) => db.prepare(`select count(*) n from ${t} where ${t === 'citation' ? 'to_work' : 'work_id'} = ?`).get(one))).toEqual([{ n: 0 }, { n: 0 }]);
    const b = await paper('Later Paper', [REF]);
    await ready();
    await core.restoreFromTrash(one);
    await ready();
    expect((await cites()).sort()).toEqual([[a, one], [b, one]].sort());
    await core.trashWorks([a]);
    expect(await cites()).toEqual([[b, one]]);
    expect((await found()).listed).toEqual([b]);
    await core.restoreFromTrash(a);
    expect(await cites()).toHaveLength(2);
  });

  it('go with a paper that is merged into another, and back when that is undone; none leads to the paper itself', async () => {
    const a = await paper('First Paper', [REF]);
    const one = await entry(ONE);
    const copy = await paper(`${ONE} `, ['[1] C. Cyd. First Paper on Synthetic Things. 2020.', REF]);
    await core.updateWork(a, { title: 'First Paper on Synthetic Things', year: 2020 });
    await ready();
    expect(await cites()).toContainEqual([copy, a]);
    expect((await cites()).every(([x, y]) => x !== y)).toBe(true);
    await core.mergeDuplicates(one, copy);
    await ready();
    expect((await cites()).sort()).toEqual([[a, one], [one, a]].sort());
    await core.restoreFromTrash(copy);
    await ready();
    expect(await cites()).toContainEqual([copy, a]);
    expect(await cites()).not.toContainEqual([one, a]);
  });

  it('lead to the kept paper where others cite the one that was merged into it, and to that one again when it is undone', async () => {
    const a = await paper('First Paper', [REF]);
    const one = await entry(ONE);
    const kept = await entry('The Same Work under Its Later Title');
    await ready();
    await core.mergeDuplicates(kept, one);
    const later = await paper('Later Paper', [REF]);
    await ready();
    expect((await cites()).sort()).toEqual([[a, kept], [later, kept]].sort());
    expect((await core.paperLinks([kept], 'no')).edges.map((e) => [e.from, e.to]).sort()).toEqual([[a, kept], [later, kept]].sort());
    core.close();
    await open();
    await ready();
    expect(await cites()).toHaveLength(2);
    await core.restoreFromTrash(one);
    await ready();
    expect((await cites()).sort()).toEqual([[a, one], [later, one]].sort());
  });

  it('follow a paper merged into one that is merged itself, and come back one merge at a time (review M39-12)', async () => {
    const a = await paper('First Paper', [REF]);
    const one = await entry(ONE);
    const [two, three] = [await entry('The Same Work under Its Later Title'), await entry('The Same Work in a Collected Volume')];
    await ready();
    const now = async () => { await ready(); return cites(); };
    await core.mergeDuplicates(two, one);
    await core.mergeDuplicates(three, two);
    expect(await now()).toEqual([[a, three]]);
    core.close();
    await open();
    expect(await now()).toEqual([[a, three]]);
    await core.restoreFromTrash(two);
    expect(await now()).toEqual([[a, two]]);
    await core.restoreFromTrash(one);
    expect(await now()).toEqual([[a, one]]);
  });

  it('an older library, or one read by an older rule, is looked through at the next start', async () => {
    const a = await paper('First Paper', [REF]);
    const one = await entry(ONE);
    await ready();
    const { db } = (core as unknown as { personal: { db: import('../db/sqlite').Db } }).personal;
    db.exec("delete from citation; delete from citable; update reference_list set rule = 0, folded = ''");
    core.close();
    await open();
    await ready();
    expect(await cites()).toEqual([[a, one]]);
  });

  it('a text that cannot be read again is unknown and stops nothing, and nothing is done where nothing is new (review M39-09)', async () => {
    const a = await paper('First Paper', [REF]);
    const one = await entry(ONE);
    await ready();
    const { db } = (core as unknown as { personal: { db: import('../db/sqlite').Db } }).personal;
    const { map } = db.prepare('select map from text_map').get() as { map: Uint8Array };
    expect(JSON.parse(gunzipSync(map).toString())).toHaveProperty('pages');
    const others = [await paper('Second Paper', [REF, 'doi:10.1234/new']), await paper('Third Paper', [REF, 'doi:10.1234/new'])];
    await ready();
    const seen: number[] = [];
    const stop = core.onDelta(() => seen.push(1));
    await core.whenCitationsFound();
    await core.updateWork(one, { venue: 'Elsewhere' });
    await core.whenCitationsFound();
    expect(seen).toHaveLength(1);
    stop();
    const of = core.getSnapshot().works.find((w) => w.work.id === a)!.versions[0]!.version.id;
    db.prepare('update text_map set map = ? where version_id = ?').run(gzipSync('{broken'), of);
    await core.updateWork(one, { title: `${ONE}!` });
    await core.whenCitationsFound();
    expect((await found()).listed.sort()).toEqual(others.sort());
    expect((await cites()).map((e) => e[0]).sort()).toEqual(others.sort());
    const late = await entry('Quite another title', '10.1234/new');
    await core.whenCitationsFound();
    expect((await core.paperLinks([late], 'no')).edges.map((e) => e.from).sort()).toEqual(others.sort());
    expect((await found()).looking).toBe(false);
  });

  it('around the papers asked about: what they cite and what cites them, not what others have between them', async () => {
    const a = await paper('First Paper', [REF]);
    const one = await entry(ONE);
    const b = await paper('Second Paper on Other Things', [REF, 'doi:10.1234/two']);
    const two = await entry('Quite another title', '10.1234/two');
    await ready();
    const of = async (...ids: string[]) => { const l = await core.paperLinks(ids, 'no'); return [l.edges.map((e) => [e.from, e.to]), l.listed]; };
    expect(await of(a)).toEqual([[[a, one]], [a]]);
    expect(await of(two)).toEqual([[[b, two]], []]);
    expect(await of('no-such-paper')).toEqual([[], []]);
    expect(await of()).toEqual([[], []]);
  });

  it('papers among those asked about that cite the same three are similar, only when asked for', async () => {
    const dois = ['10.1234/one', '10.1234/two', '10.1234/three'];
    for (const [i, d] of dois.entries()) await entry(`Cited ${i}`, d);
    const [a, b, c] = [await paper('Paper A', dois.map((d) => `doi:${d}`)), await paper('Paper B', dois.map((d) => `doi:${d}`)), await paper('Paper C', dois.map((d) => `doi:${d}`))];
    await ready();
    const similar = async (ids: string[], on: 'no' | 'among' | 'around' = 'among') => (await core.paperLinks(ids, on)).edges.filter((e) => e.kind === 'similar').map((e) => [e.from, e.to].sort());
    expect(await similar([a, b])).toEqual([[a, b].sort()]);
    expect(await similar([a, b, c])).toHaveLength(3);
    expect(await similar([a, b], 'no')).toEqual([]);
    expect(await similar([a])).toEqual([]);
    expect((await similar([a], 'around')).sort()).toEqual([[a, b].sort(), [a, c].sort()].sort());
  });

  it('the snapshot only says that something new was found', async () => {
    const rev = () => core.getSnapshot().citationsRev;
    await paper('First Paper', [REF]);
    await ready();
    const before = rev();
    await entry(ONE);
    await ready();
    expect(rev()).toBeGreaterThan(before);
    expect(core.getSnapshot()).not.toHaveProperty('edges');
  });

  it('says that lists are still being looked through, and tells the window when that has ended (review M39-08)', async () => {
    const a = await paper('First Paper', [REF]);
    await ready();
    const rev = core.getSnapshot().citationsRev;
    await core.updateWork(a, { title: 'First Paper, corrected' });
    expect((await core.paperLinks([a], 'no')).looking).toBe(true);
    await core.whenCitationsFound();
    expect((await core.paperLinks([a], 'no')).looking).toBe(false);
    expect(core.getSnapshot().citationsRev).not.toBe(rev);
  });

  it('a citation of a paper whose details come from its PDF says so until they are confirmed (review M39-04)', async () => {
    const real = await entry('The Data Set Itself', '10.1234/data');
    const { workId } = await core.importPdf(syntheticPdf([['A Data Set of Edge Caches', 'doi:10.1234/data']]), 'x.pdf', NONE);
    await core.whenTextReady();
    expect(core.getSnapshot().works.find((w) => w.work.id === workId)!.work).toMatchObject({ doi: '10.1234/data', metadataReview: 'pdf' });
    const a = await paper('First Paper', ['doi:10.1234/data']);
    await ready();
    const to = async () => (await core.paperLinks([a], 'no')).edges.map((e) => [e.to, e.unchecked]);
    expect((await to()).sort()).toEqual([[workId, true], [real, undefined]].sort());
    await core.updateWork(workId, { title: 'A Data Set of Edge Caches', doi: '' });
    await ready();
    expect(await to()).toEqual([[real, undefined]]);
  });
});
