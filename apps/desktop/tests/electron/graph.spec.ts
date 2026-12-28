/// <reference types="node" />
// The paper graph on the real core, without a network (TC-GRF-01; REQ-GRF-01, 02, 07, 09, 10). Papers are synthetic.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import path from 'node:path';
import { launch, removeDir, tempData } from './launch';
import { syntheticPdf } from '../../../../packages/core/src/testing';

let dataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  dataDir = tempData();
  ({ app, page } = await launch(dataDir));
  await page.getByRole('button', { name: /use .*on this computer|local/i }).first().click();
});
test.afterEach(async () => {
  await app?.close().catch((e: Error) => console.log(`[afterEach] app.close failed: ${e.message}`));
  removeDir(dataDir);
});

type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: { message: string } }> } };
const call = <T>(m: string, a: unknown[] = []) => page.evaluate(async ([mm, aa]) => {
  const r = await (globalThis as unknown as Rb).rb.call(mm as string, (aa as unknown[]).map((x) => (x && typeof x === 'object' && 'bytes' in x ? new Uint8Array(x.bytes as number[]) : x)));
  if (!r.ok) throw new Error(`${mm as string}: ${r.error?.message}`);
  return r.value;
}, [m, a] as const) as Promise<T>;
interface Snap { workspaces: { id: string }[]; works: { work: { id: string }; versions: { version: { id: string; text?: { state: string } } }[] }[] }
const picture = async (name: string) => { if (process.env.RB_TEST_PICTURES) await page.screenshot({ path: path.join(process.env.RB_TEST_PICTURES, `${name}.png`) }); };
const node = (id: string) => page.locator(`[data-node-id="${id}"]`);
const edges = (kind: string) => page.locator(`[data-edge-kind="${kind}"]`);

async function paper(title: string, o: { projectId: string | null; collectionId: string | null }, details: object, references: string[]): Promise<string> {
  const pages = [[title, 'Abstract', `We study ${title}.`, '1 Introduction', 'Memory is slow.'], ['2 Method', 'It was measured.', ...(references.length ? ['References', ...references] : [])]];
  const { workId } = await call<{ workId: string }>('importPdf', [{ bytes: [...syntheticPdf(pages)] }, `${title}.pdf`, o]);
  await expect.poll(async () => (await call<Snap>('getSnapshot')).works.find((w) => w.work.id === workId)?.versions[0]?.version.text?.state).toBe('ready');
  await call('updateWork', [workId, { title, ...details }]);
  return workId;
}

