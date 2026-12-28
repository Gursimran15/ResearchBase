import { describe, expect, it } from 'vitest';
import type { CoreSnapshot } from '@researchbase/domain/client';
import type { RbBridge } from './bridge';
import { RemoteCore } from './remoteCore';

/** A bridge with a scripted core: the first projection, then answers by method. */
function bridge(answers: Record<string, () => unknown>) {
  let emit: (e: unknown) => void = () => {};
  const rb: RbBridge = {
    call: async (method) => ({ t: 'result', id: 1, ok: true, value: answers[method]?.() }),
    onEvent: (cb) => { emit = cb; },
    openExternal: async () => false,
    info: async () => ({}),
    printPdf: async () => null,
  };
  return { rb, emit: (e: unknown) => emit(e) };
}

const snapshot = { rev: 1, works: [], notices: [] } as unknown as CoreSnapshot;
const work = { id: 'w1', title: 'Trash test' };

describe('RemoteCore', () => {
  it('gives a new snapshot when only the Trash list changed, so screens show it (review M1-12)', async () => {
    let trash: unknown[] = [work];
    const { rb, emit } = bridge({ trashedWorks: () => trash, restoreFromTrash: () => undefined });
    const ready = RemoteCore.connect(rb);
    emit({ t: 'ready', snapshot });
    const core = await ready;
    await new Promise((r) => setTimeout(r, 0));
    expect(core.trashedWorks()).toEqual([work]);
    const before = core.getSnapshot();
    expect(core.getSnapshot()).toBe(before);
    let notified = 0;
    core.subscribe(() => notified++);
    trash = [];
    await core.restoreFromTrash('w1');
    expect(core.trashedWorks()).toEqual([]);
    expect(notified).toBeGreaterThan(0);
    expect(core.getSnapshot()).not.toBe(before);
    expect(core.getSnapshot().works).toBe(before.works);
  });

  it('repeats no refusal as a notice for a dialog that shows it in place, and notices others (review M10-10)', async () => {
    let emit: (e: unknown) => void = () => {};
    const rb: RbBridge = {
      call: async () => ({ t: 'result', id: 1, ok: false, error: { code: 'refused', message: 'Zotero is not reachable.' } }),
      onEvent: (cb) => { emit = cb; },
      openExternal: async () => false,
      info: async () => ({}),
      printPdf: async () => null,
    };
    const ready = RemoteCore.connect(rb);
    emit({ t: 'ready', snapshot });
    const core = await ready;
    // Calls made by connecting itself are refused too; only what follows is counted.
    await new Promise((r) => setTimeout(r, 0));
    const before = core.getSnapshot().notices.length;
    await expect(core.planZotero({ library: 'users/0', collectionKeys: null })).rejects.toThrow('Zotero is not reachable.');
    await expect(core.lookupIdentifier('10.1234/x')).rejects.toThrow();
    // The first-start dialog shows its own refusal too (review M11-13).
    await expect(core.completeOnboarding('local')).rejects.toThrow();
    expect(core.getSnapshot().notices).toHaveLength(before);
    await expect(core.trashWorks(['w1'])).rejects.toThrow();
    expect(core.getSnapshot().notices.slice(before).map((n) => n.kind)).toEqual(['error']);
  });

  it('adds a version in parts through versionBegin, and tells the outcome (REQ-LIB-08)', async () => {
    const calls: { method: string; args: unknown[] }[] = [];
    let end: { ok: boolean; value?: unknown; error?: { code: string; message: string } } = { ok: true, value: { workId: 'w1', duplicate: false } };
    let emit: (e: unknown) => void = () => {};
    const rb: RbBridge = {
      call: async (method, args) => {
        calls.push({ method, args: args as unknown[] });
        if (method === 'versionBegin') return { t: 'result', id: 1, ok: true, value: 'u1' };
        if (method === 'importEnd') return { t: 'result', id: 1, ...end } as never;
        // Asked when connecting: an empty Trash.
        if (method === 'trashedWorks') return { t: 'result', id: 1, ok: true, value: [] };
        return { t: 'result', id: 1, ok: true, value: undefined };
      },
      onEvent: (cb) => { emit = cb; },
      openExternal: async () => false,
      info: async () => ({}),
      printPdf: async () => null,
    };
    const ready = RemoteCore.connect(rb);
    emit({ t: 'ready', snapshot });
    const core = await ready;
    await new Promise((r) => setTimeout(r, 0));
    const size = 9 * 1024 * 1024; // two parts of at most 8 MB
    const file = { name: 'Revised.pdf', size, slice: async (a: number, b: number) => new ArrayBuffer(b - a) };
    calls.length = 0;
    expect(await core.addVersion('w1', file)).toEqual({ ok: true, duplicate: false });
    expect(calls.map((c) => c.method)).toEqual(['versionBegin', 'importChunk', 'importChunk', 'importEnd']);
    expect(calls[0]!.args).toEqual(['w1', 'Revised.pdf', size]);
    expect(core.getSnapshot().notices.at(-1)!.text).toMatch(/Revised\.pdf added as a new version/);
    end = { ok: true, value: { workId: 'w1', duplicate: true } };
    expect(await core.addVersion('w1', file)).toEqual({ ok: true, duplicate: true });
    expect(core.getSnapshot().notices.at(-1)!.text).toMatch(/already a version of this paper/);
    end = { ok: false, error: { code: 'refused', message: 'Revised.pdf is already the PDF of “Other”.' } };
    expect(await core.addVersion('w1', file)).toEqual({ ok: false, reason: 'Revised.pdf is already the PDF of “Other”.' });
    expect(core.getSnapshot().notices.at(-1)!.text).toBe('Revised.pdf is already the PDF of “Other”.');
    // Too large: refused before anything is sent.
    calls.length = 0;
    expect(await core.addVersion('w1', { ...file, size: 600 * 1024 * 1024 })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });
});
