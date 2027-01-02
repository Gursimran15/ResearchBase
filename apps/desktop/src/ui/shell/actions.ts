import type { Area } from '../nav';

/**
 * Everything a person can do, with the words they may look for it by (U-18): what `Ctrl+K` finds. Where an action needs
 * a place or a paper first, it leads to the topic of *Help* that says how. The papers, pages and projects come after.
 */
export type HelpTopic = keyof typeof TOPICS;
export type Guide = 'USER_GUIDE' | 'BACKUP_AND_RECOVERY' | 'PRIVACY' | 'TROUBLESHOOTING' | 'GROUP_ADMIN_GUIDE' | 'SHARED_FOLDER_GROUPS' | 'INSTALL';

export const GUIDES: readonly { id: Guide; label: string }[] = [
  { id: 'USER_GUIDE', label: 'Using ResearchBase' },
  { id: 'TROUBLESHOOTING', label: 'When something does not work' },
  { id: 'BACKUP_AND_RECOVERY', label: 'Backup and recovery' },
  { id: 'PRIVACY', label: 'Privacy: what leaves this computer' },
  { id: 'GROUP_ADMIN_GUIDE', label: 'Running a research group' },
  { id: 'SHARED_FOLDER_GROUPS', label: 'A group in a shared folder' },
  { id: 'INSTALL', label: 'Install, upgrade, remove' },
];

/** Topics that something in the application leads to: a guide and one of its headings, word for word. */
export const TOPICS = {
  begin: ['USER_GUIDE', 'The first ten minutes'],
  add: ['USER_GUIDE', 'Add papers'],
  zotero: ['USER_GUIDE', 'Import from Zotero'],
  details: ['USER_GUIDE', 'Check and complete details'],
  organise: ['USER_GUIDE', 'Find and organise'],
  duplicates: ['USER_GUIDE', 'Duplicates'],
  cite: ['USER_GUIDE', 'Cite and export'],
  trash: ['USER_GUIDE', 'Remove and restore'],
  read: ['USER_GUIDE', 'Read a paper'],
  mark: ['USER_GUIDE', 'Mark a paper'],
  passes: ['USER_GUIDE', 'Read in three passes'],
  ai: ['USER_GUIDE', 'AI, if you want it'],
  wiki: ['USER_GUIDE', 'Wiki'],
  ideas: ['USER_GUIDE', 'Ideas and tables'],
  graph: ['USER_GUIDE', 'Graph'],
  discover: ['USER_GUIDE', 'Find new papers'],
  group: ['USER_GUIDE', 'Work in a group'],
  safe: ['USER_GUIDE', 'Keep it safe'],
  leaves: ['PRIVACY', 'What leaves your computer, and when'],
  newComputer: ['BACKUP_AND_RECOVERY', 'On a new computer'],
  wrong: ['TROUBLESHOOTING', 'Papers and PDFs'],
  report: ['TROUBLESHOOTING', 'Report a problem'],
} as const satisfies Record<string, readonly [Guide, string]>;

/** What this installation can do; an action of a feature it lacks is not offered. */
export type Needs = 'zotero' | 'referenceImport' | 'identifierLookup' | 'discovery' | 'groupWorkspaces' | 'microsoft';

export interface Action {
  label: string;
  kind: 'Command' | 'Setting' | 'How to';
  /** Other words people look for it by. */
  words: string;
  needs?: Needs;
  to: { area: Area; params?: Record<string, string> } | { help: HelpTopic };
}

const library = (dialog: string) => ({ area: 'library' as const, params: { dialog } });
const settings = (section: string) => ({ area: 'settings' as const, params: { section } });

