import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkView } from '@researchbase/domain/client';

// PDF.js draws in the application's own tests; here it is what is opened, when, and what is kept.
const state = { opened: [] as string[], closed: [] as string[], now: 0, most: 0 };
vi.mock('../reader/pdf/pdfjs', () => ({
  openPdf: (bytes: Uint8Array) => {
    const name = String(bytes[0]);
    state.opened.push(name);
    state.most = Math.max(state.most, ++state.now);
    return { promise: bytes[0] === 99 ? Promise.reject(new Error('broken')) : Promise.resolve({ numPages: 3, name }), destroy: async () => { state.now--; state.closed.push(name); } };
  },
}));
vi.mock('../reader/pdf/regionPicture', () => ({ regionPicture: async (p: { name: string }, page: number) => `${p.name}-${page}` }));

const rect = { x: 0, y: 0, w: 1, h: 1 };
const paper = (group?: object) => ({ work: { id: 'w' }, versions: [], ...(group ? { group } : {}) }) as unknown as WorkView;
const file = (n: number) => ({ bytes: new Uint8Array([n]), fileName: 'a.pdf' });
// A group's file 7 is shared for internal reading alone.
const source = () => ({ readVersion: vi.fn(async (id: string) => file(Number(id))), groupOpenVersion: vi.fn(async (_w: string, _p: string, id: string) => ({ ...file(Number(id)), internalOnly: id === '7' })) });
const yes = () => true;

let drawPart: typeof import('./drawPart').drawPart;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.resetModules();
  Object.assign(state, { opened: [], closed: [], now: 0, most: 0 });
  ({ drawPart } = await import('./drawPart'));
});
afterEach(() => { vi.useRealTimers(); });

describe('parts of papers on a page (REQ-WIKI-04)', () => {
  it('opens one file at a time and once for several parts, closes it, and draws nothing twice', async () => {
    const s = source();
    const all = await Promise.all([drawPart(s, paper(), '1', { page: 1, rect }, yes), drawPart(s, paper(), '1', { page: 2, rect }, yes), drawPart(s, paper(), '2', { page: 1, rect }, yes)]);
    expect(all).toEqual(['1-1', '1-2', '2-1'].map((x) => ({ url: `data:image/png;base64,${x}`, internalOnly: false })));
    expect([state.opened, state.most]).toEqual([['1', '2'], 1]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.closed).toEqual(['1', '2']);
    await drawPart(s, paper(), '1', { page: 2, rect }, yes);
    expect(state.opened).toHaveLength(2);
    await drawPart(s, paper(), '1', { page: 2, rect: { ...rect, w: 0.5 } }, yes);
    expect(state.opened).toHaveLength(3);
  });

  it('does nothing for a part that is no longer shown, and goes on after one that failed', async () => {
    const s = source();
    const failed = drawPart(s, paper(), '99', { page: 1, rect }, yes);
    const gone = drawPart(s, paper(), '1', { page: 1, rect }, () => false);
    const beyond = drawPart(s, paper(), '2', { page: 4, rect }, yes);
    await expect(failed).rejects.toThrow('broken');
    await expect(gone).resolves.toBeNull();
    await expect(beyond).rejects.toThrow('This version has no page 4.');
    expect(s.readVersion.mock.calls.map(([v]) => v)).toEqual(['99', '2']);
  });

  it('asks the group for its file again each time, and keeps no picture of it', async () => {
    const s = source();
    const group = { workspaceId: 'ws', workId: 'theirs' };
    await drawPart(s, paper(group), '5', { page: 1, rect }, yes);
    await vi.advanceTimersByTimeAsync(5_000);
    s.groupOpenVersion.mockRejectedValueOnce(new Error('It is no longer shared with you.'));
    await expect(drawPart(s, paper(group), '5', { page: 1, rect }, yes)).rejects.toThrow('no longer shared');
    expect(s.groupOpenVersion.mock.calls).toEqual([['ws', 'theirs', '5'], ['ws', 'theirs', '5']]);
    expect(s.readVersion).not.toHaveBeenCalled();
  });

  it('says which pictures come from a file shared for internal reading alone, also when the file stays open (R7-2-01)', async () => {
    const s = source();
    const group = { workspaceId: 'ws', workId: 'theirs' };
    expect(await drawPart(s, paper(group), '7', { page: 1, rect }, yes)).toEqual({ url: 'data:image/png;base64,7-1', internalOnly: true });
    expect(await drawPart(s, paper(group), '7', { page: 2, rect }, yes)).toEqual({ url: 'data:image/png;base64,7-2', internalOnly: true });
    expect(await drawPart(s, paper(group), '5', { page: 1, rect }, yes)).toEqual({ url: 'data:image/png;base64,5-1', internalOnly: false });
    expect(state.opened).toEqual(['7', '5']);
  });
});
