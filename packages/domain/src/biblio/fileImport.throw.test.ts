import { parseBibliography } from './fileImport';

// Review M6-07: a parser that throws, to reach parseBibliography's own catch. The parsers are written not to throw,
// so the exception is made here.
vi.mock('./bibtexParse', () => ({ parseBibtex: () => { throw new RangeError('Maximum call stack size exceeded'); } }));

describe('parseBibliography when a parser throws', () => {
  it('returns one error naming the file instead of throwing, and no records', () => {
    const r = parseBibliography('@article{a, title = {A}}', 'bibtex');
    expect(r).toEqual({ format: 'bibtex', records: [], warnings: [], errors: [{ entry: 'the file', message: 'Maximum call stack size exceeded' }] });
  });
});
