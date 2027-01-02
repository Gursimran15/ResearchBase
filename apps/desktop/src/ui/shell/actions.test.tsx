import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithCore } from '../wiki/testUtils';
import { App } from '../App';
import { HelpScreen, searchGuides, sectionsOf } from '../screens/Help';
import { HomeScreen } from '../screens/Home';
import { LibraryGraphScreen } from '../screens/LibraryGraph';
import { CommandPalette } from './CommandPalette';
import { ACTIONS, GUIDES, matching, slug, TOPICS } from './actions';
import { READER_SHORTCUTS } from './shortcuts';

const texts = import.meta.glob<string>('../../../../../docs/*.md', { query: '?raw', import: 'default', eager: true });
const guide = (id: string) => texts[`../../../../../docs/${id}.md`]!;
const all = GUIDES.flatMap((g) => sectionsOf(g.id, guide(g.id)));
const inReader = READER_SHORTCUTS.flatMap((s) => (s.found ?? []).map((f) => ({ ...f, kind: 'In this paper' })));

beforeEach(() => localStorage.clear());

/** Each feature of the matrix by the words a person would type, and what must be among the first five found (U-18). */
const EVERYDAY: [words: string, finds: RegExp][] = [
  ['add pdf', /Import PDFs/], ['upload', /Import PDFs/], ['folder of pdfs', /Import a folder/], ['bib', /Import references/], ['ris', /Import references/], ['mendeley', /Import references/], ['zotero', /Import from Zotero/], ['doi', /Add by DOI/],
  ['metadata', /Check the details/], ['wrong title', /title, authors|details of papers/], ['missing year', /title, authors/], ['unpublished', /title, authors/], ['confidential', /title, authors|What leaves/],
  ['attach', /Add a PDF to a record/], ['supplement', /Add a PDF to a record/], ['duplicates', /Find duplicates/], ['merge', /Merge two copies/], ['same paper twice', /Find duplicates/],
  ['trash', /Go to Trash/], ['bin', /Go to Trash/], ['undelete', /Go to Trash/], ['restore papers', /Trash|restore papers/i], ['remove from folder', /Take a paper out/], ['tags', /Take a paper out/], ['saved search', /Take a paper out/],
  ['new folder', /New project or folder/], ['collection', /New project or folder/], ['bibtex', /Export BibTeX/], ['latex', /Export BibTeX/], ['cite', /Export BibTeX/], ['citation key', /Citation keys/], ['quote', /Citation keys/],
  ['highlight', /Highlight, underline/], ['annotate', /Highlight, underline/], ['highlight colour', /Highlight, underline|Colours and kinds/], ['comment', /Highlight, underline/], ['figure', /Highlight, underline/], ['underline', /Highlight, underline/],
  ['side by side', /side by side/], ['split', /side by side/], ['search in pdf', /find words/], ['three pass', /three passes/], ['keshav', /three passes/], ['critical review', /three passes/], ['handout', /three passes/],
  ['ollama', /AI model/], ['chatgpt', /AI model/], ['claude', /AI model/], ['api key', /AI model/], ['cost', /AI model/], ['ask question', /Set up and use AI/],
  ['graph', /Graph of the whole library|Go to Graph/], ['citation graph', /Graph of the whole library/], ['who cites', /Graph of the whole library/], ['wiki', /wiki/i], ['backlinks', /Link wiki pages/], ['[[', /Link wiki pages/], ['idea', /idea/i], ['compare table', /Compare papers/], ['open problems', /Compare papers/],
  ['discover', /Discover|Find new papers/], ['google scholar', /Find new papers/], ['related', /Find new papers/], ['crossref', /Discovery services|Find new papers/], ['turn off internet', /Discovery services/], ['brave', /Discovery services/],
  ['onedrive', /Connect Zotero or Microsoft/], ['sharepoint', /Connect Zotero or Microsoft/], ['backup', /Back up now|Copies of backups/], ['usb', /Copies of backups/], ['recover', /Restore a backup|Trash/], ['new computer', /Move to a new computer|Restore a backup/], ['export everything', /Export everything/],
  ['group', /group/i], ['invite', /Join or create a group/], ['share', /Share with a group|Join or create/], ['conflict', /Share with a group/], ['reading group', /Reading group/], ['laptop', /Devices|new computer/], ['roles', /Members/], ['sync', /Sync/],
  ['dark', /dark|Theme/i], ['my name', /Your name/], ['licence', /Version and licences/], ['update', /Check for updates/], ['new version', /Check for updates/], ['help', /Go to Help|first ten/], ['tutorial', /first ten/], ['example', /first ten|Version/], ['shortcuts', /Keyboard shortcuts/], ['privacy', /privacy|What leaves/i], ['error', /does not work/], ['settings', /Go to Settings/],
];

