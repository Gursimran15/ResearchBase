import { arxivAtomToRecord, crossrefToRecord, lookupUrl, markupToText, parseIdentifier } from './identifiers';

describe('parseIdentifier (REQ-LIB-02)', () => {
  it('reads DOIs and arXiv identifiers, bare, prefixed or as doi.org and arxiv.org addresses', () => {
    expect(parseIdentifier(' 10.1234/ABC.def ')).toEqual({ kind: 'doi', value: '10.1234/ABC.def' });
    expect(parseIdentifier('doi:10.1234/x(y)z')).toEqual({ kind: 'doi', value: '10.1234/x(y)z' });
    expect(parseIdentifier('https://doi.org/10.1234/a%2Fb')).toEqual({ kind: 'doi', value: '10.1234/a/b' });
    expect(parseIdentifier('https://dx.doi.org/10.1234/abc?x=1')).toEqual({ kind: 'doi', value: '10.1234/abc' });
    expect(parseIdentifier('2301.01234v3')).toEqual({ kind: 'arxiv', value: '2301.01234' });
    expect(parseIdentifier('arXiv:2301.01234')).toEqual({ kind: 'arxiv', value: '2301.01234' });
    expect(parseIdentifier('https://arxiv.org/abs/2301.01234v2')).toEqual({ kind: 'arxiv', value: '2301.01234' });
    expect(parseIdentifier('https://arxiv.org/pdf/2301.01234.pdf')).toEqual({ kind: 'arxiv', value: '2301.01234' });
    expect(parseIdentifier('hep-th/9901001')).toEqual({ kind: 'arxiv', value: 'hep-th/9901001' });
    // The subject class is not part of an old identifier: asked and compared in arXiv's own form (review M9-05).
    expect(parseIdentifier('math.GT/0309136')).toEqual({ kind: 'arxiv', value: 'math/0309136' });
    expect(parseIdentifier('https://arxiv.org/abs/math.GT/0309136v2')).toEqual({ kind: 'arxiv', value: 'math/0309136' });
  });

  it('refuses anything else, including other addresses', () => {
    for (const s of ['', 'not an id', 'https://example.org/10.1234/abc', 'https://doi.org/notadoi', 'https://arxiv.org/list/cs', '10.12/short', 'x'.repeat(400), 'https://doi.org/%E0%A4%A']) expect(parseIdentifier(s), s).toBeNull();
  });

  it('builds the lookup address with the identifier encoded as one segment', () => {
    expect(lookupUrl({ kind: 'doi', value: '10.1234/a b?c#d' })).toBe('https://api.crossref.org/works/10.1234%2Fa%20b%3Fc%23d');
    expect(lookupUrl({ kind: 'arxiv', value: '2301.01234' })).toBe('https://export.arxiv.org/api/query?id_list=2301.01234&max_results=1');
  });
});