export const ACTIONS: readonly Action[] = [
  { label: 'Import PDFs…', kind: 'Command', words: 'add upload paper file article open new', to: library('import') },
  { label: 'Import a folder of PDFs…', kind: 'Command', words: 'add directory many papers files', to: library('folder') },
  { label: 'Import references (BibTeX, RIS, CSL-JSON, CSV)…', kind: 'Command', words: 'add bib bibliography mendeley endnote citations', needs: 'referenceImport', to: library('references') },
  { label: 'Import from Zotero…', kind: 'Command', words: 'add collections library report reconcile', needs: 'zotero', to: library('zotero') },
  { label: 'Add by DOI or arXiv ID…', kind: 'Command', words: 'identifier look up paper crossref', needs: 'identifierLookup', to: library('identifier') },
  { label: 'Check the details of papers…', kind: 'Command', words: 'metadata title authors year venue repair correct fix wrong bulk edit reread', to: library('check') },
  { label: 'Export BibTeX or TeX…', kind: 'Command', words: 'citation cite bibliography latex biblatex references ris csv zip report download keys', to: library('export') },
  { label: 'Find duplicates', kind: 'Command', words: 'double same paper twice merge join combine copies', to: { area: 'library', params: { scope: 'duplicates' } } },
  { label: 'Go to Trash', kind: 'Command', words: 'bin deleted papers restore recover undelete undo empty delete for good papierkorb', to: { area: 'library', params: { scope: 'trash' } } },
  { label: 'New project or folder', kind: 'Command', words: 'create collection group papers organise organize', to: { area: 'projects', params: { new: '1' } } },
  { label: 'Graph of the whole library', kind: 'Command', words: 'citation graph network map links cites references connections who cites', to: { area: 'graph' } },
  { label: 'Find new papers', kind: 'Command', words: 'discover search online literature related recommendations openalex crossref arxiv google scholar similar', needs: 'discovery', to: { area: 'discover' } },
  { label: 'New wiki page', kind: 'Command', words: 'create note document write markdown concept', to: { area: 'wiki', params: { new: '1' } } },
  { label: 'New research idea', kind: 'Command', words: 'create hypothesis problem gap', to: { area: 'ideas', params: { new: '1' } } },
  { label: 'Join or create a group', kind: 'Command', words: 'team share collaborate invitation invite members server colleagues sync', needs: 'groupWorkspaces', to: { area: 'sync' } },
  { label: 'Back up now', kind: 'Command', words: 'backup save copy safe secure', to: settings('backup') },
  { label: 'Restore a backup', kind: 'Command', words: 'recover recovery lost new computer move library', to: settings('backup') },

  { label: 'Theme and density', kind: 'Setting', words: 'dark light mode appearance colours colors compact look', to: settings('general') },
  { label: 'Your name', kind: 'Setting', words: 'display name me user profile', to: settings('general') },
  { label: 'Colours and kinds of highlights', kind: 'Setting', words: 'colors annotation marks category own kinds palette', to: settings('general') },
  { label: 'AI model and privacy', kind: 'Setting', words: 'artificial intelligence ollama lm studio chatgpt openai claude llm api key provider local model connection cost billing subscription', to: settings('ai') },
  { label: 'Connect Zotero or Microsoft', kind: 'Setting', words: 'onedrive sharepoint integration account', to: settings('integrations') },
  { label: 'Discovery services', kind: 'Setting', words: 'openalex crossref arxiv unpaywall brave searxng web search lookup identifiers internet off', to: settings('discovery') },
  { label: 'Copies of backups on another disk', kind: 'Setting', words: 'usb stick network drive encrypted folder key second place', to: settings('backup') },
  { label: 'Remind me to back up', kind: 'Setting', words: 'reminder days backup', to: settings('backup') },
  { label: 'Export everything', kind: 'Setting', words: 'portable all data leave move readable formats markdown', to: settings('backup') },
  { label: 'Devices', kind: 'Setting', words: 'computers sign out laptop lost', to: settings('devices') },
  { label: 'Members and permissions', kind: 'Setting', words: 'roles access rights group people', to: settings('members') },
  { label: 'Check for updates', kind: 'Setting', words: 'update upgrade new version release download install channel prerelease stable automatic', to: settings('updates') },
  { label: 'Version and licences', kind: 'Setting', words: 'about licenses open source release example', to: settings('about') },

  { label: 'Take a tour…', kind: 'How to', words: 'tour walkthrough tutorial guided show me how learn introduction', to: { area: 'help', params: { tours: '1' } } },
  { label: 'The first ten minutes', kind: 'How to', words: 'help start begin tutorial guide introduction getting started example', to: { help: 'begin' } },
  { label: 'Highlight, underline and write notes', kind: 'How to', words: 'annotate annotation mark marker pen comment region rectangle figure table equation colour color', to: { help: 'mark' } },
  { label: 'Read in three passes', kind: 'How to', words: 'keshav guided reading pass five cs critical review handout nuggets', to: { help: 'passes' } },
  { label: 'Read two papers side by side, find words, focus', kind: 'How to', words: 'split compare view zoom find search in pdf full screen open reader tabs versions', to: { help: 'read' } },
  { label: 'Correct or look up title, authors and year', kind: 'How to', words: 'metadata details wrong missing edit status unpublished confidential published crossref', to: { help: 'details' } },
  { label: 'Add a PDF to a record, or take it off', kind: 'How to', words: 'attach attachment file missing supplement wrong paper separate version', to: { help: 'add' } },
  { label: 'Merge two copies of a paper', kind: 'How to', words: 'duplicates double join combine same', to: { help: 'duplicates' } },
  { label: 'Take a paper out of a project or folder', kind: 'How to', words: 'remove collection tags tag label rename saved search filter move', to: { help: 'organise' } },
  { label: 'Delete and restore papers', kind: 'How to', words: 'trash bin undo recover erase permanent', to: { help: 'trash' } },
  { label: 'Citation keys and copying a citation', kind: 'How to', words: 'cite bibtex latex key alias quote copy reference', to: { help: 'cite' } },
  { label: 'Link wiki pages and papers', kind: 'How to', words: 'backlinks brackets embed formula markdown history [[', to: { help: 'wiki' } },
  { label: 'Compare papers in a table, collect open problems', kind: 'How to', words: 'comparison columns ideas nuggets', to: { help: 'ideas' } },
  { label: 'Understand the graph', kind: 'How to', words: 'citation network citations timeline lineage knowledge', to: { help: 'graph' } },
  { label: 'Set up and use AI', kind: 'How to', words: 'ask question summary explain model ollama chatgpt claude subscription', to: { help: 'ai' } },
  { label: 'Share with a group', kind: 'How to', words: 'team collaborate send colleague project discussion reading group session withdraw conflict offline sync synchronize', to: { help: 'group' } },
  { label: 'What leaves this computer', kind: 'How to', words: 'privacy confidential unpublished secret data protection internet cloud', to: { help: 'leaves' } },
  { label: 'Move to a new computer', kind: 'How to', words: 'transfer laptop restore second computers', to: { help: 'newComputer' } },
  { label: 'When something does not work', kind: 'How to', words: 'error problem broken trouble fail bug support log', to: { help: 'wrong' } },
];

