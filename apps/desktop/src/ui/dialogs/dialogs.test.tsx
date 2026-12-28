import { act, fireEvent, screen, within, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SimulatedCore } from '../../demo/simulatedCore';
import { renderLib } from './testHarness';
import { CoreProvider } from '../core';
import { NavProvider } from '../nav';
import { CoreError } from '../../remote/remoteCore';
import { ExportEverythingDialog } from './ExportEverythingDialog';
import { inParts } from './saveArchive';
import { saveEnded } from '../../remote/savedFiles';
import { remoteFake } from '../groups/testCore';
import { ExportDialog } from './ExportDialog';
import { ShareFileDialog } from './ShareFileDialog';
import { ZoteroDialog } from './ZoteroDialog';
import { PaperAiRule, PaperDetails } from './PaperDetails';
import { ImportDialog } from './ImportDialog';
import { WorkDetailsDialog } from './WorkDetailsDialog';
import type { CoreSnapshot } from '@researchbase/domain/client';

beforeEach(() => localStorage.clear());

const NOTHING_WRITTEN = { projects: [], collections: [], memberships: [], tags: [], savedSearches: [], versions: [], annotations: [], notes: [], readers: [], nuggets: [], nuggetLinks: [], problems: [], ideas: [], tables: [], pages: [], mergedPapers: [], groupPapers: [] };

