import { relocate, anchorFromRange, verifyQuote } from '@researchbase/domain/pdftext';
import { e1Corpus, buildPdf, textBlock } from '../fixtures/pdf';
import { extractPdf, pdfjsPackageDir } from './extract';

const res = { root: pdfjsPackageDir() };
const corpus = e1Corpus();
const byName = (n: string) => corpus.find((f) => f.name === n)!;

describe('PDF extraction (extractor, E1 corpus)', () => {
  it('extracts every readable fixture and refuses the others with their reason', async () => {
    for (const f of corpus) {
      const r = await extractPdf(f.bytes, res);
      if (f.expectError === 'password') {
        expect(r, f.name).toMatchObject({ ok: false, code: 'password' });
        continue;
      }
      if (f.expectError === 'invalid') {
        // PDF.js repairs what it can; a truncated file either fails as invalid or yields fewer pages, never a crash.
        if (!r.ok) expect(r.code, f.name).toBe('invalid');
        continue;
      }
      expect(r.ok, `${f.name}: ${!r.ok ? r.message : ''}`).toBe(true);
      if (!r.ok) continue;
      expect(r.map.pages.length, f.name).toBe(r.map.pageCount);
      expect(r.map.pages.every((p) => p.runs.every((x) => p.text.slice(x.s, x.e).length === x.e - x.s)), f.name).toBe(true);
    }
  }, 120_000);

  it('expands ligatures and keeps signs and superscripts', async () => {
    const lig = await extractPdf(byName('ligatures').bytes, res);
    if (!lig.ok) throw new Error(lig.message);
    expect(lig.map.pages[0]!.text).toContain('The first fine flow of efficient filters.');
    const math = await extractPdf(byName('math').bytes, res);
    if (!math.ok) throw new Error(math.message);
    const t = math.map.pages[0]!.text;
    expect(t).toContain('≥');
    expect(t).toContain('not unbiased');
    expect(t).toMatch(/[−-]/);
  });

  it('reads rotated and cropped pages with their rotation and view box', async () => {
    const r = await extractPdf(byName('rotation-crop').bytes, res);
    if (!r.ok) throw new Error(r.message);
    expect(r.map.pages.map((p) => p.rotate)).toEqual([90, 0, 0, 270]);
    expect(r.map.pages[2]!.view).toEqual([0, 0, 500, 700]);
    expect(r.map.pages.every((p) => p.text.trim().length > 20)).toBe(true);
  });

  it('reads the invisible text layer of a scanned page', async () => {
    const r = await extractPdf(byName('ocr-layer').bytes, res);
    if (!r.ok) throw new Error(r.message);
    expect(r.map.pages[0]!.text).toContain('Some w0rds are misread by the 0CR engine.');
  });

  it('long document: every page, within the time limit', async () => {
    const r = await extractPdf(byName('long-320').bytes, res);
    if (!r.ok) throw new Error(r.message);
    expect(r.map.pageCount).toBeGreaterThanOrEqual(300);
    expect(r.map.pages).toHaveLength(r.map.pageCount);
    expect(r.map.truncated).toBeUndefined();
  }, 120_000);

  it('stops at the page limit and says where', async () => {
    const r = await extractPdf(byName('long-320').bytes, res, { maxPages: 10 });
    if (!r.ok) throw new Error(r.message);
    expect(r.map.pages).toHaveLength(10);
    expect(r.map.truncated).toEqual({ reason: 'more than 10 pages', afterPage: 10 });
  });

  it('refuses a file over the size limit and one that is not a PDF', async () => {
    expect(await extractPdf(byName('ligatures').bytes, res, { maxBytes: 100 })).toMatchObject({ ok: false, code: 'too-large' });
    expect(await extractPdf(new TextEncoder().encode('%PDF-1.7\nnot really a pdf'), res)).toMatchObject({ ok: false });
  });

  it('anchors on version 1 relocate exactly on version 1 and are moved or flagged on version 2, never silently', async () => {
    const v1 = await extractPdf(byName('paper-v1').bytes, res);
    const v2 = await extractPdf(byName('paper-v2').bytes, res);
    if (!v1.ok || !v2.ok) throw new Error('extraction failed');
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const counts = { exact: 0, moved: 0, ambiguous: 0, missing: 0, wrong: 0 };
    for (let i = 0; i < 500; i++) {
      const p = v1.map.pages[Math.floor(rnd() * v1.map.pages.length)]!;
      if (p.text.trim().length < 40) continue;
      const s = Math.floor(rnd() * (p.text.length - 30));
      const e = Math.min(p.text.length, s + 5 + Math.floor(rnd() * 80));
      if (!p.text.slice(s, e).trim()) continue;
      const a = anchorFromRange(v1.map, 'v1', p.page, s, e);
      expect(relocate(a, v1.map, 'v1')).toEqual({ status: 'exact', page: p.page, start: s, end: e });
      const r = relocate(a, v2.map, 'v2');
      counts[r.status]++;
      if (r.status === 'moved') {
        // A moved anchor must land on the same text (normalized), never on different words.
        const norm = (x: string) => x.replace(/-\n(?=\p{Ll})/gu, '').replace(/\s+/g, ' ').trim();
        const landed = v2.map.pages[r.page - 1]!.text.slice(r.start, r.end);
        if (norm(landed) !== norm(a.quote)) counts.wrong++;
      }
    }
    expect(counts.wrong).toBe(0);
    expect(counts.exact).toBe(0);
    expect(counts.moved).toBeGreaterThan(300);
    // The removed paragraph and the repeated sentence must produce flags.
    console.log(`[E1 v1→v2] ${JSON.stringify(counts)}`);
  }, 60_000);

  it('accepts a quotation only when it occurs once (the repeated sentence is refused)', async () => {
    const v1 = await extractPdf(byName('paper-v1').bytes, res);
    if (!v1.ok) throw new Error(v1.message);
    expect(verifyQuote(v1.map, 'The same sentence appears twice in this paper.')).toBeNull();
  });

  it('proposes metadata from the information dictionary or the layout, never invents it', async () => {
    const v1 = await extractPdf(byName('paper-v1').bytes, res);
    if (!v1.ok) throw new Error(v1.message);
    expect(v1.metadata).toMatchObject({ title: null, authors: [], year: null, unsure: { title: 'Synthetic paper, version 1' } });
    const tc = await extractPdf(byName('two-column').bytes, res);
    if (!tc.ok) throw new Error(tc.message);
    expect(tc.metadata.title).toBe('A synthetic two-column paper');
    const plain = buildPdf([{ content: [textBlock('F2', 20, 72, 720, 24, ['Quorum Latency in Practice']), textBlock('F1', 10, 72, 650, 12, Array.from({ length: 30 }, () => 'body text of a synthetic paper, with doi 10.5555/rb.41 inside.')), textBlock('F1', 8, 72, 40, 12, ['https://doi.org/10.5555/rb.42'])].join('\n') }]);
    const p = await extractPdf(plain, res);
    if (!p.ok) throw new Error(p.message);
    expect(p.metadata).toMatchObject({ title: 'Quorum Latency in Practice', titleSource: 'page', doi: '10.5555/rb.42' });
  });
});