test('a project’s papers, what they cite in each other, and what the reader linked, offline (TC-GRF-01)', async () => {
  const ws = (await call<Snap>('getSnapshot')).workspaces[0]!.id;
  const project = await call<string>('createProject', [{ workspaceId: ws, name: 'Caches', description: '', visibility: 'private' }]);
  const folder = await call<string>('createCollection', [project, null, 'Sieves']);
  const here = { projectId: project, collectionId: null };
  const old = await paper('Caches That Learn Slowly', { projectId: project, collectionId: folder }, { doi: '10.1234/old', year: 2001, venue: 'Journal of Sieves', authors: [{ given: 'Ada', family: 'Ruiz' }] }, []);
  const citing = await paper('A Faster Cache', here, { year: 2020, venue: 'Proc. Memory', authors: [{ given: 'Ben', family: 'Lee' }] }, ['[1] Ruiz, A. Caches That Learn Slowly. doi:10.1234/old', '[2] Moss, C. Another Work Nobody Has Here. 1999.']);
  const outside = await paper('Elsewhere in the Library', { projectId: null, collectionId: null }, { year: 2022 }, ['[1] Ruiz, A. 10.1234/old']);
  const nugget = await call<string>('saveNugget', [{ workId: citing, kind: 'claim', text: 'It was measured', quote: 'It was measured.', pieceId: 'page-2', checked: true }]);
  await call('saveLink', [{ nuggetId: nugget, target: { kind: 'work', id: old }, relation: 'extends', there: 'Memory is slow.', remark: '' }]);

  await page.getByRole('navigation').getByRole('button', { name: /^Projects/ }).click();
  await page.getByRole('main').getByText('Caches', { exact: true }).click();
  await page.getByRole('tab', { name: /^Graph/ }).click();
  // Two papers of the project cite or are cited; the third stands there as a neighbour from the library.
  await expect(edges('cites')).toHaveCount(2);
  await expect(edges('researcher')).toHaveCount(1);
  await expect(node(outside)).toHaveAttribute('data-node-kind', 'library');
  await expect(node(citing)).toHaveAttribute('data-node-kind', 'scope');
  await expect(page.getByText(/What one of these papers cites is not known/)).toBeVisible();
  // The small drawings of the legend keep their size, and each paper of the project can be clicked.
  expect((await page.locator('.graph-legend svg').first().boundingBox())!.width).toBeLessThan(40);
  for (const id of [old, citing]) await node(id).click({ trial: true });
  await picture('graph-network');

  const layout = page.getByRole('combobox', { name: 'Layout' });
  for (const [value, says] of [['timeline', '2001'], ['radial', '1 link away'], ['topics', /no topic/], ['authors', /Ruiz \(1\)/], ['lineage', '1 step on']] as const) {
    await layout.selectOption(value);
    await expect(page.locator('.graph-svg').getByText(says).first()).toBeVisible();
    await expect(edges('cites')).toHaveCount(2);
    for (const id of [old, citing, outside]) await node(id).click({ trial: true });
    await picture(`graph-${value}`);
  }
  // What the reader connected to the papers stands beside them, and leads to itself (REQ-GRF-09).
  const pageId = await call<string>('saveWikiPage', [{ workspaceId: ws, title: 'On sieves', body: `See [[paper:${old}]].`, tags: [], parentId: null, audience: { kind: 'private' } }]);
  await layout.selectOption('knowledge');
  await expect(node(nugget)).toHaveAttribute('data-node-kind', 'nugget');
  await expect(node(pageId)).toHaveAttribute('data-node-kind', 'page');
  await expect(edges('researcher')).toHaveCount(1);
  for (const id of [old, citing, outside, nugget, pageId]) await node(id).click({ trial: true });
  await picture('graph-knowledge');
  // On its shape, as a person does: the middle of the whole node, label included, can fall on empty canvas (fonts differ by system).
  await node(pageId).locator('polygon, circle, rect').first().dblclick();
  await expect(page.getByRole('textbox', { name: 'Page title' })).toHaveValue('On sieves');
  await page.getByRole('tab', { name: /^Caches/ }).first().click();
  await page.getByRole('tab', { name: /^Graph/ }).click();
  await layout.selectOption('network');

  await page.getByRole('textbox', { name: 'Author' }).fill('lee');
  await expect(node(old)).toHaveCount(0);
  await expect(node(citing)).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Author' }).fill('');
  await page.getByRole('combobox', { name: 'Papers of' }).selectOption({ label: 'Sieves' });
  await expect(node(old)).toHaveAttribute('data-node-kind', 'scope');
  await expect(node(citing)).toHaveAttribute('data-node-kind', 'library');

  await page.getByRole('radio', { name: 'List' }).click();
  await expect(page.getByRole('table', { name: 'Links in the graph' })).toContainText('Cites (found in its reference list by DOI, page 2)');
  // A paper merged into another while the graph is open: what cites either is drawn at the one that is kept (review M39-12).
  const again = await paper('Caches That Learn Slowly, a Preprint', { projectId: null, collectionId: null }, { doi: '10.1234/preprint', year: 2000 }, []);
  const also = await paper('Later Than All', here, { year: 2024 }, ['[1] Ruiz, A. Caches That Learn Slowly, a Preprint. doi:10.1234/preprint']);
  await call('mergeDuplicates', [old, again]);
  const links = page.getByRole('table', { name: 'Links in the graph' });
  await page.getByRole('combobox', { name: 'Papers of' }).selectOption({ index: 0 });
  await expect(links.getByRole('row').filter({ hasText: 'Later Than All' }).filter({ hasText: 'Caches That Learn Slowly' })).toHaveCount(1);
  await expect(links).not.toContainText('a Preprint');
  expect(also).toBeTruthy();
  // Where a paper goes, what was found with it goes too.
  await call('trashWorks', [[outside]]);
  await expect(page.getByRole('table', { name: 'Links in the graph' })).not.toContainText('Elsewhere in the Library');
});