describe('Ctrl+K finds every feature by everyday words (U-18)', () => {
  it.each(EVERYDAY)('“%s”', (words, finds) => {
    const { core } = renderWithCore(<CommandPalette onClose={() => undefined} onShortcuts={() => undefined} />);
    expect(core).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: words } });
    const first = screen.queryAllByRole('option').slice(0, 5).map((o) => o.querySelector('span')!.textContent!);
    expect(first.filter((l) => finds.test(l)), `${words} found ${first.join(' · ')}`).not.toEqual([]);
  });

  it('puts what is called so before what is only known by the word, and forgives a plural', () => {
    const e = [{ label: 'Go to Trash', kind: 'Command', words: 'bin' }, { label: 'Bin of colours', kind: 'Command' }];
    expect(matching(e, 'bin').map((x) => x.label)).toEqual(['Bin of colours', 'Go to Trash']);
    expect(matching(e, 'where is my bins')).toHaveLength(2);
    expect(matching(e, 'the')).toEqual([]);
    expect(matching([{ label: 'Find duplicates', kind: 'Command', words: 'combine' }], 'bin')).toEqual([]);
    expect(matching([{ label: 'Find duplicates', kind: 'Command' }], 'dup')).toHaveLength(1);
    expect(matching([{ label: 'Highlight', kind: 'x' }], 'highlights')).toHaveLength(1);
    expect(matching(e, '  ')).toHaveLength(2);
  });

  it('puts a project, paper or page called by all that was typed before a command', async () => {
    const { core } = renderWithCore(<CommandPalette onClose={() => undefined} />);
    const ws = core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id;
    await core.createProject({ workspaceId: ws, name: 'Folder project', description: '', visibility: 'private' });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Folder project' } });
    await waitFor(() => expect(screen.getAllByRole('option')[0]!.textContent).toMatch(/^Folder project/));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/^New project or folder/)]));
  });

  it('names every action once', () => {
    const labels = [...ACTIONS, ...inReader].map((a) => a.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('presses the key of what is done in an open paper, and offers it only there', async () => {
    const onKey = vi.fn();
    window.addEventListener('keydown', onKey);
    const first = renderWithCore(<CommandPalette onClose={() => undefined} reading />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'underline' } });
    fireEvent.click(screen.getByRole('option', { name: /^Underline/ }));
    await waitFor(() => expect(onKey.mock.lastCall?.[0]).toMatchObject({ key: 'u' }));
    window.removeEventListener('keydown', onKey);
    first.unmount();
    renderWithCore(<CommandPalette onClose={() => undefined} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'underline' } });
    expect(screen.queryByRole('option', { name: /^Underline/ })).toBeNull();
  });

  // What the table says is pressed is what the shortcut listens to, on every system (review R4-4b-02): the shortcuts
  // are loaded again as each system would load them.
  it.each(['windows', 'linux', 'mac'] as const)('every key the palette presses is its own shortcut’s on %s', async (system) => {
    vi.resetModules();
    vi.doMock('../system', async (orig) => ({ ...(await orig<typeof import('../system')>()), SYSTEM: system }));
    try {
      const fresh = await import('./shortcuts');
      const found = fresh.READER_SHORTCUTS.flatMap((s) => (s.found ?? []).map((f) => [s, f] as const));
      expect(found.length).toBeGreaterThan(5);
      for (const [s, f] of found) expect(s.match(new KeyboardEvent('keydown', fresh.pressEvent(system, f.press))), `${f.label} on ${system}`).toBe(true);
      // On a Mac not with Control: there Control+F is the text field's. (On Windows and Linux the Windows key counts too.)
      if (system === 'mac') for (const [s, f] of found) if (f.press.command) expect(s.match(new KeyboardEvent('keydown', fresh.pressEvent('windows', f.press))), `${f.label} with Control`).toBe(false);
    } finally {
      vi.doUnmock('../system');
      vi.resetModules();
    }
  });
});