describe('ExportDialog', () => {
  it('produces the same keys whatever the order', () => {
    const { unmount } = renderLib(<ExportDialog workIds={['w-lattice', 'w-hashring']} onClose={() => {}} />);
    const a = screen.getByTestId('export-preview').textContent!;
    unmount();
    renderLib(<ExportDialog workIds={['w-hashring', 'w-lattice']} onClose={() => {}} />);
    const b = screen.getByTestId('export-preview').textContent!;
    const keys = (t: string) => [...t.matchAll(/@\w+\{([^,]+),/g)].map((m) => m[1]).sort();
    expect(keys(a)).toHaveLength(2);
    expect(keys(a)).toEqual(keys(b));
  });

  it('switches to a compilable TeX document and offers to keep proposed keys', async () => {
    const core = new SimulatedCore({ persist: false });
    renderLib(<ExportDialog workIds={['w-nokey', 'w-lattice']} onClose={() => {}} />, core);
    expect(screen.getByRole('region', { name: 'Export warnings' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'TeX citations' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Compilable document' }));
    expect(screen.getByTestId('export-preview').textContent).toContain('\\documentclass');
    fireEvent.click(screen.getByRole('button', { name: /Keep 1 proposed key/ }));
    await act(async () => {});
    expect(core.getSnapshot().works.find((w) => w.work.id === 'w-nokey')!.work.citationKey).not.toBe('');
  });
});

describe('ExportDialog: the citation check before export (Run 4 W1.8)', () => {
  it('lists template placeholders and missing details with a fix for each, and still exports', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.updateWork('w-lattice', { venue: "Conference acronym 'XX", year: null });
    renderLib(<ExportDialog workIds={['w-lattice', 'w-hashring']} onClose={() => {}} />, core);
    const check = screen.getByRole('region', { name: 'Citation check' });
    expect(check.textContent).toMatch(/1 entry needs a look/);
    expect(check.textContent).toMatch(/acmart template/);
    expect(check.textContent).toMatch(/There is no year/);
    // The export is not blocked.
    expect(screen.getByTestId('export-preview').textContent).toMatch(/@\w+\{/);
    fireEvent.click(within(check).getByRole('button', { name: /^Fix / }));
    expect(await screen.findByRole('dialog', { name: /details/i })).toBeInTheDocument();
  });

  it('says nothing when every entry is complete', () => {
    renderLib(<ExportDialog workIds={['w-hashring']} onClose={() => {}} />);
    expect(screen.queryByRole('region', { name: 'Citation check' })).toBeNull();
  });
});

describe('ExportDialog: interchange formats (REQ-EXP-05)', () => {
  it('writes RIS, CSL-JSON, CSV, JSON and Markdown with each format’s note and file name', () => {
    renderLib(<ExportDialog workIds={['w-lattice', 'w-hashring']} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Other format' }));
    expect(screen.queryByRole('radiogroup', { name: 'Dialect' })).toBeNull();
    const preview = () => screen.getByTestId('export-preview').textContent!;
    const pick = (v: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Format' }), { target: { value: v } });
    expect(preview().match(/^TY {2}- /gm)).toHaveLength(2);
    expect(screen.getByRole('button', { name: /Save references\.ris/ })).toBeInTheDocument();
    expect(screen.getByText(/page ranges are written as start and end page/)).toBeInTheDocument();
    pick('csl-json');
    expect(JSON.parse(preview())).toHaveLength(2);
    pick('csv');
    expect(preview().split('\n')[0]).toMatch(/title/);
    pick('json');
    expect(JSON.parse(preview())).toMatchObject({ format: 'researchbase-works' });
    expect(screen.getByRole('button', { name: /Save researchbase-works\.json/ })).toBeInTheDocument();
    pick('markdown');
    expect(preview()).toMatch(/^# Bibliography/);
    expect(screen.getByText(/A list to read, not to import again/)).toBeInTheDocument();
  });

  it('saves a portable archive with the formats, a manifest and the files it could read (REQ-EXP-05)', async () => {
    const core = new SimulatedCore({ persist: false });
    // Only the files on this computer are read.
    const versions = ['w-lattice', 'w-hashring'].flatMap((id) => core.getSnapshot().works.find((w) => w.work.id === id)!.versions.filter((v) => v.fileAvailable && v.downloaded !== false).map((v) => v.version));
    expect(versions.length).toBeGreaterThanOrEqual(2);
    const pdf = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
    // The first file is read; the others are not on this computer.
    const read = vi.spyOn(core, 'readVersion').mockImplementation((async (id: string) => {
      if (id === versions[0]!.id) return { bytes: pdf, fileName: versions[0]!.fileName };
      throw new Error('missing');
    }) as never);
    let blob: Blob | null = null;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blob = b as Blob; return 'blob:x'; });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      renderLib(<ExportDialog workIds={['w-lattice', 'w-hashring']} onClose={() => {}} />, core);
      fireEvent.click(screen.getByRole('radio', { name: 'Portable archive (ZIP)' }));
      expect(screen.queryByRole('radiogroup', { name: 'Dialect' })).toBeNull();
      expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull();
      expect(screen.getByText(/a manifest with each file’s SHA-256/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Save researchbase-export\.zip/ }));
      await act(async () => {});
      await vi.waitFor(() => expect(blob).not.toBeNull());
      expect(read).toHaveBeenCalledTimes(versions.length);
      // The file exists a moment before the screen says so.
      expect(await screen.findByText(/researchbase-export\.zip \(2 papers, 1 file\) was handed to the save dialog/)).toBeInTheDocument();
      // The archive's central directory names the formats and the one file read.
      const bytes = new Uint8Array(await blob!.arrayBuffer());
      const latin = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
      for (const name of ['README.txt', 'manifest.json', 'references.bib', 'references.ris', 'references.csl.json', 'references.csv', 'references.md', 'researchbase-works.json']) expect(latin).toContain(name);
      expect(latin).toContain(`/${versions[0]!.fileName}`);
      expect(latin).toContain('"fileNotIncluded": true');
    } finally {
      read.mockRestore();
      create.mockRestore();
      click.mockRestore();
    }
  });

  it('saves a report as a web page where it cannot print, and as a PDF through the desktop bridge', async () => {
    let blob: Blob | null = null;
    let saved = '';
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blob = b as Blob; return 'blob:x'; });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved = this.download; });
    try {
      const first = renderLib(<ExportDialog workIds={['w-lattice', 'w-hashring']} onClose={() => {}} />);
      fireEvent.click(screen.getByRole('radio', { name: 'Report (HTML)' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Report title' }), { target: { value: 'Reading <list>' } });
      expect(screen.getByTestId('export-preview').textContent).toMatch(/^Reading <list>\n\n1\. /);
      fireEvent.click(screen.getByRole('button', { name: /Save researchbase-report\.html/ }));
      expect(saved).toBe('researchbase-report.html');
      const html = await blob!.text();
      expect(html).toContain('<h1>Reading &lt;list&gt;</h1>');
      expect(html).toContain('<p class="abstract">');
      first.unmount();

      // With the desktop bridge, the page is printed to PDF and the PDF's bytes are saved.
      const printPdf = vi.fn(async (_html: string) => new Uint8Array([37, 80, 68, 70]));
      (globalThis as { rb?: unknown }).rb = { call: vi.fn(), onEvent: vi.fn(), openExternal: vi.fn(), info: vi.fn(), printPdf };
      renderLib(<ExportDialog workIds={['w-lattice']} onClose={() => {}} />);
      fireEvent.click(screen.getByRole('radio', { name: 'PDF report' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Include abstracts' }));
      fireEvent.click(screen.getByRole('button', { name: /Save researchbase-report\.pdf/ }));
      await vi.waitFor(() => expect(saved).toBe('researchbase-report.pdf'));
      expect(printPdf.mock.calls[0]![0]).not.toContain('<p class="abstract">');
      expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(new Uint8Array([37, 80, 68, 70]));
      expect(screen.getByText('researchbase-report.pdf was handed to the save dialog.')).toBeInTheDocument();
      // A refusal is reported, and nothing is saved.
      saved = '';
      printPdf.mockResolvedValueOnce(null as never);
      fireEvent.click(screen.getByRole('button', { name: /Save researchbase-report\.pdf/ }));
      expect(await screen.findByText(/The PDF could not be made/)).toBeInTheDocument();
      expect(saved).toBe('');
    } finally {
      delete (globalThis as { rb?: unknown }).rb;
      create.mockRestore();
      click.mockRestore();
    }
  });

  it('takes private notes into an archive only when asked to, and only for its papers (REQ-GEN-10)', async () => {
    const asked: unknown[] = [];
    const core = remoteFake({}, { readVersion: () => Promise.reject(new Error('missing')), writtenRecords: (ids: unknown) => { asked.push(ids); return Promise.resolve(NOTHING_WRITTEN); } });
    let blob: Blob | null = null;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blob = b as Blob; return 'blob:x'; });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const saved = async () => {
      blob = null;
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Save researchbase-export\.zip/ })); });
      await vi.waitFor(() => expect(blob).not.toBeNull());
      return Array.from(new Uint8Array(await blob!.arrayBuffer()), (b) => String.fromCharCode(b)).join('');
    };
    try {
      renderLib(<ExportDialog workIds={['w-lattice']} onClose={() => {}} />, core as never);
      fireEvent.click(screen.getByRole('radio', { name: 'Portable archive (ZIP)' }));
      const choice = screen.getByRole('checkbox', { name: 'Include my private notes and reading progress' });
      expect(choice).not.toBeChecked();
      expect(await saved()).not.toContain('researchbase-records.json');
      expect(asked).toEqual([]);
      fireEvent.click(choice);
      expect(await saved()).toContain('researchbase-records.json');
      expect(asked).toEqual([['w-lattice']]);
    } finally {
      create.mockRestore();
      click.mockRestore();
    }
  });

  it('exports everything, with or without the PDFs, and says so when the notes cannot be read (REQ-GEN-10)', async () => {
    const asked: unknown[] = [];
    let fails = false;
    const read = vi.fn(() => Promise.resolve({ bytes: new Uint8Array([37]), fileName: 'x.pdf' }));
    const core = remoteFake({}, { readVersion: read, writtenRecords: (ids: unknown) => { asked.push(ids); return fails ? Promise.reject(new Error('no')) : Promise.resolve(NOTHING_WRITTEN); } });
    let blob: Blob | null = null;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blob = b as Blob; return 'blob:x'; });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save researchbase-library.zip' })); });
    try {
      renderLib(<ExportEverythingDialog core={core} onClose={() => {}} />, core as never);
      await save();
      await vi.waitFor(() => expect(blob).not.toBeNull());
      expect(await screen.findByText(/researchbase-library\.zip \(\d+ papers, [1-9]\d* files?\) was handed/)).toBeInTheDocument();
      expect(asked).toEqual([null]);
      const times = read.mock.calls.length;
      expect(times).toBeGreaterThan(0);
      fireEvent.click(screen.getByRole('checkbox', { name: /Include the PDFs/ }));
      await save();
      expect(await screen.findByText(/researchbase-library\.zip \(\d+ papers, 0 files\) was handed/)).toBeInTheDocument();
      expect(read).toHaveBeenCalledTimes(times);
      // Without the notes it would not be everything: nothing is saved.
      fails = true;
      blob = null;
      await save();
      expect(await screen.findByText('The archive could not be made.')).toBeInTheDocument();
      expect(blob).toBeNull();
    } finally {
      create.mockRestore();
      click.mockRestore();
    }
  });

  it('exports a library larger than one archive in several, one after the other, and stops after one that was not saved (review M31-01)', async () => {
    const base = new SimulatedCore({ persist: false }).getSnapshot();
    const works = base.works.filter((w) => w.versions.some((v) => v.fileAvailable && v.downloaded !== false)).slice(0, 3)
      .map((w) => ({ ...w, versions: w.versions.filter((v) => v.fileAvailable && v.downloaded !== false).slice(0, 1).map((v) => ({ ...v, version: { ...v.version, sizeMb: 900 } })) }));
    expect(works).toHaveLength(3);
    expect(inParts(works.map((w) => ({ workId: w.work.id, version: w.versions[0]!.version }))).map((p) => p.length)).toEqual([2, 1]);
    const big = { workId: 'x', version: { ...works[0]!.versions[0]!.version, sizeMb: 2500 } };
    expect(inParts([big, big]).map((p) => p.length)).toEqual([1, 1]);
    expect(inParts([])).toEqual([]);

    const read = vi.fn(() => Promise.resolve({ bytes: new Uint8Array([37]), fileName: 'x.pdf' }));
    const core = remoteFake({ ...base, works }, { readVersion: read, writtenRecords: () => Promise.resolve(NOTHING_WRITTEN) });
    const saved: { name: string; url: string; blob: Blob }[] = [];
    let last: Blob;
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { last = b as Blob; return `blob:${saved.length}`; });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download, url: this.href, blob: last }); });
    const words = async (b: Blob) => Array.from(new Uint8Array(await b.arrayBuffer()), (x) => String.fromCharCode(x)).join('');
    const end = (i: number, ok: boolean) => act(async () => { saveEnded(saved[i]!.url, ok, () => undefined); });
    const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save researchbase-library.zip' })); });
    try {
      renderLib(<ExportEverythingDialog core={core} onClose={() => {}} />, core as never);
      expect(screen.getByText(/the PDFs come in 2 further archives/)).toBeInTheDocument();
      await press();
      await vi.waitFor(() => expect(saved).toHaveLength(1));
      // The next one waits until this one is saved: no two questions at once, and no more than one in memory.
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      expect([saved.length, read.mock.calls.length]).toEqual([1, 0]);
      for (const i of [0, 1]) {
        await end(i, true);
        await vi.waitFor(() => expect(saved).toHaveLength(i + 2));
      }
      await end(2, true);
      expect(await screen.findByText('All 3 archives were saved. Together they hold everything.')).toBeInTheDocument();
      expect(saved.map((s) => s.name)).toEqual(['researchbase-library.zip', 'researchbase-library-pdfs-1-of-2.zip', 'researchbase-library-pdfs-2-of-2.zip']);
      const [all, one, two] = await Promise.all(saved.map((s) => words(s.blob)));
      expect([all, one, two].map((t) => t!.includes('researchbase-records.json'))).toEqual([true, false, false]);
      expect([all, one, two].map((t) => (t!.match(/"versionId"/g) ?? []).length)).toEqual([0, 2, 1]);
      // Each names its own papers only.
      expect([all, one, two].map((t) => (t!.match(/"fileNotIncluded"/g) ?? []).length)).toEqual([3, 2, 1]);
      expect(read).toHaveBeenCalledTimes(3);

      saved.length = 0;
      await press();
      await vi.waitFor(() => expect(saved).toHaveLength(1));
      await end(0, true);
      await vi.waitFor(() => expect(saved).toHaveLength(2));
      await end(1, false);
      expect(await screen.findByText('Stopped: researchbase-library-pdfs-1-of-2.zip was not saved. 1 of 3 archives were saved.')).toBeInTheDocument();
      expect(saved).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'Save researchbase-library.zip' })).toBeEnabled();
    } finally {
      create.mockRestore();
      click.mockRestore();
    }
  });

  it('refuses an archive larger than the window holds', () => {
    const core = new SimulatedCore({ persist: false });
    const snap = core.getSnapshot();
    const big = { ...snap, works: snap.works.map((w) => ({ ...w, versions: w.versions.map((v) => ({ ...v, version: { ...v.version, sizeMb: 3000 } })) })) } as CoreSnapshot;
    vi.spyOn(core, 'getSnapshot').mockReturnValue(big);
    const read = vi.spyOn(core, 'readVersion');
    renderLib(<ExportDialog workIds={['w-lattice']} onClose={() => {}} />, core);
    fireEvent.click(screen.getByRole('radio', { name: 'Portable archive (ZIP)' }));
    fireEvent.click(screen.getByRole('button', { name: /Save researchbase-export\.zip/ }));
    expect(screen.getByText(/an archive holds at most 2000 MB/)).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
  });

  it('reports a paper without a key and proposes none (only .bib proposes keys); Markdown needs no key', () => {
    renderLib(<ExportDialog workIds={['w-nokey', 'w-lattice']} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Other format' }));
    expect(screen.getByRole('region', { name: 'Export warnings' })).toHaveTextContent(/Popularity Drift in Short-Video Platforms” has no citation key/);
    expect(screen.queryByRole('button', { name: /Keep \d+ proposed key/ })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Format' }), { target: { value: 'markdown' } });
    expect(screen.queryByRole('region', { name: 'Export warnings' })).toBeNull();
  });

  it('warns about a paper whose details were taken from its file name and not checked yet', () => {
    class UncheckedCore extends SimulatedCore {
      private base: CoreSnapshot | null = null;
      private view: CoreSnapshot | null = null;
      override getSnapshot(): CoreSnapshot {
        const s = super.getSnapshot();
        if (s !== this.base || !this.view) {
          this.base = s;
          this.view = { ...s, works: s.works.map((w) => (w.work.id === 'w-lattice' ? { ...w, work: { ...w.work, metadataReview: 'file-name' as const } } : w)) };
        }
        return this.view;
      }
    }
    renderLib(<ExportDialog workIds={['w-lattice']} onClose={() => {}} />, new UncheckedCore({ persist: false }));
    fireEvent.click(screen.getByRole('radio', { name: 'Other format' }));
    expect(screen.getByRole('region', { name: 'Export warnings' })).toHaveTextContent(/have not been checked \(title from the file name\)/);
  });
});

