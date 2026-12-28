// openPdf with a stand-in for PDF.js and for the browser's Worker (review M8-07): a worker that fails to start refuses
// the file with a message, nothing is parsed on the window's thread, and everything is released; a worker error after
// the document opened is not hidden.
const state = vi.hoisted(() => ({
  resolve: null as null | ((v: unknown) => void),
  getDocumentOptions: null as null | Record<string, unknown>,
  taskDestroyed: 0,
  pdfWorkerDestroyed: 0,
}));
vi.mock('pdfjs-dist', () => {
  class PDFWorker {
    constructor(public opts: { port: unknown }) {}
    destroy() { state.pdfWorkerDestroyed++; }
  }
  return {
    version: 'test',
    PDFWorker,
    getDocument: (opts: Record<string, unknown>) => {
      state.getDocumentOptions = opts;
      return {
        promise: new Promise((res) => { state.resolve = res; }),
        destroy: async () => { state.taskDestroyed++; },
      };
    },
  };
});
vi.mock('pdfjs-dist/build/pdf.worker.mjs?url', () => ({ default: 'app://rb/assets/pdf.worker.mjs' }));

class FakeWorker extends EventTarget {
  static last: FakeWorker | null = null;
  terminated = false;
  constructor(public url: string, public opts: WorkerOptions) {
    super();
    FakeWorker.last = this;
  }
  terminate() { this.terminated = true; }
  /** Dispatch an error as the browser does; true when nobody prevented its default (it reaches the console). */
  fail(): boolean {
    return this.dispatchEvent(new Event('error', { cancelable: true }));
  }
}

// A module, for the top-level await below (the file imports nothing statically: the mocks come first).
export {};
const { openPdf } = await import('./pdfjs');

beforeEach(() => {
  vi.stubGlobal('Worker', FakeWorker);
  state.resolve = null;
  state.taskDestroyed = 0;
  state.pdfWorkerDestroyed = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe('openPdf', () => {
  it('gives each document its own module worker as PDF.js’s port, with WebAssembly off', () => {
    openPdf(new Uint8Array([1, 2, 3]));
    const w = FakeWorker.last!;
    expect(w.url).toBe('app://rb/assets/pdf.worker.mjs');
    expect(w.opts.type).toBe('module');
    const opts = state.getDocumentOptions!;
    expect((opts.worker as { opts: { port: unknown } }).opts.port).toBe(w);
    expect(opts.useWasm).toBe(false);
  });

  it('refuses the file when its worker cannot start, and releases everything', async () => {
    const { promise } = openPdf(new Uint8Array([1]));
    const w = FakeWorker.last!;
    const reachedConsole = w.fail();
    await expect(promise).rejects.toThrow('Its reader could not be started.');
    expect(reachedConsole).toBe(false);
    expect(w.terminated).toBe(true);
    expect(state.taskDestroyed).toBe(1);
    expect(state.pdfWorkerDestroyed).toBe(1);
  });

  it('does not hide a worker error after the document opened', async () => {
    const { promise } = openPdf(new Uint8Array([1]));
    const w = FakeWorker.last!;
    state.resolve!({ numPages: 1 });
    await expect(promise).resolves.toEqual({ numPages: 1 });
    expect(w.fail()).toBe(true);
    expect(w.terminated).toBe(false);
  });
});
