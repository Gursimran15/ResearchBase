import {
  anchorFromRange,
  buildPageText,
  compareMaps,
  itemAt,
  normalizeForMatch,
  offsetInPage,
  pageOfPiece,
  pagePieceId,
  placeNote,
  relocate,
  verifyQuote,
  type PageTextMap,
  type PdfTextItem,
} from './pdftext';

const item = (str: string, hasEOL = false, x = 0): PdfTextItem => ({ str, dir: 'ltr', transform: [10, 0, 0, 10, x, 700], width: str.length * 5, height: 10, hasEOL });

/** A map from lines; each line becomes items split at spaces, the last with hasEOL. */
function mapOf(pages: string[][]): PageTextMap {
  return {
    schema: 1,
    rule: 'rb-text-1',
    extractor: { library: 'pdfjs-dist', version: 'test' },
    pageCount: pages.length,
    pages: pages.map((lines, i) =>
      buildPageText(
        i + 1,
        [0, 0, 612, 792],
        0,
        lines.flatMap((line) => {
          const words = line.split(/(?<= )/);
          return words.map((w, k) => item(w, k === words.length - 1));
        }),
      ),
    ),
  };
}

describe('page text (rule rb-text-1)', () => {
  it('concatenates items and puts a line break after an item that ends a line', () => {
    const p = buildPageText(1, [0, 0, 612, 792], 0, [item('Hello '), item('world', true), item('next', true)]);
    expect(p.text).toBe('Hello world\nnext\n');
    expect(p.runs.map((r) => [r.s, r.e, r.eol])).toEqual([
      [0, 6, false],
      [6, 11, true],
      [12, 16, true],
    ]);
  });

  it('keeps empty items as runs so item indices match the drawn layer', () => {
    const p = buildPageText(1, [0, 0, 1, 1], 0, [item('a'), item(''), item('b', true)]);
    expect(p.runs).toHaveLength(3);
    expect(p.text).toBe('ab\n');
    expect(itemAt(p, 1, 'start')).toEqual({ item: 2, offset: 0 });
    expect(itemAt(p, 1, 'end')).toEqual({ item: 0, offset: 1 });
  });

  it('converts between page offsets and drawn items in both directions for every range', () => {
    const p = mapOf([['The first line of text ', 'a second, shorter line', 'x', 'and the third one.']]).pages[0]!;
    const visible = (o: number, side: 'start' | 'end') => {
      const at = itemAt(p, o, side);
      return at ? offsetInPage(p, at.item, at.offset) : null;
    };
    let undrawn = 0;
    for (let s = 0; s < p.text.length; s++) {
      for (let e = s + 1; e <= p.text.length; e++) {
        if (p.text.slice(s, e).replace(/\n/g, '') === '') {
          // Only line breaks: nothing drawn to select.
          const vs = visible(s, 'start');
          const ve = visible(e, 'end');
          expect(vs === null || ve === null || vs >= ve).toBe(true);
          undrawn++;
          continue;
        }
        const vs = visible(s, 'start');
        const ve = visible(e, 'end');
        // The drawn range covers the same characters, without line breaks at its ends.
        expect(p.text.slice(vs!, ve!).replace(/^\n+|\n+$/g, '')).toBe(p.text.slice(s, e).replace(/^\n+|\n+$/g, ''));
      }
    }
    expect(undrawn).toBeGreaterThan(0);
  });

  it('page piece IDs round-trip', () => {
    expect(pageOfPiece(pagePieceId(12))).toBe(12);
    expect(pageOfPiece('sec-2')).toBeNull();
  });
});

describe('normalization for matching', () => {
  it('collapses white space, joins line-end hyphens before lower case, keeps a compound hyphen before upper case, drops soft hyphens, and maps back to raw offsets', () => {
    const raw = 'explo-\nration of  the\nWell-\nKnown co\u00adoperation';
    const { norm, toRaw } = normalizeForMatch(raw);
    expect(norm).toBe('exploration of the Well-Known cooperation');
    expect(raw.slice(toRaw[norm.indexOf('ration')]!, toRaw[norm.indexOf('ration') + 5]! + 1)).toBe('ration');
  });

  it('keeps signs, superscripts, negation and case', () => {
    expect(normalizeForMatch('x² − 1 is not ≥ 0').norm).toBe('x² − 1 is not ≥ 0');
  });
});

