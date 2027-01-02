// @vitest-environment node
import { cues, cutter, srt, vtt, walkthroughManifest, zoomExpr } from './assemble.ts';
import { spoken, words } from './speech.ts';

describe('cutting the time spent making narration', () => {
  it('maps recording time to video time around merged cuts', () => {
    const { out, cuts } = cutter([{ from: 10, to: 12 }, { from: 11, to: 13 }, { from: 20, to: 21 }]);
    expect(cuts).toEqual([{ from: 10, to: 13 }, { from: 20, to: 21 }]);
    expect(out(5)).toBe(5);
    expect(out(11)).toBe(10); // inside a cut: the cut's start
    expect(out(13)).toBe(10);
    expect(out(19)).toBe(16);
    expect(out(30)).toBe(26);
  });
  it('changes nothing without cuts', () => {
    expect(cutter([]).out(42.5)).toBe(42.5);
  });
});

describe('captions', () => {
  it('keeps a short line whole, over its full time', () => {
    expect(cues('Import brings papers in.', 3, 2)).toEqual([{ from: 3, to: 5, text: 'Import brings papers in.' }]);
  });
  it('splits a long line at sentence ends first, each part at most two lines of 42', () => {
    const text = 'ResearchBase keeps your papers, notes and highlights on your own computer. Nothing leaves it unless you ask, and everything works offline.';
    const list = cues(text, 0, 10);
    expect(list.length).toBe(2);
    expect(list[0]!.text.replace('\n', ' ')).toBe('ResearchBase keeps your papers, notes and highlights on your own computer.');
    for (const c of list) for (const line of c.text.split('\n')) expect(line.length).toBeLessThanOrEqual(44);
    expect(list[0]!.from).toBe(0);
    expect(list.at(-1)!.to).toBeCloseTo(10, 6);
    expect(list[1]!.from).toBeCloseTo(list[0]!.to, 6);
  });
  it('writes WebVTT and SRT times', () => {
    const c = [{ from: 61.5, to: 3723.004, text: 'a' }];
    expect(vtt(c)).toBe('WEBVTT\n\n1\n00:01:01.500 --> 01:02:03.004\na\n');
    expect(srt(c)).toBe('1\n00:01:01,500 --> 01:02:03,004\na\n');
  });
});

describe('zoom', () => {
  it('is nothing without zoom events', () => {
    expect(zoomExpr([], 1920, 1080)).toBeNull();
  });
  it('eases in and out of each zoom, centred on its control and kept inside the frame', () => {
    const z = zoomExpr([{ from: 2, to: 6, cx: 300, cy: 200, factor: 2 }], 1920, 1080)!;
    const at = (expr: string, T: number, zoom = 1) => Function('T', 'zoom', 'iw', 'ih', 'clip', `return ${expr}`)(T, zoom, 1920, 1080, (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))) as number;
    expect(at(z.z, 0)).toBe(1);
    expect(at(z.z, 4)).toBeCloseTo(2, 6);
    expect(at(z.z, 2.3)).toBeGreaterThan(1);
    expect(at(z.z, 2.3)).toBeLessThan(2);
    expect(at(z.z, 7)).toBe(1);
    // Centred on (300, 200) at zoom 2: the window is 960 × 540, so x = 300 - 480 < 0 is held at 0.
    expect(at(z.x, 4, 2)).toBe(0);
    expect(at(z.y, 4, 2)).toBe(0);
  });
});

describe('the narrator’s words', () => {
  it('says names the way they are said, and keeps the caption', () => {
    expect(spoken('Import BibTeX or a DOI into ResearchBase, then press Ctrl+K.')).toBe('Import bib tech or a D O I into Research Base, then press Control+K.');
    expect(spoken('Settings › Backup')).toBe('Settings, then Backup');
    expect(spoken('Versions up to 1.0.0-rc.6, and 45.8.2, at 127.0.0.1.')).toBe('Versions up to 1 point 0 point 0, release candidate 6, and 45 point 8 point 2, at 127 dot 0 dot 0 dot 1.');
  });
  it('counts words, not signs', () => {
    expect(words('Ctrl + K — opens it.')).toBe(4);
  });
});

describe('the walkthrough’s manifest (D-144)', () => {
  const part = (id: string, title: string, words: number, build = 'packaged') => ({ id, title, seconds: 0, build, words, files: { [`${id}.mp4`]: id.repeat(4) } });
  it('names each part’s MP4, a chapter where each part starts, and the build', () => {
    const m = walkthroughManifest('walkthrough', [part('00-a', 'A', 100), part('01-b', 'B', 50)], [0, 72.1667], 158.26, { 'walkthrough.mp4': 'f' });
    expect(m.parts).toEqual([{ id: '00-a', mp4: '00-a00-a00-a00-a' }, { id: '01-b', mp4: '01-b01-b01-b01-b' }]);
    expect(m.chapters).toEqual([{ at: 0, title: 'A' }, { at: 72.2, title: 'B' }]);
    expect([m.seconds, m.build, m.words, m.wordsPerMinute]).toEqual([158.3, 'packaged', 150, 57]);
    expect(m.files).toEqual({ 'walkthrough.mp4': 'f' });
  });
  it('says when its parts come from different builds', () => {
    expect(walkthroughManifest('w', [part('00-a', 'A', 1), part('01-b', 'B', 1, 'development')], [0, 1], 2, {}).build).toBe('packaged+development');
  });
});