describe('markupToText', () => {
  it('drops tags, decodes entities once, keeps CDATA literal, and removes control and delimiter characters', () => {
    expect(markupToText('<jats:p>Graphs &amp; <i>lattices</i></jats:p><jats:p>Second</jats:p>')).toBe('Graphs & lattices Second');
    expect(markupToText('a &amp;lt; b &#x3B1; &#946; &bogus;')).toBe('a &lt; b α β &bogus;');
    expect(markupToText('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe('<script>alert(1)</script>');
    expect(markupToText('<![CDATA[a < b & c]]>')).toBe('a < b & c');
    expect(markupToText('x\u0000\uE000y &#0; &#xD800; z')).toBe('xy z');
  });
});

describe('crossrefToRecord', () => {
  const answer = {
    status: 'ok',
    message: {
      DOI: '10.1234/ABC', type: 'journal-article', title: ['Spectral <i>Methods</i> &amp; Graphs'], 'container-title': ['Journal of Synthetic Learning'],
      author: [{ given: 'Ana', family: 'Ruiz' }, { name: 'Acme Research Group' }, { given: 'X' }], issued: { 'date-parts': [[2023, 5]] },
      volume: '12', page: '1-20', URL: 'https://doi.org/10.1234/abc', abstract: '<jats:p>We study <jats:italic>graphs</jats:italic>.</jats:p>',
    },
  };
  it('maps a journal article, as plain text, with nothing invented', () => {
    const r = crossrefToRecord(answer, '10.1234/abc');
    expect(r.warnings).toEqual([]);
    expect(r.record).toEqual({
      entryType: 'article', title: 'Spectral Methods & Graphs', venue: 'Journal of Synthetic Learning', year: 2023, volume: '12', pages: '1–20', doi: '10.1234/ABC', url: 'https://doi.org/10.1234/abc',
      abstract: 'We study graphs.', authors: [{ given: 'Ana', family: 'Ruiz' }, { given: '', family: 'Acme Research Group', corporate: true }], citationKey: '', status: 'published', tags: [],
    });
  });
  it('marks posted content as a preprint, other types as miscellaneous with a warning, and survives broken answers', () => {
    expect(crossrefToRecord({ message: { ...answer.message, type: 'posted-content' } }, 'x').record!.status).toBe('preprint');
    const other = crossrefToRecord({ message: { type: 'dataset', title: [] } }, '10.1234/x');
    expect(other.record).toMatchObject({ entryType: 'dataset', status: 'unknown', title: '', year: null, doi: '10.1234/x' });
    expect(crossrefToRecord({ message: { type: 'grant', title: [] } }, '10.1234/x')).toMatchObject({ record: { entryType: 'misc', status: 'unknown' }, warnings: [expect.any(String), expect.any(String)] });
    for (const bad of [null, 'text', { message: 5 }, { message: { author: 'x', issued: { 'date-parts': 'y' }, title: [{}] } }]) expect(() => crossrefToRecord(bad, '10.1/x')).not.toThrow();
    expect(crossrefToRecord({ message: { URL: 'javascript:alert(1)', title: ['t'] } }, '10.1/x').record!.url).toBeUndefined();
  });
});

describe('arxivAtomToRecord', () => {
  const atom = (entry: string) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>query</title>${entry}</feed>`;
  it('maps an arXiv entry as a preprint, with names in the BibTeX order and the DOI and journal reference noted', () => {
    const r = arxivAtomToRecord(atom(`<entry><id>http://arxiv.org/abs/2301.01234v2</id><published>2023-01-03T00:00:00Z</published>
      <title>Spectral
        Methods &amp; More</title><summary>  We study <![CDATA[a < b]]>.  </summary>
      <author><name>Ana Ruiz</name></author><author><name>Jan van der Berg</name></author><author><name>Plato</name></author>
      <arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">10.1234/abc</arxiv:doi><arxiv:journal_ref xmlns:arxiv="http://arxiv.org/schemas/atom">J. Synth. 12 (2023)</arxiv:journal_ref></entry>`), '2301.01234');
    expect(r.record).toEqual({
      entryType: 'misc', title: 'Spectral Methods & More', abstract: 'We study a < b.', year: 2023, venue: 'arXiv', arxiv: '2301.01234', url: 'https://arxiv.org/abs/2301.01234', doi: '10.1234/abc',
      authors: [{ given: 'Ana', family: 'Ruiz' }, { given: 'Jan', family: 'van der Berg' }, { given: '', family: 'Plato' }], citationKey: '', status: 'preprint', tags: [],
    });
    expect(r.warnings[0]).toMatch(/published version: J\. Synth\. 12/);
  });
  it('reports an identifier arXiv does not know', () => {
    expect(arxivAtomToRecord(atom(''), '2301.99999').problem).toMatch(/no paper 2301\.99999/);
    expect(arxivAtomToRecord(atom('<entry><id>http://arxiv.org/api/errors#incorrect_id_format</id><title>Error</title></entry>'), 'x').record).toBeNull();
  });
});