test('Graph of these papers: exactly the chosen, linked by author, venue and words, from the bar and the right-click menu, nothing sent (Run 4 W8)', async () => {
  const lib = { projectId: null, collectionId: null };
  // Four papers without a DOI or reference list: two by the same person, two at the same venue, two on the same subject.
  const a = await paper('Moss on Northern Walls', lib, { year: 2019, venue: 'Journal of Synthetic Botany', authors: [{ given: 'Ada', family: 'Ruiz' }], doi: '10.5555/moss-walls', abstract: 'Bryophytes growing on stone walls in cold northern climates.' }, []);
  const b = await paper('Lichen and Moss on Old Stone Walls', lib, { year: 2021, venue: 'Proc. Synthetic Ecology', authors: [{ given: 'A.', family: 'Ruiz' }, { given: 'Ben', family: 'Lee' }], abstract: 'Bryophytes and lichens colonise stone walls in northern climates.' }, []);
  const c = await paper('Tidal Energy Estimates', lib, { year: 2020, venue: 'Journal of Synthetic Botany', authors: [{ given: 'Cleo', family: 'Ma' }] }, []);
  const d = await paper('Sieves for Large Primes', lib, { year: 2018, venue: 'Annals of Numbers', authors: [{ given: 'Dan', family: 'Ng' }] }, []);
  // Not chosen, and it cites a by its DOI (review R4-2-02): drawn neither at first nor in the kept graph.
  const notChosen = await paper('Moss Elsewhere', lib, { year: 2022, venue: 'Journal of Synthetic Botany', authors: [{ given: 'Ada', family: 'Ruiz' }] }, ['[1] Ruiz, A. Moss on Northern Walls. doi:10.5555/moss-walls']);
  const before = (await call<unknown[]>('networkLog')).length;

  await page.getByRole('navigation').getByRole('button', { name: /^Library/ }).click();
  const row = (id: string) => page.locator(`tr[data-id="${id}"]`);
  await row(a).click();
  for (const id of [b, c, d]) await row(id).click({ modifiers: ['ControlOrMeta'] });
  await page.getByRole('toolbar', { name: 'Selection actions' }).getByRole('button', { name: 'Graph of these papers' }).click();
  await expect(page.getByRole('heading', { name: 'Graph of these papers' })).toBeVisible();
  for (const id of [a, b, c, d]) await expect(node(id)).toHaveAttribute('data-node-kind', 'scope');
  await expect(node(notChosen)).toHaveCount(0);
  await expect(edges('author')).toHaveCount(1);
  await expect(edges('venue')).toHaveCount(1);
  await expect(edges('similar')).toHaveCount(1);
  await expect(edges('cites')).toHaveCount(0);
  // d shares nothing: it stands alone, and can be clicked.
  await node(d).click({ trial: true });
  await picture('graph-chosen');
  await page.getByRole('radio', { name: 'List' }).click();
  const links = page.getByRole('table', { name: 'Links in the graph' });
  await expect(links).toContainText('Same author: both by A. Ruiz (not a citation)');
  await expect(links).toContainText('Same venue: both in Journal of Synthetic Botany (not a citation)');
  await expect(links).toContainText(/Computed similarity: words in common: .*(moss|walls|stone|bryophytes)/);

  // Kept in a project, its Graph tab draws the same papers again.
  await page.getByRole('button', { name: /Keep in a project/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name of the new project').fill('Walls');
  await dialog.getByLabel('Folder').fill('Four papers');
  await dialog.getByRole('button', { name: 'Keep as a folder' }).click();
  await expect(page.getByRole('combobox', { name: 'Papers of' })).toHaveValue(/.+/);
  await page.getByRole('radio', { name: 'Graph' }).click();
  for (const id of [a, b, c, d]) await expect(node(id)).toHaveAttribute('data-node-kind', 'scope');
  await expect(node(notChosen)).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Only these papers' })).toBeChecked();
  await expect(edges('venue')).toHaveCount(1);
  await expect(edges('similar')).toHaveCount(1);
  // Opened again from the project, it is still the graph that was kept.
  await page.getByRole('combobox', { name: 'Papers of' }).selectOption('');
  await expect(page.getByRole('checkbox', { name: 'Only these papers' })).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Papers of' }).selectOption({ label: 'Four papers' });
  await expect(node(a)).toHaveAttribute('data-node-kind', 'scope');
  await expect(node(notChosen)).toHaveCount(0);

  // From the right-click menu, one paper: it alone.
  await page.getByRole('navigation').getByRole('button', { name: /^Library/ }).click();
  await row(notChosen).click({ button: 'right' });
  await page.getByRole('menu', { name: /Actions for the selected paper/ }).getByRole('menuitem', { name: 'Graph of these papers' }).click();
  await expect(node(notChosen)).toHaveAttribute('data-node-kind', 'scope');
  await expect(page.locator('[data-node-id]')).toHaveCount(1);
  expect((await call<unknown[]>('networkLog')).length).toBe(before);
});