/** Words that say nothing about what is looked for; they are passed over when others stand beside them. */
const SMALL = new Set('a an and do for from how i in is it me my of off on or out the this to turn what where with'.split(' '));

/** Whether a word of the text begins with the one typed, or with it without a plural s: “bin” is not in “combine”. */
const has = (text: string, t: string) => { const one = t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t; return text.split(/[^\p{L}\p{N}[]+/u).some((w) => w.startsWith(t) || w.startsWith(one)) || (t.length > 2 && text.includes(` ${t}`)); };

/** What fits all the words: first what is called so, beginning with the first of them, then what is only known by them. The order is kept otherwise. */
export function matching<E extends { label: string; kind: string; words?: string }>(entries: readonly E[], query: string): E[] {
  const said = query.toLowerCase().split(/\s+/).filter(Boolean);
  const telling = said.filter((t) => !SMALL.has(t));
  const terms = telling.length ? telling : said;
  if (!terms.length) return [...entries];
  const first: E[] = [];
  const named: E[] = [];
  const known: E[] = [];
  for (const e of entries) {
    const label = e.label.toLowerCase();
    if (terms.every((t) => has(label, t))) (label.startsWith(terms[0]!) ? first : named).push(e);
    else if (terms.every((t) => has(`${label} ${e.kind.toLowerCase()} ${e.words?.toLowerCase() ?? ''}`, t))) known.push(e);
  }
  return [...first, ...named, ...known];
}

/** The heading as the name of its place in the window. */
export const slug = (heading: string) => heading.toLowerCase().replace(/`/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
