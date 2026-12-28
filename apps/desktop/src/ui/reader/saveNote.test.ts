import { describe, expect, it, vi } from 'vitest';
import type { AiFragment } from '@researchbase/domain/types';
import { buildPageText, type PageTextMap } from '@researchbase/domain/pdftext';
import { readingPieces } from '@researchbase/domain/ai/pieces';
import { unitsOf, type ReaderCtxValue } from './context';
import { saveQa } from './saveNote';

// A PDF of one page without headings: it is read as a page.
const text = 'We assume a steady load on every machine. The cache keeps what was used last.';
const map: PageTextMap = { schema: 1, rule: 'rb-text-1', extractor: { library: 'pdfjs-dist', version: 'test' }, pageCount: 1, pages: [buildPageText(1, [0, 0, 612, 792], 0, [{ str: text, dir: 'ltr', transform: [10, 0, 0, 10, 72, 720], width: 400, height: 10, hasEOL: false }])] };
const pieces = readingPieces(map, 'version-1');
const part = pieces[0]!.id;
const start = text.indexOf('The cache');
const fragment = (o: Partial<AiFragment>) => ({ id: 'f', model: 'test-model', checked: false, text: 'It keeps the last.', versionId: 'version-1', pieceIds: [part], quote: { pieceId: 'page-1', text: 'The cache keeps what was used last.', verified: true, at: { page: 1, start, end: text.length } }, ...o }) as AiFragment;
function reader() {
  // Through the paper's history (review R5-2-05): the reader's addMarks, not the core directly.
  const addMarks = vi.fn(async (inputs: readonly { body: string; anchor: { quote?: string; versionId: string }; audience: unknown; category: string }[]) => inputs.map(() => 'note-1'));
  const r = { core: {}, addMarks, wv: { work: { id: 'work-1' } }, doc: null, pdf: { map }, versionId: 'version-1', units: unitsOf(pieces), unitsAt: () => [part] } as unknown as ReaderCtxValue;
  return { r, saved: () => addMarks.mock.calls[0]![0][0]! };
}

describe('a question and its answer as the reader’s own note (READ-PTWO-07)', () => {
  it('holds the question, the reader’s answer and the passages, tied to the first of them, and is private', async () => {
    const { r, saved } = reader();
    await saveQa(r, part, { question: ' What is kept? ', own: 'The last.', passages: [fragment({ text: 'a judgement of the model' })] });
    expect(saved()).toMatchObject({ anchor: { versionId: 'version-1', quote: 'The cache keeps what was used last.' }, audience: { kind: 'private' }, category: 'note' });
    expect(saved().body).toBe('Q: What is kept?\nA: The last.\nIn the paper: “The cache keeps what was used last.” (Page 1)');
  });

  it('says which model answered and whether the reader checked it', async () => {
    const { r, saved } = reader();
    await saveQa(r, part, { question: 'What is kept?', answers: [fragment({ checked: true }), fragment({ text: 'Perhaps more.', quote: { pieceId: 'page-1', text: 'not in it', verified: false } })] });
    expect(saved().body.split('\n')).toEqual(['Q: What is kept?', 'A (test-model, checked by me): It keeps the last.', '   “The cache keeps what was used last.” (Page 1)', 'A (test-model, not checked by me): Perhaps more.']);
  });

  it('takes a picture address or a tag of the model and of the paper as words (review M32-06)', async () => {
    const { r, saved } = reader();
    await saveQa(r, part, { question: 'What?', answers: [fragment({ text: '![x](https://x.example/p)', quote: { pieceId: 'page-1', text: '<img src="y">', verified: true, at: { page: 1, start, end: text.length } } })] });
    expect(saved().body.split('\n')).toEqual(['Q: What?', 'A (test-model, not checked by me): ! [x](https://x.example/p)', '   “< img src="y">” (Page 1)']);
  });

  it('a question the model asked is taken as words too, the reader’s own stays as typed (review M33-04)', async () => {
    const { r, saved } = reader();
    await saveQa(r, part, { question: 'See ![x](https://x.example/p)?', askedByModel: true, own: 'Mine ![y](z)' });
    expect(saved().body).toBe('Q: See ! [x](https://x.example/p)?\nA: Mine ![y](z)');
    const own = reader();
    await saveQa(own.r, part, { question: 'My ![x](y)?', own: 'So.' });
    expect(own.saved().body).toBe('Q: My ![x](y)?\nA: So.');
  });

  it('a line that does not fit is left out whole: half of it could not be told from the reader’s words', async () => {
    const { r, saved } = reader();
    await saveQa(r, part, { question: 'Q', answers: [fragment({ text: 'a'.repeat(15_000) }), fragment({ text: 'b'.repeat(15_000) })], remark: 'End' });
    expect(saved().body.length).toBeLessThanOrEqual(20_000);
    expect([saved().body.includes('a'.repeat(15_000)), saved().body.includes('bbb'), saved().body.endsWith('\nEnd')]).toEqual([true, false, true]);
  });

  it('without a passage in this version is tied to where the part begins', async () => {
    const { r, saved } = reader();
    await saveQa(r, part, { question: 'Why?', own: 'So.', passages: [fragment({ versionId: 'version-0' })], remark: '(Not checked by AI)' });
    expect(text.startsWith(saved().anchor.quote!)).toBe(true);
    expect(saved().body).toMatch(/^Q: Why\?\nA: So\.\nIn the paper: .*\n\(Not checked by AI\)$/);
  });
});