describe('relocation', () => {
  const v1 = mapOf([
    ['Consensus needs a quorum of replicas.', 'We show the bound is tight.'],
    ['Latency grows with n² messages.', 'The protocol is not safe under partition.'],
  ]);

  it('is exact on the same version at the stored offsets', () => {
    const a = anchorFromRange(v1, 'v1', 1, 4, 22);
    expect(a.quote).toBe('ensus needs a quor');
    expect(relocate(a, v1, 'v1')).toEqual({ status: 'exact', page: 1, start: 4, end: 22 });
  });

  it('every range on every page relocates exactly on the same version', () => {
    let n = 0;
    for (const p of v1.pages) {
      for (let s = 0; s < p.text.length; s += 3) {
        for (let e = s + 1; e <= p.text.length; e += 5) {
          const r = relocate(anchorFromRange(v1, 'v1', p.page, s, e), v1, 'v1');
          expect(r).toEqual({ status: 'exact', page: p.page, start: s, end: e });
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(200);
  });

  it('finds moved text in a new version and asks for confirmation (moved, never exact)', () => {
    const v2 = mapOf([['A new opening paragraph.'], ['Consensus needs a quorum of replicas.', 'We show the bound is tight.'], ['Latency grows with n² messages.']]);
    const r = relocate(anchorFromRange(v1, 'v1', 1, 0, 37), v2, 'v2');
    expect(r).toEqual({ status: 'moved', page: 2, start: 0, end: 37 });
  });

  it('flags a removed paragraph as missing', () => {
    const v2 = mapOf([['Consensus needs a quorum of replicas.'], ['Latency grows with n² messages.']]);
    const a = anchorFromRange(v1, 'v1', 2, 32, 73);
    expect(a.quote).toBe('The protocol is not safe under partition.');
    expect(relocate(a, v2, 'v2')).toEqual({ status: 'missing' });
  });

  it('does not match when a negation, sign or superscript changed', () => {
    const changed = mapOf([['Consensus needs a quorum of replicas.'], ['Latency grows with n2 messages.', 'The protocol is safe under partition.']]);
    expect(relocate(anchorFromRange(v1, 'v1', 2, 32, 73), changed, 'v2').status).toBe('missing');
    expect(relocate(anchorFromRange(v1, 'v1', 2, 0, 31), changed, 'v2').status).toBe('missing');
  });

  it('a repeated quotation is ambiguous unless exactly one place has matching context', () => {
    const rep = mapOf([['alpha beta gamma.', 'one two three.'], ['delta beta gamma.', 'four two three.']]);
    const a = anchorFromRange(rep, 'v1', 2, 6, 10);
    expect(a.quote).toBe('beta');
    // Same version, offsets intact: exact.
    expect(relocate(a, rep, 'v1').status).toBe('exact');
    // Another version with both places intact: context picks page 2.
    expect(relocate(a, rep, 'v2')).toEqual({ status: 'moved', page: 2, start: 6, end: 10 });
    // Without distinguishing context: ambiguous.
    const bare = { ...a, prefix: '', suffix: '' };
    expect(relocate(bare, rep, 'v2')).toEqual({ status: 'ambiguous', count: 2, places: [{ page: 1, start: 6, end: 10 }, { page: 2, start: 6, end: 10 }] });
  });

  it('places a note where the reader confirmed it in a version, keeping its original anchor (B-43)', () => {
    const rep = mapOf([['alpha beta gamma.', 'one two three.'], ['delta beta gamma.', 'four two three.']]);
    const original = { ...anchorFromRange(rep, 'v1', 2, 6, 10), prefix: '', suffix: '' };
    // In version v2 the quotation is ambiguous until the reader chooses page 2.
    expect(placeNote({ anchor: original }, rep, 'v2').status).toBe('ambiguous');
    const chosen = anchorFromRange(rep, 'v2', 2, 6, 10);
    const note = { anchor: original, confirmedAnchors: { v2: chosen } };
    expect(placeNote(note, rep, 'v2')).toEqual({ status: 'exact', page: 2, start: 6, end: 10, confirmed: true });
    // Where it was made, it is exact without being a confirmation.
    expect(placeNote(note, rep, 'v1')).toEqual({ status: 'exact', page: 2, start: 6, end: 10 });
    // Other versions are unaffected; a confirmation whose text is no longer there falls back to the search.
    expect(placeNote(note, rep, 'v3').status).toBe('ambiguous');
    const gone = mapOf([['alpha beta gamma.', 'one two three.'], ['delta.']]);
    expect(placeNote(note, gone, 'v2')).toEqual({ status: 'moved', page: 1, start: 6, end: 10 });
    // A confirmation filed under the wrong version is ignored.
    expect(placeNote({ anchor: original, confirmedAnchors: { v3: chosen } }, rep, 'v3').status).toBe('ambiguous');
  });

  it('offers the places whose context matches first when there are more than it lists (review M18-03)', () => {
    // 25 occurrences of "beta" on one page each; only the 23rd has the note's context.
    const pages = Array.from({ length: 25 }, (_, i) => [i === 22 ? 'alpha beta gamma.' : `other${i} beta x${i}.`]);
    const many = mapOf(pages);
    const a = { ...anchorFromRange(many, 'v1', 23, 6, 10), versionId: 'v1' };
    const bare = { ...a, prefix: 'zzz', suffix: 'zzz' };
    const r = relocate(bare, many, 'v2');
    expect(r).toMatchObject({ status: 'ambiguous', count: 25 });
    // With the context the note was made in, it is found once with matching context: moved, not ambiguous.
    expect(relocate(a, many, 'v2')).toMatchObject({ status: 'moved', page: 23 });
    // With context matching on one side only for two places, those two come first.
    const half = { ...a, prefix: 'alpha', suffix: 'zzz' };
    const twice = mapOf(pages.map((p, i) => (i === 21 ? ['alpha beta y.'] : p)));
    const listed = relocate(half, twice, 'v2');
    expect(listed.status).toBe('ambiguous');
    if (listed.status !== 'ambiguous') return;
    expect(listed.places).toHaveLength(20);
    expect(listed.places.slice(0, 2).map((p) => p.page)).toEqual([22, 23]);
    expect(listed.places[2]!.page).toBe(1);
  });

  it('relocates across a changed line break with a hyphenated word', () => {
    const a1 = mapOf([['a careful explo-', 'ration of the space']]);
    const a2 = mapOf([['a careful exploration of the space']]);
    const anchor = anchorFromRange(a1, 'v1', 1, 10, 26);
    expect(anchor.quote).toBe('explo-\nration of');
    expect(relocate(anchor, a2, 'v2')).toEqual({ status: 'moved', page: 1, start: 10, end: 24 });
  });

  it('an extractor update on the same version is checked again, not trusted', () => {
    const a = anchorFromRange(v1, 'v1', 1, 0, 9);
    const shifted = mapOf([['  Consensus needs a quorum of replicas.'], v1.pages[1]!.text.trimEnd().split('\n')]);
    expect(relocate(a, shifted, 'v1')).toEqual({ status: 'moved', page: 1, start: 2, end: 11 });
  });
});

describe('quotation check (P1-6)', () => {
  const m = mapOf([['The bound is tight for n ≥ 4.', 'The bound is loose otherwise.']]);
  it('accepts a quotation that occurs exactly once', () => {
    expect(verifyQuote(m, 'tight for n ≥ 4')).toEqual({ page: 1, start: 13, end: 28 });
  });
  it('refuses repeated, missing, altered and trivial quotations', () => {
    expect(verifyQuote(m, 'The bound is')).toBeNull();
    expect(verifyQuote(m, 'tight for n > 4')).toBeNull();
    expect(verifyQuote(m, 'is not tight')).toBeNull();
    expect(verifyQuote(m, 'Th')).toBeNull();
  });
});

describe('map comparison (E1)', () => {
  it('reports the first difference', () => {
    const a = mapOf([['same text']]);
    expect(compareMaps(a, mapOf([['same text']]))).toBeNull();
    expect(compareMaps(a, mapOf([['same test']]))).toMatch(/text differs at 7/);
    const b = mapOf([['same text']]);
    b.pages[0]!.runs[0]!.t = [10, 0, 0, 10, 1, 700];
    expect(compareMaps(a, b)).toMatch(/item 0/);
  });
});

describe('relocate at the size of a book (review M8-02)', () => {
  it('places 100 notes from another version on 300 pages quickly, with the same outcomes', () => {
    // 300 pages of 40 distinct lines; version 2 inserts a line at the top of every page, so every note moves.
    const line = (p: number, l: number) => `Sentence ${l} of page ${p} about spectral partitioning number ${p * 100 + l}.`;
    const v1 = mapOf(Array.from({ length: 300 }, (_, p) => Array.from({ length: 40 }, (_, l) => line(p, l))));
    const v2 = mapOf(Array.from({ length: 300 }, (_, p) => [`Inserted heading ${p}.`, ...Array.from({ length: 40 }, (_, l) => line(p, l))]));
    const anchors = Array.from({ length: 100 }, (_, k) => {
      const page = 1 + ((k * 3) % 300);
      const text = v1.pages[page - 1]!.text;
      const q = line(page - 1, k % 40);
      const start = text.indexOf(q);
      return anchorFromRange(v1, 'v1', page, start, start + q.length);
    });
    const t0 = Date.now();
    const out = anchors.map((a) => relocate(a, v2, 'v2'));
    const ms = Date.now() - t0;
    expect(out.every((r) => r.status === 'moved')).toBe(true);
    expect(out.map((r) => (r.status === 'moved' ? r.page : 0))).toEqual(anchors.map((a) => a.page));
    // About 0.1 s with each page normalized once per map; 8.4 s before, when every note normalized every page.
    expect(ms).toBeLessThan(3000);
  });
});

describe('relocate at the edges (reviews M9-08, M9-09)', () => {
  it('counts a one-character quotation with 200,000 occurrences without failing', () => {
    const v1 = mapOf([['x y']]);
    const a = anchorFromRange(v1, 'v1', 1, 0, 1);
    const big = mapOf(Array.from({ length: 50 }, () => Array.from({ length: 40 }, () => 'x '.repeat(100).trim())));
    const r = relocate(a, big, 'v2');
    expect(r).toMatchObject({ status: 'ambiguous', count: 50 * 40 * 100 });
    // Only the first places are offered to choose from.
    expect(r.status === 'ambiguous' && r.places.length).toBe(20);
  });

  it('uses context at the start of a page, where there is no text before', () => {
    const v1 = mapOf([['Opening words of the page.', 'filler']]);
    const a = anchorFromRange(v1, 'v1', 1, 0, 'Opening words'.length);
    // Twice in version 2: only the first is followed by the same text.
    // (The stored context is the 32 characters after it, so version 2 keeps the next line too.)
    const v2 = mapOf([['Opening words of the page.', 'filler'], ['Again Opening words elsewhere.']]);
    expect(relocate(a, v2, 'v2')).toMatchObject({ status: 'moved', page: 1, start: 0 });
  });

  it('matches context across a different run of white space or a line break', () => {
    const v1 = mapOf([['the stated claim here', 'and after it']]);
    const text = v1.pages[0]!.text;
    const start = text.indexOf('claim');
    const a = anchorFromRange(v1, 'v1', 1, start, start + 'claim'.length);
    // In version 2 the words before it are broken over a line; the other occurrence has other words before it.
    const v2 = mapOf([['another claim first', 'the stated', 'claim here and after it']]);
    const r = relocate(a, v2, 'v2');
    expect(r.status).toBe('moved');
    const t2 = v2.pages[0]!.text;
    expect(r.status === 'moved' && t2.slice(r.start, r.end)).toBe('claim');
    expect(r.status === 'moved' && r.start).toBe(t2.lastIndexOf('claim'));
  });
});