describe('hostile service answers (review M6-01, M6-03, M6-08)', () => {
  // The `type` cases are the test of M6-01. The entity pattern reaches only names of 1 to 10 letters, compared in
  // lower case, and no Object.prototype name has that form: those cases show only that unknown names stay as written
  // (review M7-11 corrected the earlier claim).
  it('never takes a type from Object.prototype, keeps unknown entities as written, and checks the record like a file’s', () => {
    for (const type of ['__proto__', 'constructor', 'toString', 'valueOf']) {
      const r = crossrefToRecord({ message: { type, title: ['A &constructor; title &toString;'], issued: { 'date-parts': [[2500]] }, DOI: 'not a doi' } }, '10.1234/x');
      expect(r.record, type).toMatchObject({ entryType: 'misc', status: 'unknown', year: null, doi: '10.1234/x', title: 'A &constructor; title &toString;' });
    }
    expect(markupToText('&constructor; &__proto__; &hasOwnProperty;')).toBe('&constructor; &__proto__; &hasOwnProperty;');
  });

  it('takes linear time on answers of megabytes of unclosed markup', () => {
    const t0 = Date.now();
    for (const junk of ['<'.repeat(1 << 20), '<![CDATA['.repeat(1 << 17), '<title>'.repeat(1 << 17), '&'.repeat(1 << 20), `&${'a'.repeat(1 << 20)}`]) {
      markupToText(junk);
      crossrefToRecord({ message: { title: [junk], abstract: junk, author: [{ family: junk }] } }, '10.1234/x');
      arxivAtomToRecord(`<feed><entry><id>http://arxiv.org/abs/2301.01234</id><title>${junk}</title><summary>${junk}</summary>${'<author>'.repeat(1000)}</entry></feed>`, '2301.01234');
    }
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(markupToText('a < b and c > d')).toBe('a d'); // a closed pair of angle brackets is a tag, as in the services' markup
    expect(markupToText('x <unclosed')).toBe('x <unclosed');
  });

  it('looks arXiv DOIs up at arXiv, and refuses an entry for another paper', () => {
    expect(parseIdentifier('10.48550/arXiv.2301.01234')).toEqual({ kind: 'arxiv', value: '2301.01234' });
    expect(parseIdentifier('https://doi.org/10.48550/arXiv.2301.01234')).toEqual({ kind: 'arxiv', value: '2301.01234' });
    const other = arxivAtomToRecord('<feed><entry><id>http://arxiv.org/abs/2301.99999v1</id><title>T</title></entry></feed>', '2301.01234');
    expect(other.record).toBeNull();
    expect(other.notFound).toBeUndefined();
    expect(arxivAtomToRecord('<feed></feed>', '2301.01234').notFound).toBe(true);
  });
});

describe('Crossref answers (review M9-05)', () => {
  it('says when Crossref answers with another DOI, but not for a difference of letter case', () => {
    const r = crossrefToRecord({ message: { DOI: '10.1234/OTHER', type: 'journal-article', title: ['T'] } }, '10.1234/abc');
    expect(r.record?.doi).toBe('10.1234/OTHER');
    expect(r.warnings.join(' ')).toMatch(/answered with the DOI 10\.1234\/OTHER for 10\.1234\/abc/);
    expect(crossrefToRecord({ message: { DOI: '10.1234/ABC', type: 'journal-article', title: ['T'] } }, '10.1234/abc').warnings).toEqual([]);
  });

  it('removes markup from the volume and pages too', () => {
    const r = crossrefToRecord({ message: { DOI: '10.1234/abc', type: 'journal-article', title: ['T'], volume: '<b>12</b>', page: '<i>3-9</i>' } }, '10.1234/abc');
    expect(r.record).toMatchObject({ volume: '12', pages: '3–9' });
  });
});