describe('ShareFileDialog', () => {
  it('explains link-only sharing when the rights are unknown', () => {
    renderLib(<ShareFileDialog workId="w-hashring" onClose={() => {}} />);
    const d = screen.getByTestId('share-decision');
    expect(d).toHaveTextContent(/Only metadata and the source link/);
    expect(screen.getByRole('button', { name: 'Share source link only' })).toBeEnabled();
  });

  it('allows a file upload with an open licence once the uploader confirms (D-46); a new basis asks again', () => {
    renderLib(<ShareFileDialog workId="w-hashring" onClose={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: /Open licence/ }));
    expect(screen.getByTestId('share-decision')).toHaveTextContent(/can be shared once you confirm/);
    expect(screen.getByRole('button', { name: 'Confirm to share the file' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm that passing this file on/ }));
    expect(screen.getByTestId('share-decision')).toHaveTextContent(/file will be uploaded/);
    expect(screen.getByRole('button', { name: 'Share file' })).toBeEnabled();
    fireEvent.click(screen.getByRole('radio', { name: /Our own work/ }));
    expect(screen.getByRole('checkbox', { name: /I confirm that passing this file on/ })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Confirm to share the file' })).toBeDisabled();
  });

  it('shares only a source link for an institutional licence, and asks for no confirmation (D-46)', () => {
    renderLib(<ShareFileDialog workId="w-hashring" onClose={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: /Institutional licence/ }));
    expect(screen.getByTestId('share-decision')).toHaveTextContent(/does not permit passing the file on/);
    expect(screen.queryByRole('checkbox', { name: /I confirm/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Share source link only' })).toBeEnabled();
  });

  it('shares only a source link where the project’s administrator allows no files (D-46)', async () => {
    const core = new SimulatedCore({ persist: false });
    await core.updateProject('p-cache', { fileSharing: 'none' });
    renderLib(<ShareFileDialog workId="w-hashring" onClose={() => {}} />, core);
    fireEvent.click(screen.getByRole('radio', { name: /Open licence/ }));
    expect(screen.getByTestId('share-decision')).toHaveTextContent(/administrator has not allowed files/);
    expect(screen.queryByRole('checkbox', { name: /I confirm/ })).toBeNull();
  });
});

describe('ZoteroDialog', () => {
  it('checking a parent includes descendant items in the preview', () => {
    renderLib(<ZoteroDialog onClose={() => {}} />);
    const thesis = screen.getByRole('checkbox', { name: 'Thesis' });
    fireEvent.click(thesis);
    // Children are now included through the parent.
    expect(screen.getByRole('checkbox', { name: 'Learned policies' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Learned policies' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /^Preview/ }));
    const table = screen.getByRole('table');
    // ZI008 (Thesis > Admission > Learned) and ZI013 (Thesis > Measurement > Hit ratio).
    expect(within(table).getByDisplayValue('Policy Distillation for Caches')).toBeInTheDocument();
    expect(within(table).getByDisplayValue('Long-Tail Demand and Cache Efficiency')).toBeInTheDocument();
    // ZI006 sits in two collections but is listed once.
    expect(within(table).getAllByDisplayValue('Online Reuse Prediction for Web Objects')).toHaveLength(1);
    expect(within(table).queryByDisplayValue('Teaching Caching with Simulators')).toBeNull();
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 13);
  });

  it('shows a child as indeterminate on its parent', () => {
    renderLib(<ZoteroDialog onClose={() => {}} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Measurement' }));
    const thesis = screen.getByRole('checkbox', { name: 'Thesis' }) as HTMLInputElement;
    expect(thesis.indeterminate).toBe(true);
    expect(thesis.checked).toBe(false);
  });
});

describe('PaperDetails', () => {
  it('sets and removes the rule for AI of one paper, and says what applies without one (REQ-AI-04)', async () => {
    const setPaperAiRule = vi.fn(async () => undefined);
    const rule = () => screen.getByLabelText('AI for this paper') as HTMLSelectElement;
    const { rerender } = render(<PaperAiRule core={{ setPaperAiRule }} work={{ id: 'work-0001', status: 'under-review' }} />);
    expect(rule().selectedOptions[0]!.textContent).toBe('Only a model on this computer: the paper is not public');
    fireEvent.change(rule(), { target: { value: 'disabled' } });
    expect(setPaperAiRule).toHaveBeenLastCalledWith('work-0001', 'disabled');
    rerender(<PaperAiRule core={{ setPaperAiRule }} work={{ id: 'work-0001', status: 'published', statusConfirmed: { status: 'published', at: '2026-12-20T08:00:00.000Z' }, aiPolicy: 'disabled' }} />);
    expect(rule().value).toBe('disabled');
    expect(rule().options[0]!.textContent).toBe('As in Settings and its projects');
    fireEvent.change(rule(), { target: { value: '' } });
    expect(setPaperAiRule).toHaveBeenLastCalledWith('work-0001', null);
  });

  it('edits the citation key and keeps the old one as an alias', async () => {
    const core = new SimulatedCore({ persist: false });
    const old = core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!.work.citationKey;
    renderLib(<PaperDetails workId="w-lattice" />, core);
    fireEvent.click(screen.getByRole('button', { name: 'Edit citation key' }));
    const input = screen.getByRole('textbox', { name: 'Citation key' });
    fireEvent.change(input, { target: { value: 'bad key' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'lattice2025new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => {});
    const w = core.getSnapshot().works.find((x) => x.work.id === 'w-lattice')!.work;
    expect(w.citationKey).toBe('lattice2025new');
    expect(w.keyAliases).toContain(old);
  });
});

describe('PaperDetails: text of a file (review M2-05)', () => {
  /** A core whose first paper's file could not be read, reporting the pdfText capability like the real core. */
  class FailedTextCore extends SimulatedCore {
    calls: string[] = [];
    refuse: false | 'plain' | 'core' = false;
    allFailed = false;
    hidden = false;
    private base: CoreSnapshot | null = null;
    private view: CoreSnapshot | null = null;
    override getSnapshot(): CoreSnapshot {
      const s = super.getSnapshot();
      if (s !== this.base || !this.view) {
        this.base = s;
        const works = s.works
          .filter((w) => !(this.hidden && w.work.id === 'w-lattice'))
          .map((w) => (!(w.work.id === 'w-lattice' || (this.allFailed && w.work.id === 'w-hashring')) ? w : { ...w, versions: w.versions.map((v, i) => (i && !this.allFailed ? v : { ...v, version: { ...v.version, text: { state: 'failed' as const, reason: 'The PDF reader stopped while reading this file.', code: 'failed' as const, attempts: 1 } } })) }));
        this.view = { ...s, works, capabilities: { ...(s.capabilities ?? {}), pdfText: true } as CoreSnapshot['capabilities'] };
      }
      return this.view;
    }
    override async retryExtraction(versionId: string): Promise<void> {
      this.calls.push(versionId);
      if (this.refuse === 'core') throw new CoreError('refused', 'That paper is in Trash.');
      if (this.refuse) throw new Error('That paper is in Trash.');
    }
    private own = new Set<() => void>();
    override subscribe(listener: () => void): () => void {
      this.own.add(listener);
      const off = super.subscribe(listener);
      return () => { this.own.delete(listener); off(); };
    }
    hide(): void { this.hidden = true; this.view = null; for (const l of this.own) l(); }
  }

  it('shows a failed reading with its reason and reads the file again on request; a refusal is shown', async () => {
    const core = new FailedTextCore({ persist: false });
    const versionId = core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!.versions[0]!.version.id;
    renderLib(<PaperDetails workId="w-lattice" />, core);
    expect(screen.getByText('Text not read')).toBeInTheDocument();
    expect(screen.getByText('The PDF reader stopped while reading this file.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
    await act(async () => {});
    expect(core.calls).toEqual([versionId]);
    expect(screen.queryByText('That paper is in Trash.')).toBeNull();
    core.refuse = 'plain';
    fireEvent.click(screen.getByRole('button', { name: 'Read again' }));
    await act(async () => {});
    expect(screen.getAllByRole('alert').some((a) => a.textContent === 'That paper is in Trash.')).toBe(true);
  });

  it('shows a refusal once, under the version it concerns, and not for another paper (review M3-06)', async () => {
    const core = new FailedTextCore({ persist: false });
    core.allFailed = true;
    const r = renderLib(<PaperDetails workId="w-lattice" />, core);
    const buttons = screen.getAllByRole('button', { name: 'Read again' });
    expect(buttons.length).toBeGreaterThan(1);
    core.refuse = 'plain';
    fireEvent.click(buttons[1]!);
    await act(async () => {});
    const shown = () => screen.queryAllByRole('alert').filter((a) => a.textContent === 'That paper is in Trash.');
    expect(shown()).toHaveLength(1);
    // Under the second version: after its button, before the third version's.
    expect(buttons[1]!.compareDocumentPosition(shown()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(shown()[0]!.compareDocumentPosition(buttons[2] ?? document.body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Another paper's details: the message does not follow.
    r.rerender(<CoreProvider core={core} demo><NavProvider persist={false}><PaperDetails workId="w-hashring" /></NavProvider></CoreProvider>);
    expect(shown()).toHaveLength(0);
    // The real core's refusal is already a notice: it is not repeated in the panel.
    core.refuse = 'core';
    fireEvent.click(screen.getAllByRole('button', { name: 'Read again' })[0]!);
    await act(async () => {});
    expect(shown()).toHaveLength(0);
  });

  it('keeps working when the paper leaves the projection while its details are open', async () => {
    const core = new FailedTextCore({ persist: false });
    renderLib(<PaperDetails workId="w-lattice" />, core);
    expect(screen.getByText('Text not read')).toBeInTheDocument();
    act(() => core.hide());
    expect(screen.getByText('This paper is not available.')).toBeInTheDocument();
  });
});

describe('ImportDialog', () => {
  it('previews sample files and imports into the personal workspace by default', async () => {
    const core = new SimulatedCore({ persist: false });
    const before = core.getSnapshot().works.length;
    const onClose = vi.fn();
    renderLib(<ImportDialog mode="files" onClose={onClose} />, core);
    fireEvent.click(screen.getByRole('button', { name: 'Use sample files' }));
    expect(screen.getByRole('combobox', { name: 'Destination' })).toHaveValue('|');
    const btn = screen.getByRole('button', { name: /^Import \d+/ });
    fireEvent.click(btn);
    await act(async () => {});
    expect(onClose).toHaveBeenCalled();
    expect(core.getSnapshot().works.length).toBeGreaterThan(before);
  });
});

describe('WorkDetailsDialog', () => {
  it('saves edited details with DOI and arXiv left empty, and lists only real problems', async () => {
    const core = new SimulatedCore({ persist: false });
    const work = core.getSnapshot().works.find((w) => w.work.id === 'w-nokey')!.work;
    const onClose = vi.fn();
    renderLib(<WorkDetailsDialog work={{ ...work, doi: undefined, arxiv: undefined }} onClose={onClose} />, core);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Year'), { target: { value: '20x4' } });
    expect(within(screen.getByRole('alert')).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['The year must be a whole number such as 2024, or empty if it is not known.']);
    expect(screen.getByRole('button', { name: 'Save details' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Year'), { target: { value: '2024' } });
    fireEvent.change(screen.getByLabelText(/^Authors, one per line/), { target: { value: 'Ruiz, Ana\nKato, Ren' } });
    expect(screen.getByRole('button', { name: 'Save details' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));
    await act(async () => {});
    expect(onClose).toHaveBeenCalled();
    expect(core.getSnapshot().works.find((w) => w.work.id === 'w-nokey')!.work).toMatchObject({ year: 2024, authors: [{ given: 'Ana', family: 'Ruiz' }, { given: 'Ren', family: 'Kato' }] });
  });
});
