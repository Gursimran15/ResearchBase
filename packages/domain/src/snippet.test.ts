import { buildSnippet, matchRanges, queryTerms } from './snippet';

const S = '\uE000';
const E = '\uE001';

describe('search snippets (review M2-02)', () => {
  it('splits the query like the index, with the last word as a prefix', () => {
    expect(queryTerms('Théorie des GRAPH')).toEqual([{ text: 'theorie', prefix: false }, { text: 'des', prefix: false }, { text: 'graph', prefix: true }]);
    expect(queryTerms('  ')).toEqual([]);
  });

  it('matches whole words, the last as a prefix, ignoring case and diacritics', () => {
    const t = 'Théorie des graphes; theories, graphe. Atheorie';
    expect(matchRanges(t, queryTerms('theorie graph')).map(([a, b]) => t.slice(a, b))).toEqual(['Théorie', 'graphes', 'graphe']);
    expect(matchRanges('naïve Naive', queryTerms('naive x')).map(([a, b]) => [a, b])).toEqual([[0, 5], [6, 11]]);
  });

  it('builds a snippet around the first match, in the first field that matches, with matches marked', () => {
    const body = `${'filler '.repeat(50)}the spectral method works; spectral again ${'tail '.repeat(50)}`;
    const s = buildSnippet(['Unrelated title', '', body], queryTerms('spectral'))!;
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(s).toContain(`the ${S}spectral${E} method works; ${S}spectral${E} again`);
    expect(s.length).toBeLessThan(160);
    expect(buildSnippet(['Spectral methods'], queryTerms('spec'))).toBe(`${S}Spectral${E} methods`);
    expect(buildSnippet(['nothing here'], queryTerms('spectral'))).toBeNull();
  });

  it('keeps brackets and accents of the text, and never lets the text forge a mark', () => {
    expect(buildSnippet([`Results [12] on Matroïdes ${S}x${E}`], queryTerms('matroides'))).toBe(`Results [12] on ${S}Matroïdes${E} x`);
  });

  it('treats query characters as text, not as pattern syntax', () => {
    expect(buildSnippet(['a+b (c) d.e'], queryTerms('c'))).toBe(`a+b (${S}c${E}) d.e`);
    expect(queryTerms('.*')).toEqual([]);
  });

  it('is fast on long texts', () => {
    const long = 'lorem ipsum dolor '.repeat(12_000) + 'needle';
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) buildSnippet([long], queryTerms('needle'));
    expect(Date.now() - t0).toBeLessThan(400);
  });

  // Review M3-02: the target library's papers have about 200 KB of extracted text, with accents, ligatures, quotes
  // and letters outside the Basic Multilingual Plane.
  const decorated = (n: number) => {
    const words = ['théorie', '“graphe”', 'ﬁnite', '𝑥value', 'naïve', 'résumé', 'plain', 'words', 'and', 'more'];
    const out: string[] = [];
    let len = 0;
    for (let i = 0; len < n; i++) { const w = words[(i * 7) % words.length]!; out.push(w); len += w.length + 1; }
    return out.join(' ');
  };

  it('is fast on 200 KB of non-ASCII text, with the match at the start, in the middle and at the end (review M3-02)', () => {
    const body = decorated(200_000);
    const mid = Math.floor(body.length / 2);
    const cut = body.indexOf(' ', mid);
    const text = `needle ${body.slice(0, cut)} middleword ${body.slice(cut + 1)} lastword`;
    for (const [q, word] of [['needle', 'needle'], ['middleword', 'middleword'], ['lastword', 'lastword']] as const) {
      const s = buildSnippet(['Unrelated title', '', text], queryTerms(q))!;
      expect(s).toContain(`${S}${word}${E}`);
    }
    const time = (q: string) => { const t0 = Date.now(); for (let i = 0; i < 20; i++) buildSnippet(['Unrelated title', '', text], queryTerms(q)); return Date.now() - t0; };
    time('needle');
    const atStart = time('needle');
    const atEnd = time('lastword');
    // Review M4-05: the property, not only a wall time. A match at the start is found without folding the rest of the
    // field: folding the whole field first (the code before review M3-02) costs the same for both.
    expect(atStart * 5).toBeLessThan(atEnd);
    // Twenty searches through the whole field (the worst case: the only match at the end).
    expect(atEnd).toBeLessThan(600);
  });

  it('finds a word that lies across the boundary of two folded windows, and maps accents after it', () => {
    // A long ASCII run puts the boundary of the first window (4,096 characters) in the middle of a word.
    const pad = 'x '.repeat(2_046);
    for (let shift = 0; shift < 6; shift++) {
      const text = `${pad}${'y'.repeat(shift)} Théorème spectral`;
      const s = buildSnippet([text], queryTerms('theoreme'))!;
      expect(s).toContain(`${S}Théorème${E}`);
      expect(s.endsWith('spectral')).toBe(true);
    }
  });

  it('keeps a letter and its combining mark in one window (review M4-04)', () => {
    const pad = 'x '.repeat(2_046);
    for (let shift = 0; shift < 10; shift++) {
      const text = `${pad}${'y'.repeat(shift)} The\u0301ore\u0300me spectral`;
      const s = buildSnippet([text], queryTerms('theoreme'))!;
      expect(s).toContain(`${S}The\u0301ore\u0300me${E}`);
    }
  });

  it('never cuts a surrogate pair at either end of a snippet (review M3-06)', () => {
    const astral = '𝑥𝑦𝑧';
    for (let k = 0; k < 8; k++) {
      const text = `${'𝑥 '.repeat(30 + k)}${astral}${k} target ${'𝑦 '.repeat(80)}`;
      const s = buildSnippet([text], queryTerms('target'))!;
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) { expect(s.charCodeAt(i + 1)).toBeGreaterThanOrEqual(0xdc00); i++; } else expect(c < 0xdc00 || c > 0xdfff).toBe(true);
      }
      expect(s).toContain(`${S}target${E}`);
    }
  });

  it('marks words after letters that fold into several characters at the right place', () => {
    // "ﬁ" folds to two letters and "Å" to a letter and a mark: positions after them still map back to the text.
    const t = 'ﬁnal Ångström and ﬁeld ﬂow';
    expect(matchRanges(t, queryTerms('final angstrom field flow')).map(([a, b]) => t.slice(a, b))).toEqual(['ﬁnal', 'Ångström', 'ﬁeld', 'ﬂow']);
    expect(buildSnippet([t], queryTerms('field'))).toBe(`ﬁnal Ångström and ${S}ﬁeld${E} ﬂow`);
  });

  it('reads final sigma as sigma, whichever case the query and the text use', () => {
    for (const [text, q] of [['ΟΔΟΣ ΚΑΙ', 'οδος'], ['οδος και', 'ΟΔΟΣ'], ['ΟΔΟΣ και', 'ΟΔΟΣ']]) {
      expect(buildSnippet([text!], queryTerms(q!))).toBe(`${S}${text!.split(' ')[0]}${E} ${text!.split(' ')[1]}`);
    }
  });
});
