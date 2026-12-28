import { keepUiPrefs, restoreUiPrefs, type PrefStore } from './uiPrefs';

/** Interface preferences kept by the core across launches (review M15-06). */
function fakeStore(initial: Record<string, string> = {}) {
  const kept: Record<string, string> = { ...initial };
  const patches: Record<string, string | null>[] = [];
  const store: PrefStore = {
    getUiPrefs: async () => ({ ...kept }),
    setUiPrefs: async (p) => {
      patches.push(p);
      for (const [k, v] of Object.entries(p)) {
        if (v === null) delete kept[k];
        else kept[k] = v;
      }
    },
  };
  return { store, kept, patches };
}

beforeEach(() => localStorage.clear());
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('interface preferences', () => {
  it('puts the kept preferences back before anything reads them, and only researchbase.* ones', async () => {
    const { store } = fakeStore({ 'researchbase.reader.fit': '0', 'researchbase.rail': 'collapsed', 'elsewhere.key': 'x' });
    await restoreUiPrefs(store);
    expect([localStorage.getItem('researchbase.reader.fit'), localStorage.getItem('researchbase.rail'), localStorage.getItem('elsewhere.key')]).toEqual(['0', 'collapsed', null]);
  });

  it('leaves the defaults when the core cannot answer', async () => {
    await restoreUiPrefs({ getUiPrefs: () => Promise.reject(new Error('core gone')), setUiPrefs: async () => undefined });
    expect(localStorage.length).toBe(0);
  });

  it('sends later changes to the core, gathered, including removals; not other keys, and not over-long values', async () => {
    const { store, kept, patches } = fakeStore();
    const stop = keepUiPrefs(store);
    try {
      localStorage.setItem('researchbase.reader.zoom', '16');
      localStorage.setItem('researchbase.reader.zoom', '17');
      localStorage.setItem('researchbase.panel.x', '300');
      localStorage.setItem('elsewhere', '1');
      // Nothing is sent until this task ends; then the changes go together.
      expect(patches).toEqual([]);
      await settle();
      expect(patches).toEqual([{ 'researchbase.reader.zoom': '17', 'researchbase.panel.x': '300' }]);
      localStorage.removeItem('researchbase.panel.x');
      localStorage.setItem('researchbase.big', 'x'.repeat(20_001));
      await settle();
      expect(kept).toEqual({ 'researchbase.reader.zoom': '17' });
      // Clearing the storage removes the kept preferences too.
      localStorage.clear();
      await settle();
      expect(kept).toEqual({});
    } finally {
      stop();
    }
  });

  it('sends what is pending when the page is hidden in the same task, and stops cleanly', async () => {
    const { store, kept } = fakeStore();
    const stop = keepUiPrefs(store);
    localStorage.setItem('researchbase.wiki.mode', 'read');
    window.dispatchEvent(new Event('pagehide'));
    expect(kept).toEqual({ 'researchbase.wiki.mode': 'read' });
    stop();
    localStorage.setItem('researchbase.wiki.mode', 'edit');
    await settle();
    expect(kept).toEqual({ 'researchbase.wiki.mode': 'read' });
  });

  it('replaces entries left from before a restore, instead of sending them to the restored library (review M16-09)', async () => {
    localStorage.setItem('researchbase.rail', 'open');
    localStorage.setItem('researchbase.old.only', 'x');
    localStorage.setItem('elsewhere', 'kept');
    const { store, kept } = fakeStore({ 'researchbase.rail': 'collapsed' });
    await restoreUiPrefs(store);
    expect([localStorage.getItem('researchbase.rail'), localStorage.getItem('researchbase.old.only'), localStorage.getItem('elsewhere')]).toEqual(['collapsed', null, 'kept']);
    const stop = keepUiPrefs(store);
    try {
      localStorage.setItem('researchbase.zoom', '16');
      await settle();
      expect(kept).toEqual({ 'researchbase.rail': 'collapsed', 'researchbase.zoom': '16' });
    } finally {
      stop();
    }
  });

  it('sends a change of more entries than the core takes at once in parts, and reports a refusal (review M16-09)', async () => {
    const { store, patches } = fakeStore();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stop = keepUiPrefs(store);
    try {
      for (let i = 0; i < 230; i++) localStorage.setItem(`researchbase.k${i}`, String(i));
      await settle();
      await settle();
      expect(patches.map((p) => Object.keys(p).length)).toEqual([100, 100, 30]);
      const refusing = keepUiPrefs({ getUiPrefs: async () => ({}), setUiPrefs: () => Promise.reject(new Error('too many preferences')) });
      localStorage.setItem('researchbase.one', '1');
      await settle();
      await settle();
      refusing();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('too many preferences'));
    } finally {
      stop();
      warn.mockRestore();
    }
  });

  it('on pagehide sends a change at once even while an earlier one is unanswered (review M18-06)', async () => {
    const calls: Record<string, string | null>[] = [];
    // The core never answers the first call before the window goes.
    const store: PrefStore = { getUiPrefs: async () => ({}), setUiPrefs: (p) => { calls.push(p); return calls.length === 1 ? new Promise<void>(() => undefined) : Promise.resolve(); } };
    const stop = keepUiPrefs(store);
    try {
      localStorage.setItem('researchbase.a', '1');
      await settle();
      expect(calls).toHaveLength(1);
      for (let i = 0; i < 150; i++) localStorage.setItem(`researchbase.b${i}`, String(i));
      window.dispatchEvent(new Event('pagehide'));
      // In the same task: both parts of the later change were sent.
      expect(calls.map((c) => Object.keys(c).length)).toEqual([1, 100, 50]);
    } finally {
      stop();
    }
  });

  it('on pagehide also sends the later parts of an earlier change still waiting behind its first (review M19-13)', async () => {
    const calls: Record<string, string | null>[] = [];
    const store: PrefStore = { getUiPrefs: async () => ({}), setUiPrefs: (p) => { calls.push(p); return calls.length === 1 ? new Promise<void>(() => undefined) : Promise.resolve(); } };
    const stop = keepUiPrefs(store);
    try {
      // A change of 250 entries: its first part is sent and never answered; two parts wait behind it.
      for (let i = 0; i < 250; i++) localStorage.setItem(`researchbase.c${i}`, String(i));
      await settle();
      expect(calls.map((c) => Object.keys(c).length)).toEqual([100]);
      window.dispatchEvent(new Event('pagehide'));
      expect(calls.map((c) => Object.keys(c).length)).toEqual([100, 100, 50]);
      expect(new Set(calls.flatMap((c) => Object.keys(c))).size).toBe(250);
    } finally {
      stop();
    }
  });

  it('sends the parts one after another and stops at the first refused (review M17-06)', async () => {
    const sent: number[] = [];
    let calls = 0;
    const store: PrefStore = {
      getUiPrefs: async () => ({}),
      setUiPrefs: async (p) => {
        calls++;
        // The core refuses the second part; the third is never sent.
        if (calls === 2) throw new Error('refused');
        sent.push(Object.keys(p).length);
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stop = keepUiPrefs(store);
    try {
      for (let i = 0; i < 250; i++) localStorage.setItem(`researchbase.s${i}`, String(i));
      for (let i = 0; i < 5; i++) await settle();
      expect([sent, calls]).toEqual([[100], 2]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('refused'));
      // The part never sent goes with the next change (review M18-06); the refused one does not come back.
      localStorage.setItem('researchbase.next', 'x');
      for (let i = 0; i < 5; i++) await settle();
      expect(sent).toEqual([100, 51]);
    } finally {
      stop();
      warn.mockRestore();
    }
  });
});