describe('Help (U-18)', () => {
  it.each(Object.entries(TOPICS))('the topic %s is a heading of its guide', (_, [id, heading]) => {
    expect(all.filter((s) => s.guide === id && s.heading === heading)).toHaveLength(1);
  });

  it('draws every table of a guide as a table: each run of rows starts with its header and delimiter (R6-6-03)', () => {
    for (const g of GUIDES) {
      const lines = guide(g.id).replace(/\r\n?/g, '\n').split('\n');
      let code = false;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i]!.startsWith('```')) code = !code;
        if (code || !lines[i]!.trim().startsWith('|') || (i > 0 && lines[i - 1]!.trim().startsWith('|'))) continue;
        expect(lines[i + 1] ?? '', `${g.id}.md line ${i + 1}: rows without a header and a delimiter`).toMatch(/^\|?\s*:?-{2,}/);
      }
    }
  });

  it('gives each heading of a guide a place of its own', () => {
    for (const g of GUIDES) { const places = all.filter((s) => s.guide === g.id).map((s) => slug(s.heading)); expect(new Set(places).size, g.id).toBe(places.length); }
  });

  it('opens a topic, follows links between the guides, and finds words in all of them', async () => {
    const { container } = renderWithCore(<HelpScreen params={{ topic: 'safe' }} />);
    expect(await screen.findByRole('heading', { name: 'Keep it safe' })).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement?.id).toBe('help-keep-it-safe'));
    // No web address, no name of a file: a link is a place in the window.
    expect(container.textContent).not.toMatch(/\b[A-Z_]+\.md\b/);
    fireEvent.click(within(container.querySelector<HTMLElement>('#help-keep-it-safe')!).getByRole('button', { name: 'Privacy: what leaves this computer' }));
    expect(await screen.findByRole('heading', { name: 'Privacy' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the guides' }), { target: { value: 'password-protected' } });
    expect(await screen.findByText('1 place found.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Papers and PDFs' }));
    await waitFor(() => expect(document.activeElement?.id).toBe('help-papers-and-pdfs'));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the guides' }), { target: { value: 'xyzzy' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Show the guides again' }));
    expect(await screen.findByRole('heading', { name: 'Papers and PDFs' })).toBeInTheDocument();
  });

  it('keeps code with its section and ranks headings first', () => {
    const s = sectionsOf('INSTALL', '# A\nx\n```\n# no heading\n```\n## B trash\ny\n## C\ntrash');
    expect(s.map((x) => x.heading)).toEqual(['A', 'B trash', 'C']);
    expect(searchGuides([s[2]!, s[1]!], 'trash').map((x) => x.heading)).toEqual(['B trash', 'C']);
  });

  it('opens from the left bar and by F1', async () => {
    renderWithCore(<App />);
    fireEvent.click(screen.getByRole('button', { name: /^Help/ }));
    expect(await screen.findByTestId('help-screen')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Graph/ }));
    expect(await screen.findByTestId('graph-screen')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'F1' });
    expect(await screen.findByTestId('help-screen')).toBeInTheDocument();
  });
});

describe('every empty area says what it is for and leads on (U-18)', () => {
  const sources = import.meta.glob<string>(['../**/*.tsx', '!**/*.test.*', '!../components/bits.tsx'], { query: '?raw', import: 'default', eager: true });
  const empties = Object.entries(sources).flatMap(([file, text]) => text.split('<Empty').slice(1).filter((t) => /^[\s>]/.test(t)).map((t) => [file, t.split('</Empty>')[0]!.slice(0, 900)] as const));
  it('finds the areas', () => expect(empties.length).toBeGreaterThan(25));
  it.each(empties)('%s %#', (_, text) => { expect(text).toMatch(/actions=/); });
});

describe('the first steps on Home', () => {
  it('ticks what was done, leads to the next, and can be closed', async () => {
    const { core } = renderWithCore(<HomeScreen />);
    await core.updateSettings({ firstSteps: { marked: false, cited: false, closed: false } });
    const list = await screen.findByRole('region', { name: 'First steps' });
    await waitFor(() => expect(within(list).getByText('Mark a passage').closest('button')).toBeTruthy());
    await core.updateSettings({ firstSteps: { marked: true, cited: false, closed: false } });
    await waitFor(() => expect(within(list).getByText('Mark a passage').closest('li')).toHaveClass('is-done'));
    fireEvent.click(within(list).getByRole('button', { name: 'Close this list' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'First steps' })).toBeNull());
    expect(core.getSnapshot().settings.firstSteps.closed).toBe(true);
  });
});

describe('the graph of the whole library', () => {
  it('draws every paper, and says what to do where there is none', () => {
    const { core } = renderWithCore(<LibraryGraphScreen />);
    expect(screen.getByText(/nothing is sent/)).toBeInTheDocument();
    expect(core.getSnapshot().works.length).toBeGreaterThan(0);
  });
});

