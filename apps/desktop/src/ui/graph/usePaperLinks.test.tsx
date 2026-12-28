import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CoreClient, CoreSnapshot } from '@researchbase/domain/client';
import type { PaperLinks } from '@researchbase/domain/graph/links';
import { usePaperLinksOf } from './usePaperLinks';

const links = (listed: string): PaperLinks => ({ edges: [], listed: [listed] });
const snap = (o: object = {}) => ({ citationsRev: 1, nuggetLinks: NONE, aiFragments: NONE, settings: NONE, projects: NONE, works: NONE, mergedPapers: NONE, ...o }) as unknown as CoreSnapshot;
const NONE: never[] = [];

describe('what is known between papers is asked when it can have changed', () => {
  it('again for other papers, new citations, links, proposals or rules, and not for anything else', async () => {
    const paperLinks = vi.fn(async (ids: readonly string[]) => links(ids[0]!));
    const core = { paperLinks } as Pick<CoreClient, 'paperLinks'>;
    const { result, rerender } = renderHook(({ s, ids }) => usePaperLinksOf(core, s, ids, 'no'), { initialProps: { s: snap(), ids: ['a'] } });
    expect(result.current.state).toBe('asking');
    await waitFor(() => expect(result.current).toMatchObject({ state: 'answered', listed: ['a'] }));
    const times = async (s: CoreSnapshot, ids = ['a']) => { const n = paperLinks.mock.calls.length; await act(async () => rerender({ s, ids })); return paperLinks.mock.calls.length - n; };
    expect(await times(snap())).toBe(0);
    expect(await times(snap({ notices: [1] }))).toBe(0);
    for (const o of [{ citationsRev: 2 }, { nuggetLinks: [1] }, { aiFragments: [1] }, { settings: [1] }, { projects: [1] }]) {
      expect(await times(snap(o)), Object.keys(o)[0]).toBe(1);
      await times(snap());
    }
    // A change of a paper asks once, after a pause (review M39-06).
    for (const o of [{ works: [1] }, { mergedPapers: [1] }]) {
      const n = paperLinks.mock.calls.length;
      expect(await times(snap(o)), Object.keys(o)[0]).toBe(0);
      expect(await times(snap({ ...o, works: [2] }))).toBe(0);
      await waitFor(() => expect(paperLinks.mock.calls.length).toBe(n + 1), { timeout: 10_000 });
      await times(snap());
      await waitFor(() => expect(paperLinks.mock.calls.length).toBe(n + 2), { timeout: 10_000 });
    }
    expect(await times(snap(), ['b'])).toBe(1);
    await waitFor(() => expect(result.current.listed).toEqual(['b']));
  });

  it('an answer that comes late does not take the place of a newer one, and a failure is said, not taken for no links (review M39-02)', async () => {
    const waiting: { id: string; ok: (l: PaperLinks) => void; no: (e: Error) => void }[] = [];
    const core = { paperLinks: (ids: readonly string[]) => new Promise<PaperLinks>((ok, no) => waiting.push({ id: ids[0]!, ok, no })) } as Pick<CoreClient, 'paperLinks'>;
    const s = snap();
    const { result, rerender } = renderHook(({ ids }) => usePaperLinksOf(core, s, ids, 'no'), { initialProps: { ids: ['a'] } });
    rerender({ ids: ['b'] });
    await act(async () => waiting[1]!.ok(links('b')));
    await act(async () => waiting[0]!.ok(links('a')));
    expect(result.current.listed).toEqual(['b']);
    rerender({ ids: ['c'] });
    expect(result.current).toEqual({ edges: [], listed: [], state: 'asking' });
    await act(async () => waiting[2]!.no(new Error('gone')));
    expect(result.current).toEqual({ edges: [], listed: [], state: 'failed', why: 'gone' });
  });
});
