import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { WhyNot } from '../components/WhyNot';
import { Globe,
  ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Columns3, Copy, Copy as Dup, FileOutput, Filter, FolderMinus, FolderPlus, Inbox, Library as LibIcon, Lock, Tag as TagIcon, Trash2, Upload, Users, X,
  ListChecks, Network,
} from 'lucide-react';
import { MOST_DRAWN } from '../graph/layout';
import { MATCH_END, MATCH_START, type CoreSnapshot, type WorkView } from '@researchbase/domain/client';
import type { Id, ReadingStatus } from '@researchbase/domain/types';
import { isConfirmed } from '@researchbase/domain/ai/privacy';
import { namesOf, placeOf } from '@researchbase/domain/biblio/fields';
import { checkSavedSearch, isEmptyFilter, matchesFilter, NO_FILTER, type PaperFilter, type SavedSearch } from '@researchbase/domain/library/savedSearch';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { triageOf } from '../discover/triageStore';
import { SidePanel } from '../components/Splitter';
import { MenuButton, PopupMenu, type MenuItem } from '../components/Menu';
import { desktopBridge } from '../../remote/bridge';
import { IN_BROWSER } from '@researchbase/domain/discovery/web';
import { hint } from '../shell/hint';
import { Dialog } from '../components/Dialog';
import { Empty, Field, Pill } from '../components/bits';
import { RESIDENCY_LABEL, ResidencyIcon, STATUS_LABEL, authorsFull, authorsShort, isPersonalWork, plural, shortDate, yearLabel, citationsLabel } from '../format';
import { PaperDetails } from '../dialogs/PaperDetails';
import { ExportDialog } from '../dialogs/ExportDialog';
import { MergeDialog } from '../dialogs/MergeDialog';
import { SharedKeysDialog } from '../dialogs/SharedKeysDialog';
import { undoTrash } from '../shell/Toasts';
import { TrashView } from './TrashView';
import { StatusDialog } from '../dialogs/StatusDialog';
import { ShareWithAiDialog } from '../dialogs/ShareWithAiDialog';
import { CheckDetailsDialog } from '../dialogs/CheckDetailsDialog';
import { TagDialog } from '../dialogs/TagDialog';
import { AddToProjectDialog } from '../dialogs/AddToProjectDialog';
import { ImportDialog } from '../dialogs/ImportDialog';
import { IdentifierDialog } from '../dialogs/IdentifierDialog';
import { ZoteroDialog } from '../dialogs/ZoteroDialog';
import { ReferencesDialog } from '../dialogs/ReferencesDialog';
import { collectionTree, copyText, personalWsId, withKeys } from '../dialogs/common';
import { useCapability } from '../capabilities';
import { isRemote } from '../../remote/remoteCore';
import { GroupPapers, GroupTree, useGroupLibraries, type GroupLibraries, type GroupScope } from '../groups/GroupLibrary';
import { canShare, ShareWithGroupDialog } from '../groups/GroupLibraryDialogs';
import '../dialogs/dialogs.css';
import { graphOf } from './LibraryGraph';
import { isTrashKey, keys } from '../platformKeys';

type Scope =
  | { kind: 'all' }
  | { kind: 'unfiled' }
  | { kind: 'duplicates' }
  | { kind: 'project'; projectId: Id; collectionId: Id | null }
  | { kind: 'tag'; tagId: Id }
  | { kind: 'trash' };

type Col = 'title' | 'authors' | 'year' | 'venue' | 'key' | 'status' | 'where' | 'added' | 'citations';
const COLS: { id: Col; label: string }[] = [
  { id: 'title', label: 'Title' },
  { id: 'authors', label: 'Authors' },
  { id: 'year', label: 'Year' },
  { id: 'venue', label: 'Venue' },
  { id: 'key', label: 'Key' },
  { id: 'status', label: 'Status' },
  { id: 'where', label: 'Where' },
  { id: 'added', label: 'Added' },
  { id: 'citations', label: 'Citations' },
];
const DEFAULT_COLS: Col[] = ['title', 'authors', 'year', 'venue', 'key', 'status', 'where'];
const COLS_KEY = 'researchbase.library.columns';

interface Filters {
  yearFrom: string;
  yearTo: string;
  venue: string;
  author: string;
  tag: string;
  status: string;
  file: '' | 'available' | 'none';
  importedFrom: string;
  project: string;
}
const NO_FILTERS: Filters = { yearFrom: '', yearTo: '', venue: '', author: '', tag: '', status: '', file: '', importedFrom: '', project: '' };

/** The Library's search words and filters as a saved search holds them (REQ-WS-05). */
function toPaperFilter(query: string, f: Filters): PaperFilter {
  const year = (s: string) => (s ? Number(s) : null);
  return {
    ...NO_FILTER, text: query.trim(), yearFrom: year(f.yearFrom), yearTo: year(f.yearTo), venue: f.venue, author: f.author.trim(), tagId: f.tag,
    status: f.status as PaperFilter['status'], file: f.file, importedFrom: f.importedFrom as PaperFilter['importedFrom'], projectId: f.project,
  };
}

/** A saved search back as the Library's search words and filters. */
function fromPaperFilter(s: PaperFilter): { query: string; filters: Filters } {
  return {
    query: s.text,
    filters: { yearFrom: s.yearFrom === null ? '' : String(s.yearFrom), yearTo: s.yearTo === null ? '' : String(s.yearTo), venue: s.venue, author: s.author, tag: s.tagId, status: s.status, file: s.file, importedFrom: s.importedFrom, project: s.projectId },
  };
}

const sameFilter = (a: PaperFilter, b: PaperFilter) => (Object.keys(NO_FILTER) as (keyof PaperFilter)[]).every((k) => a[k] === b[k]);

function normTitle(t: string) {
  return t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** From this many rows on, the table renders only the rows in view. */
const WINDOW_FROM = 300;
const OVERSCAN = 20;

/** Groups of visible works sharing a DOI or a normalized title. */
export function duplicateGroups(works: WorkView[]): Id[][] {
  const by = new Map<string, Id[]>();
  for (const w of works) {
    // An empty title is no evidence: papers without one are not grouped by it (a reference file may give none).
    const title = normTitle(w.work.title);
    const keys = [w.work.doi ? `doi:${w.work.doi.toLowerCase()}` : null, title ? `t:${title}` : null].filter(Boolean) as string[];
    for (const k of keys) {
      const ids = by.get(k);
      if (ids) ids.push(w.work.id);
      else by.set(k, [w.work.id]);
    }
  }
  const groups: Id[][] = [];
  const seen = new Set<string>();
  for (const ids of by.values()) {
    const uniq = [...new Set(ids)];
    if (uniq.length < 2) continue;
    const sig = [...uniq].sort().join('|');
    if (seen.has(sig)) continue;
    seen.add(sig);
    groups.push(uniq);
  }
  return groups;
}

function descendantIds(snap: CoreSnapshot, collectionId: Id): Set<Id> {
  const out = new Set<Id>([collectionId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of snap.collections) if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
      out.add(c.id);
      grew = true;
    }
  }
  return out;
}

/** `folders`: the scope's folder and its subfolders, computed once per scope rather than per paper (review M2-04). */
function inScope(snap: CoreSnapshot, w: WorkView, scope: Scope, dupIds: Set<Id>, folders: Set<Id> | null = null): boolean {
  switch (scope.kind) {
    case 'all':
      return true;
    case 'unfiled':
      return w.projectIds.length === 0;
    case 'duplicates':
      return dupIds.has(w.work.id);
    case 'project':
      if (!w.projectIds.includes(scope.projectId)) return false;
      if (!scope.collectionId) return true;
      {
        const set = folders ?? descendantIds(snap, scope.collectionId);
        return w.collectionIds.some((c) => set.has(c));
      }
    case 'tag':
      return w.work.tags.includes(scope.tagId);
    case 'trash':
      return false;
  }
}

/**
 * The library. Its view state (search, filters, selection) belongs to the person viewing: when the person changes (the
 * demonstration's switch of member), it starts afresh instead of showing one person's search to another
 * (walkthrough W-I07).
 */
/** Longer than Windows' default double-click time of 500 ms (review M10-09); slower settings are covered by `SECOND_CLICK`. */
export const DETAILS_DELAY_MS = 550;
/**
 * A second click that lands on the details panel where the row's first click was, this soon after it, is that row's
 * double-click: the panel appeared under the pointer between the two clicks. Independent of the system's double-click
 * setting, so a slow double-click still opens the paper (review M10-09).
 */
export const SECOND_CLICK = { ms: 1000, px: 4 } as const;

export function LibraryScreen({ params }: { params: Record<string, string> }) {
  const me = useSnap().me.id;
  return <LibraryFor key={me} params={params} />;
}

function LibraryFor({ params }: { params: Record<string, string> }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [scope, setScope] = useState<Scope>({ kind: 'all' });
  // A group's papers are shown in place of the personal list, never among it.
  const [inGroup, setInGroup] = useState<GroupScope | null>(null);
  const remote = isRemote(core) ? core : null;
  const groupLibraries = useGroupLibraries(remote, snap.groups);
  const groupNow = inGroup ? snap.groups?.groups.find((g) => g.workspaceId === inGroup.workspaceId && g.state === 'open') : undefined;
  const groupView = inGroup ? groupLibraries.views.get(inGroup.workspaceId) : undefined;
  const showGroup = inGroup && groupNow && groupView && remote ? { scope: inGroup, group: groupNow, view: groupView, core: remote } : null;
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [sort, setSort] = useState<{ col: Col; dir: 1 | -1 }>({ col: 'added', dir: -1 });
  const [cols, setCols] = useState<Col[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(COLS_KEY) ?? 'null') as Col[] | null;
      return Array.isArray(v) && v.includes('title') ? v : DEFAULT_COLS;
    } catch {
      return DEFAULT_COLS;
    }
  });
  const [selected, setSelected] = useState<Set<Id>>(new Set());
  const [focus, setFocus] = useState<Id | null>(null);
  const [anchor, setAnchor] = useState<Id | null>(null);
  const [dialog, setDialog] = useState<null | 'import' | 'folder' | 'references' | 'zotero' | 'identifier' | 'export' | 'add' | 'tag' | 'merge' | 'save-search' | 'share-group' | 'status' | 'shared-keys' | 'unpublished' | 'look-up' | 'check' | 'check-all' | 'share-ai'>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [scholarNext, setScholarNext] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableSectionElement>(null);

  useEffect(() => localStorage.setItem(COLS_KEY, JSON.stringify(cols)), [cols]);
  useEffect(() => {
    const d = params.dialog;
    if (d === 'import' || d === 'folder' || d === 'references' || d === 'zotero' || d === 'identifier' || d === 'export') setDialog(d);
    if (d === 'check') setDialog('check-all');
  }, [params.dialog]);
  useEffect(() => {
    if (params.scope === 'trash' || params.scope === 'duplicates') { setScope({ kind: params.scope }); setInGroup(null); setSavedId(null); setSelected(new Set()); }
    // Library on the rail, from Trash: back to all papers (Run 4 W7).
    else if (params.scope === 'all') { setScope({ kind: 'all' }); setInGroup(null); setSelected(new Set()); }
  }, [params]);
  // From “Shared with me”: the group's project, each time it is opened from there.
  useEffect(() => {
    if (params.group) setInGroup({ workspaceId: params.group, projectId: params.project ?? null, folderId: null });
  }, [params]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !t.closest('input, textarea, select, [contenteditable="true"]') && !document.querySelector('.dialog')) {
        e.preventDefault();
        searchRef.current?.focus();
      }
      // The last removal that is still announced (U-14); in a text field Ctrl+Z is the field's own. Outside one, the
      // window's own undo would take back earlier typing in a field, so it is never left to it (Run 4 W7).
      const writing = !!t.closest('input:not([type="checkbox"]), textarea, select, [contenteditable="true"]') || !!document.querySelector('.dialog');
      const k = e.key.toLowerCase();
      if (!writing && (e.ctrlKey || e.metaKey) && !e.altKey && (k === 'z' || k === 'y')) {
        e.preventDefault();
        const undo = core.getSnapshot().notices.findLast((n) => n.undo);
        if (k === 'z' && !e.shiftKey && undo) void undoTrash(core, undo);
        else hint(k === 'z' && !e.shiftKey ? keys('Nothing to undo here. Papers moved to Trash come back with Ctrl+Z while their notice shows, or from Trash.') : 'Nothing to redo here.');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Stable props, so that the memoized tree does not re-render on scroll (review M2-04).
  const chooseScope = useCallback((s: Scope) => { setScope(s); setSelected(new Set()); setInGroup(null); }, []);
  const chooseGroup = useCallback((s: GroupScope) => { setInGroup(s); setSelected(new Set()); setFocus(null); setSavedId(null); }, []);
  // Those shown first, so that what was just imported into a folder is at hand there.
  const undecided = useMemo(() => { const own = personalWsId(snap); return snap.works.filter((w) => w.work.metadataReview && w.work.workspaceId === own && w.work.status !== 'unpublished' && !isConfirmed(w.work)).map((w) => w.work); }, [snap.works, snap.workspaces]);
  const canLookUp = useCapability('identifierLookup') && isRemote(core);
  const withIdentifier = useMemo(() => { const own = personalWsId(snap); return snap.works.filter(({ work: w }) => w.metadataReview === 'pdf' && w.workspaceId === own && (w.doi || w.arxiv) && w.status !== 'unpublished' && w.status !== 'under-review').length; }, [snap.works, snap.workspaces]);
  const unchecked = useMemo(() => { const own = personalWsId(snap); return snap.works.filter((w) => w.work.metadataReview && w.work.workspaceId === own).map((w) => w.work.id); }, [snap.works, snap.workspaces]);
  const trashCount = useMemo(() => core.trashedWorks().length, [core, snap]);
  const dupGroups = useMemo(() => duplicateGroups(snap.works), [snap.works]);
  const dupIds = useMemo(() => new Set(dupGroups.flat()), [dupGroups]);
  // Keyed on the snapshot object, not its revision: the Trash list can change without a new revision (review M1-12).
  const trashed = useMemo(() => (scope.kind === 'trash' ? core.trashedWorks() : []), [scope.kind, core, snap]);

  // Full-text search in the core (details and PDF text), next to the instant filter over the details shown.
  const fullText = useCapability('search');
  const references = useCapability('referenceImport');
  const [textHits, setTextHits] = useState<{ query: string; hits: Set<Id> } | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (!fullText || q.length < 2) { setTextHits(null); return; }
    let live = true;
    const t = setTimeout(() => {
      core.searchText(q).then((ids) => { if (live) setTextHits({ query: q, hits: new Set(ids) }); }, () => undefined);
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [query, fullText, core, snap.rev]);
  const hitsNow = textHits && textHits.query === query.trim() ? textHits.hits : null;

  // A paper whose title is also a paper's in another workspace (a personal and a group copy) says which copy it is,
  // next to its title: the Where column alone was clipped (walkthrough W-I04).
  // With one workspace there are no copies, and nothing is computed (review M10-10); otherwise each title is
  // normalized once, and only when the papers or workspaces change.
  const copyLabel = useMemo(() => {
    const out = new Map<Id, string>();
    if (snap.workspaces.length < 2) return out;
    const workspaces = new Map<string, Set<Id>>();
    const keys = snap.works.map((w) => w.work.title.trim().toLowerCase().replace(/\s+/g, ' '));
    snap.works.forEach((w, i) => {
      const k = keys[i]!;
      if (k) (workspaces.get(k) ?? workspaces.set(k, new Set()).get(k)!).add(w.work.workspaceId);
    });
    const personal = personalWsId(snap);
    snap.works.forEach((w, i) => {
      if ((workspaces.get(keys[i]!)?.size ?? 0) < 2) return;
      out.set(w.work.id, w.work.workspaceId === personal ? 'personal copy' : `copy in ${snap.workspaces.find((x) => x.id === w.work.workspaceId)?.name ?? 'a group'}`);
    });
    return out;
    // personalWsId reads only the workspaces.
  }, [snap.works, snap.workspaces]);
  const rows = useMemo(() => {
    const tags = new Map(snap.tags.map((t) => [t.id, t.name]));
    const ctx = { tagName: (id: Id) => tags.get(id) ?? '', ...(hitsNow ? { textHits: hitsNow } : {}) };
    const folders = scope.kind === 'project' && scope.collectionId ? descendantIds(snap, scope.collectionId) : null;
    // The same matching as a saved search (domain/library/savedSearch.ts), so a saved search shows what was saved.
    const pf = toPaperFilter(query, filters);
    const list = snap.works.filter((w) => inScope(snap, w, scope, dupIds, folders) && matchesFilter(w, pf, ctx));
    const val = (w: WorkView): string | number => {
      switch (sort.col) {
        case 'title': return w.work.title.toLowerCase();
        case 'authors': return authorsShort(namesOf(w.work)).toLowerCase();
        case 'year': return w.work.year ?? -1;
        case 'venue': return placeOf(w.work).toLowerCase();
        case 'key': return w.work.citationKey.toLowerCase();
        case 'status': return w.reader?.status ?? 'unread';
        case 'where': return w.sync.residency;
        case 'added': return w.work.addedAt;
        case 'citations': return w.work.citationCount ?? -1;
      }
    };
    return [...list].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir || a.work.id.localeCompare(b.work.id);
    });
  }, [snap, scope, query, filters, sort, dupIds, hitsNow]);

  // Drop selection of rows that are no longer visible.
  useEffect(() => {
    const visible = new Set(rows.map((r) => r.work.id));
    setSelected((s) => {
      const n = new Set([...s].filter((id) => visible.has(id)));
      return n.size === s.size ? s : n;
    });
  }, [rows]);

  const selIds = rows.filter((r) => selected.has(r.work.id)).map((r) => r.work.id);
  const focusWork = focus && snap.works.some((w) => w.work.id === focus) ? focus : (selIds[0] ?? null);
  // The details panel takes room only when a paper is selected (walkthrough W-I03). When it is not yet shown, it
  // appears once the selection has stayed for longer than the gap between a double-click's two clicks: appearing at
  // the first click would move the table under the pointer, and the second click would land on the panel instead of
  // opening the paper. Once shown, it follows the selection at once.
  const detailsWanted = !!focusWork && scope.kind !== 'trash';
  const [detailsShown, setDetailsShown] = useState(false);
  useEffect(() => {
    if (!detailsWanted) { setDetailsShown(false); return; }
    if (detailsShown) return;
    const t = setTimeout(() => setDetailsShown(true), DETAILS_DELAY_MS);
    return () => clearTimeout(t);
  }, [detailsWanted, detailsShown]);
  const activeFilters = Object.values(filters).filter(Boolean).length;
  // A saved search shown: its words and filters are the Library's until the person changes them (REQ-WS-05).
  const [savedId, setSavedId] = useState<Id | null>(null);
  const current = toPaperFilter(query, filters);
  const activeSaved = savedId ? snap.savedSearches.find((s) => s.id === savedId && sameFilter(s.filter, current)) ?? null : null;
  const applySaved = useCallback((s: SavedSearch) => {
    const v = fromPaperFilter(s.filter);
    setScope({ kind: 'all' });
    setInGroup(null);
    setSelected(new Set());
    setQuery(v.query);
    setFilters(v.filters);
    setShowFilters(Object.values(v.filters).some(Boolean));
    setSavedId(s.id);
  }, []);

  const lastRowClick = useRef<{ id: Id; x: number; y: number; t: number } | null>(null);
  const clickRow = (e: MouseEvent, id: Id) => {
    lastRowClick.current = { id, x: e.clientX, y: e.clientY, t: Date.now() };
    const ids = rows.map((r) => r.work.id);
    if (e.shiftKey && anchor) {
      const a = ids.indexOf(anchor);
      const b = ids.indexOf(id);
      const range = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
      setSelected(new Set(e.ctrlKey || e.metaKey ? [...selected, ...range] : range));
    } else if (e.ctrlKey || e.metaKey) {
      const n = new Set(selected);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      setSelected(n);
      setAnchor(id);
    } else {
      setSelected(new Set([id]));
      setAnchor(id);
    }
    setFocus(id);
  };

  const focusRow = (id: Id) => {
    setFocus(id);
    const el = tableRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
    if (el) { el.focus(); return; }
    // Outside the rendered window: scroll to it, then focus it once rendered.
    const i = rows.findIndex((r) => r.work.id === id);
    if (i >= 0 && wrapRef.current) wrapRef.current.scrollTop = Math.max(0, i * win.rowH - win.height / 2);
    pendingFocus.current = id;
  };

  // Large libraries render only the rows in view (TC-PERF-02, review M1-07); spacer rows keep the scroll height.
  const wrapRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<Id | null>(null);
  const windowed = rows.length > WINDOW_FROM;
  /** `span`: the rows in view from their real positions, when every row is rendered and laid out (review M5-08). */
  const [win, setWin] = useState<{ top: number; height: number; rowH: number; span: { first: number; last: number } | null }>({ top: 0, height: 800, rowH: 33, span: null });
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const first = el.querySelector<HTMLElement>('tbody tr[data-id]');
      // Not windowed, every row is in the document in order, and rows differ in height (titles wrap, snippets add a
      // line): the rows in view are found by their positions, by binary search, not estimated from the first row.
      let span: { first: number; last: number } | null = null;
      if (!windowed && first && first.getBoundingClientRect().height > 0) {
        const trs = el.querySelectorAll<HTMLElement>('tbody tr[data-id]');
        const box = el.getBoundingClientRect();
        const lowest = (pred: (r: DOMRect) => boolean) => {
          let lo = 0;
          let hi = trs.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (pred(trs[mid]!.getBoundingClientRect())) hi = mid;
            else lo = mid + 1;
          }
          return lo;
        };
        span = { first: lowest((r) => r.bottom > box.top), last: lowest((r) => r.top >= box.top + el.clientHeight) };
      }
      setWin((w) => {
        const rowH = first?.offsetHeight || w.rowH;
        const same = w.top === el.scrollTop && w.height === el.clientHeight && w.rowH === rowH && w.span?.first === span?.first && w.span?.last === span?.last;
        return same ? w : { top: el.scrollTop, height: el.clientHeight, rowH, span };
      });
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(el);
    return () => { el.removeEventListener('scroll', update); ro?.disconnect(); };
  });
  // The rows in view, with a margin, whether or not the table is windowed: snippets are asked for these only.
  const span = !windowed ? win.span : null;
  const viewFirst = Math.max(0, (span ? span.first : Math.floor(win.top / win.rowH)) - OVERSCAN);
  const viewLast = Math.min(rows.length, (span ? span.last : Math.ceil((win.top + win.height) / win.rowH)) + OVERSCAN);
  const first = windowed ? viewFirst : 0;
  const last = windowed ? viewLast : rows.length;
  // The focused row stays rendered when it scrolls out of the window, so keyboard focus is never lost, and one
  // rendered row always holds the tab stop (review M2-03).
  const focusIdx = focusWork ? rows.findIndex((r) => r.work.id === focusWork) : -1;
  const rendered: number[] = [];
  if (focusIdx >= 0 && focusIdx < first) rendered.push(focusIdx);
  for (let k = first; k < last; k++) rendered.push(k);
  if (focusIdx >= last) rendered.push(focusIdx);
  const tabStop = focusIdx >= 0 ? focusWork : rows[first]?.work.id;

  // Snippets only for the search hits in view, asked for in one call per view (review M3-02: building them for all
  // 200 hits read 40 MB of text in the target library; review M4-01: also when the table is not windowed). They
  // belong to one query: a new result for the same query (after any change to the library) keeps them on screen
  // and refreshes those in view in place (review M4-06).
  const [snips, setSnips] = useState<{ query: string; map: Map<Id, { text: string; of: typeof textHits }> }>({ query: '', map: new Map() });
  const snipsNow = hitsNow && textHits && snips.query === textHits.query ? snips.map : null;
  const inView: Id[] = [];
  for (const k of rendered) if (k >= viewFirst && k < viewLast) inView.push(rows[k]!.work.id);
  const wanted = hitsNow ? inView.filter((id) => hitsNow.has(id) && snipsNow?.get(id)?.of !== textHits).slice(0, 60) : [];
  const wantedKey = wanted.join(' ');
  useEffect(() => {
    if (!wanted.length || !textHits) return;
    let live = true;
    const forHits = textHits;
    const t = setTimeout(() => {
      core.searchSnippets(forHits.query, wanted).then((hits) => {
        if (!live) return;
        setSnips((s) => {
          const map = new Map(s.query === forHits.query ? s.map : []);
          for (const h of hits) map.set(h.workId, { text: h.snippet, of: forHits });
          // A paper without a snippet (gone meanwhile) is not asked for again for this result.
          for (const id of wanted) if (map.get(id)?.of !== forHits) map.set(id, { text: '', of: forHits });
          return { query: forHits.query, map };
        });
      }, () => undefined);
    }, 50);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey, textHits, core]);
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    const el = tableRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
    if (el) { pendingFocus.current = null; el.focus(); }
  });

  const onTableKey = (e: KeyboardEvent) => {
    // Only keys pressed on a row move through the table; Enter or Space on a header button sorts (review M2-03).
    if (!(e.target instanceof HTMLElement) || !e.target.matches('tr[data-id]')) return;
    const ids = rows.map((r) => r.work.id);
    if (ids.length === 0) return;
    const i = focusWork ? ids.indexOf(focusWork) : -1;
    const page = Math.max(1, Math.floor(win.height / win.rowH) - 1);
    const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -ids.length, End: ids.length };
    if (e.key in step) {
      const next = ids[Math.max(0, Math.min(ids.length - 1, i + step[e.key]!))]!;
      if (e.shiftKey) {
        // The range from the anchor (the last row chosen without Shift) to the new row, as Shift-click selects
        // (review M3-06: Shift with Page Down or End selected only the target row).
        const from = anchor && ids.includes(anchor) ? anchor : (focusWork ?? next);
        if (from !== anchor) setAnchor(from);
        const a = ids.indexOf(from);
        const b = ids.indexOf(next);
        setSelected(new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1)));
      } else if (!e.ctrlKey && !e.metaKey) {
        setSelected(new Set([next]));
        setAnchor(next);
      }
      focusRow(next);
    } else if (e.key === ' ' && focusWork) {
      const n = new Set(selected);
      if (n.has(focusWork)) n.delete(focusWork);
      else n.add(focusWork);
      setSelected(n);
    } else if (e.key === 'Enter' && focusWork) {
      nav.openPaper(focusWork, snap.works.find((w) => w.work.id === focusWork)?.reader?.lastPiece ?? undefined);
    } else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) {
      setSelected(new Set(ids));
    } else if (e.key === 'Escape') {
      setSelected(new Set());
    } else if (isTrashKey(e) && scope.kind !== 'trash') {
      // To Trash, with Undo in its notice and Ctrl+Z (Run 4 W7).
      const ids = selIds.length ? selIds : focusWork ? [focusWork] : [];
      if (ids.length) void core.trashWorks(ids);
    } else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && focusWork && scope.kind !== 'trash') {
      if (!selected.has(focusWork)) setSelected(new Set([focusWork]));
      const r = (e.target as HTMLElement).getBoundingClientRect();
      setRowMenu({ x: r.left + 40, y: r.bottom });
    } else return;
    e.preventDefault();
  };

  const scopeTitle = (() => {
    switch (scope.kind) {
      case 'all': return 'All papers';
      case 'unfiled': return 'Unfiled';
      case 'duplicates': return 'Possible duplicates';
      case 'trash': return 'Trash';
      case 'tag': return `Tag: ${snap.tags.find((t) => t.id === scope.tagId)?.name ?? ''}`;
      case 'project': {
        const p = snap.projects.find((x) => x.id === scope.projectId);
        const c = scope.collectionId ? snap.collections.find((x) => x.id === scope.collectionId) : null;
        return `${p?.name ?? ''}${c ? ` › ${c.name}` : ''}`;
      }
    }
  })();

  const statusItems: MenuItem[] = (Object.keys(STATUS_LABEL) as ReadingStatus[]).map((s) => ({ label: STATUS_LABEL[s].label, onSelect: () => void core.setReadingStatus(selIds, s) }));
  // The selection bar's actions on a right-click, Shift+F10 or the Menu key (Run 4 W7).
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number } | null>(null);
  const rowMenuItems: MenuItem[] = [
    { label: selIds.length === 1 ? 'Open' : `Open the first of ${selIds.length}`, onSelect: () => { const id = selIds[0]; if (id) nav.openPaper(id, snap.works.find((w) => w.work.id === id)?.reader?.lastPiece ?? undefined); }, shortcut: 'Enter' },
    { label: 'Export BibTeX / TeX…', onSelect: () => setDialog('export') },
    { label: 'Copy \\cite', onSelect: () => void (async () => { const cited = await withKeys(core, snap, selIds.map((id) => snap.works.find((w) => w.work.id === id)!.work)); const cite = `\\cite{${cited.map((w) => w.citationKey).join(',')}}`; setCopied((await copyText(cite)) ? `Copied ${cite}` : cite); })() },
    { label: 'Add to…', onSelect: () => setDialog('add') },
    { label: 'Tag…', onSelect: () => setDialog('tag') },
    { label: 'Check details…', onSelect: () => setDialog('check') },
    ...(canLookUp ? [{ label: 'Look up details…', onSelect: () => setDialog('look-up') }] : []),
    { label: 'Publication status…', onSelect: () => setDialog('status') },
    // Claude Desktop, ChatGPT desktop and other applications on this computer (ADR 0057): the desktop application only.
    ...(isRemote(core) ? [{ label: 'Share with AI applications…', onSelect: () => setDialog('share-ai') }] : []),
    // Google lets no program read Scholar: the browser opens it, and what is found there comes back by Paste references (Run 4 W3).
    ...(selIds.length === 1 && desktopBridge() ? [{ label: 'Search Google Scholar for its title', onSelect: () => {
      const w = snap.works.find((x) => x.work.id === selIds[0])?.work;
      if (!w?.title) return;
      void desktopBridge()!.openExternal(IN_BROWSER.find((b) => b.id === 'scholar')!.url(w.title));
      setScholarNext(true);
    } }] : []),
    { label: 'Graph of these papers', disabled: selIds.length > MOST_DRAWN, reason: `Select at most ${MOST_DRAWN} papers`, onSelect: () => nav.goArea('graph', graphOf(selIds)) },
    { label: 'Show links', disabled: selIds.length > MOST_DRAWN, reason: `Select at most ${MOST_DRAWN} papers`, onSelect: () => nav.goArea('discover', { scope: 'local', seed: selIds.join(',') }) },
    ...(scope.kind === 'project' && scope.collectionId ? [{ label: 'Remove from this folder', onSelect: () => void core.removeFromCollection(selIds, scope.projectId, scope.collectionId) }] : []),
    ...(scope.kind === 'project' ? [{ label: 'Remove from this project', onSelect: () => void core.removeFromCollection(selIds, scope.projectId) }] : []),
    { label: '', separator: true },
    { label: 'Move to Trash', danger: true, shortcut: 'Delete', onSelect: () => void core.trashWorks(selIds) },
  ];
  const colItems: MenuItem[] = COLS.map((c) => ({
    label: c.label,
    icon: cols.includes(c.id) ? <Check size={13} /> : undefined,
    disabled: c.id === 'title',
    reason: c.id === 'title' ? 'Always shown' : undefined,
    onSelect: () => setCols(cols.includes(c.id) ? cols.filter((x) => x !== c.id) : COLS.map((x) => x.id).filter((x) => x === c.id || cols.includes(x))),
  }));
  const importItems: MenuItem[] = [
    { label: 'Import PDFs…', onSelect: () => setDialog('import'), shortcut: keys('Ctrl+O') },
    { label: 'Import a folder…', onSelect: () => setDialog('folder') },
    ...(references ? [{ label: 'Import references (BibTeX, RIS, CSL-JSON, CSV)…', onSelect: () => setDialog('references') }] : []),
    { label: 'Add by DOI or arXiv ID…', onSelect: () => setDialog('identifier') },
    { separator: true, label: '' },
    { label: 'Import from Zotero…', onSelect: () => setDialog('zotero') },
  ];
  // Any two papers of the person's own: the dialog warns where nothing says that they are one (U-32).
  const mergePair = selIds.length === 2 && selIds.every((id) => snap.works.find((w) => w.work.id === id)?.work.workspaceId === personalWsId(snap));

  const header = (c: Col) => {
    const label = COLS.find((x) => x.id === c)!.label;
    const active = sort.col === c;
    return (
      <th key={c} aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <button type="button" onClick={() => setSort({ col: c, dir: active ? (sort.dir === 1 ? -1 : 1) : c === 'added' || c === 'citations' || c === 'year' ? -1 : 1 })}>
          {label} {active && (sort.dir === 1 ? <ArrowUp size={11} aria-hidden /> : <ArrowDown size={11} aria-hidden />)}
        </button>
      </th>
    );
  };

  return (
    <div className="page">
      <div className="lib-layout">
        <SidePanel id="library-tree" side="left" initial={232} min={170} max={380} label="Collections">
          <LibraryTree snap={snap} scope={scope} setScope={(s) => { setSavedId(null); chooseScope(s); }} dupCount={dupIds.size} trashCount={trashCount} activeSaved={activeSaved?.id ?? null} onSaved={applySaved} groupViews={groupLibraries.views} groupScope={showGroup?.scope ?? null} onGroup={chooseGroup} />
        </SidePanel>
        {showGroup && <GroupPapers core={showGroup.core} group={showGroup.group} view={showGroup.view} scope={showGroup.scope} onScope={chooseGroup} reload={groupLibraries.reload} />}
        {!showGroup && <div className="lib-center">
          <div className="lib-toolbar">
            <h1 style={{ fontSize: 15, marginRight: 6 }}>{activeSaved ? activeSaved.name : scopeTitle}</h1>
            {activeSaved && <SavedSearchGone saved={activeSaved} snap={snap} />}
            <span className="muted small">{scope.kind === 'trash' ? plural(trashed.length, 'paper') : plural(rows.length, 'paper')}</span>
            <span className="spacer" />
            <input
              ref={searchRef}
              className="input input-search"
              type="search"
              placeholder="Search title, author, key, text, your notes  /"
              aria-label="Search library"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              style={{ width: 300 }}
            />
            <button type="button" className={`btn btn-sm ${activeFilters ? 'btn-ai' : ''}`} aria-pressed={showFilters} onClick={() => setShowFilters((x) => !x)}>
              <Filter size={13} aria-hidden /> Filters{activeFilters ? ` (${activeFilters})` : ''}
            </button>
            {!activeSaved && !isEmptyFilter(current) && scope.kind !== 'trash' && (
              <button type="button" className="btn btn-sm" onClick={() => setDialog('save-search')} title="Keep these search words and filters as a collection that updates itself">
                Save search
              </button>
            )}
            <MenuButton label="Choose columns" items={colItems} className="btn btn-sm">
              <Columns3 size={13} aria-hidden /> Columns
            </MenuButton>
            <MenuButton label="Import" items={importItems} className="btn btn-sm btn-primary">
              <Upload size={13} aria-hidden /> Import <ChevronDown size={12} aria-hidden />
            </MenuButton>
          </div>
          {showFilters && <FilterBar snap={snap} filters={filters} setFilters={setFilters} />}
          {snap.sharedKeys.length > 0 && scope.kind !== 'trash' && (
            <div className="callout callout-warn small" role="note">
              {snap.sharedKeys.length === 1 ? 'A citation key' : `${snap.sharedKeys.length} citation keys`} may mean more than one paper.{' '}
              <button type="button" className="link-btn" onClick={() => setDialog('shared-keys')}>Decide…</button>
            </div>
          )}
          {canLookUp && scope.kind !== 'trash' && snap.settings.identifierLookup && snap.settings.lookupAfterImport === null && withIdentifier > 0 && (
            <div className="callout small" role="note" aria-label="Look up details after an import">
              {plural(withIdentifier, 'new paper')} {withIdentifier === 1 ? 'carries' : 'carry'} a DOI or arXiv identifier. Shall ResearchBase look up the details at Crossref and arXiv (and, for a DOI that Crossref does not know, ask doi.org whether it is registered), now and after each import? Only the identifier is sent, never for papers marked as unpublished. What is found is offered, not filled in.{' '}
              <button type="button" className="btn btn-sm" onClick={() => void core.updateSettings({ lookupAfterImport: true })}>Yes, from now on</button>{' '}
              <button type="button" className="btn btn-sm" onClick={() => void core.updateSettings({ lookupAfterImport: false })}>No, only when I ask</button>
            </div>
          )}
          {unchecked.length > 0 && scope.kind !== 'trash' && (
            <div className="callout small" role="note">
              Nobody has checked the details of {plural(unchecked.length, 'paper')} yet.{' '}
              <button type="button" className="link-btn" onClick={() => setDialog('check-all')}>Check them in a table…</button>
              {undecided.length > 0 && <>{' '}Are some of them unpublished?{' '}<button type="button" className="link-btn" onClick={() => setDialog('unpublished')}>Say which…</button></>}
            </div>
          )}
          {scope.kind === 'trash' ? (
            <TrashView works={trashed} />
          ) : rows.length === 0 ? (
            <Empty
              title={snap.works.length === 0 ? 'Your library is empty' : 'No papers match'}
              icon={<LibIcon size={28} />}
              actions={
                snap.works.length === 0 ? (
                  <>
                    <button type="button" className="btn btn-primary" onClick={() => setDialog('import')}>Import PDFs</button>
                    <button type="button" className="btn" onClick={() => setDialog('zotero')}>Import from Zotero</button>
                    <button type="button" className="btn" onClick={() => setDialog('identifier')}>Add by DOI or arXiv ID</button>
                  </>
                ) : (
                  <button type="button" className="btn" onClick={() => { setQuery(''); setFilters(NO_FILTERS); }}>Clear search and filters</button>
                )
              }
            >
              {snap.works.length === 0 ? 'Import papers to start. Everything stays on this computer unless you share it.' : 'Try fewer words or clear the filters.'}
            </Empty>
          ) : (
            <div className="table-wrap" style={{ flex: 1 }} onKeyDown={onTableKey} ref={wrapRef}>
              <table className="table lib-table" role="grid" aria-label="Papers" aria-multiselectable="true" aria-rowcount={rows.length + 1}>
                <thead>
                  <tr>
                    <th style={{ width: 28 }}>
                      <input
                        type="checkbox"
                        aria-label="Select all"
                        checked={selIds.length > 0 && selIds.length === rows.length}
                        ref={(el) => { if (el) el.indeterminate = selIds.length > 0 && selIds.length < rows.length; }}
                        onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.work.id)) : new Set())}
                      />
                    </th>
                    {cols.map(header)}
                  </tr>
                </thead>
                <tbody ref={tableRef}>
                  {rendered.map((k, n) => {
                    const w = rows[k]!;
                    const isSel = selected.has(w.work.id);
                    const gap = k - (n === 0 ? 0 : rendered[n - 1]! + 1);
                    return (
                      <Fragment key={w.work.id}>
                      {gap > 0 && <tr aria-hidden="true" className="spacer-row" style={{ height: gap * win.rowH }}><td colSpan={cols.length + 1} /></tr>}
                      <tr
                        data-id={w.work.id}
                        aria-rowindex={k + 2}
                        className={isSel ? 'is-selected' : ''}
                        aria-selected={isSel}
                        tabIndex={w.work.id === tabStop ? 0 : -1}
                        onClick={(e) => clickRow(e, w.work.id)}
                        onDoubleClick={() => nav.openPaper(w.work.id, w.reader?.lastPiece ?? undefined)}
                        onFocus={() => setFocus(w.work.id)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          if (!selected.has(w.work.id)) { setSelected(new Set([w.work.id])); setAnchor(w.work.id); }
                          setFocus(w.work.id);
                          setRowMenu({ x: e.clientX, y: e.clientY });
                        }}
                      >
                        <td onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            tabIndex={-1}
                            aria-label={`Select ${w.work.title || 'Untitled paper'}`}
                            checked={isSel}
                            onChange={() => {
                              const n = new Set(selected);
                              if (n.has(w.work.id)) n.delete(w.work.id);
                              else n.add(w.work.id);
                              setSelected(n);
                              setFocus(w.work.id);
                            }}
                          />
                        </td>
                        {cols.map((c) => (
                          <Cell key={c} c={c} w={w} snap={snap} copy={copyLabel.get(w.work.id)} snippet={(hitsNow?.has(w.work.id) && snipsNow?.get(w.work.id)?.text) || undefined} />
                        ))}
                      </tr>
                      </Fragment>
                    );
                  })}
                  {rendered.length > 0 && rendered.at(-1)! + 1 < rows.length && (
                    <tr aria-hidden="true" className="spacer-row" style={{ height: (rows.length - rendered.at(-1)! - 1) * win.rowH }}><td colSpan={cols.length + 1} /></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          {selIds.length > 0 && scope.kind !== 'trash' && (
            <div className="selection-bar" role="toolbar" aria-label="Selection actions">
              <strong className="small">{selIds.length} selected</strong>
              <button type="button" className="btn btn-sm" onClick={() => setDialog('export')}>
                <FileOutput size={13} aria-hidden /> Export BibTeX / TeX
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  const cited = await withKeys(core, snap, selIds.map((id) => snap.works.find((w) => w.work.id === id)!.work));
                  const cite = `\\cite{${cited.map((w) => w.citationKey).join(',')}}`;
                  setCopied((await copyText(cite)) ? `Copied ${cite}` : cite);
                }}
              >
                <Copy size={13} aria-hidden /> Copy \cite
              </button>
              <button type="button" className="btn btn-sm" onClick={() => setDialog('add')}>
                <FolderPlus size={13} aria-hidden /> Add to…
              </button>
              {remote && canShare(groupLibraries.views) && (
                <button type="button" className="btn btn-sm" onClick={() => setDialog('share-group')}>
                  <Users size={13} aria-hidden /> Share with a group…
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => setDialog('tag')}>
                <TagIcon size={13} aria-hidden /> Tag
              </button>
              <button type="button" className="btn btn-sm" title="Title, authors, year and the rest of these papers in one table, with what their PDFs say" onClick={() => setDialog('check')}>
                <ListChecks size={13} aria-hidden /> Check details
              </button>
              {canLookUp && (
                <button type="button" className="btn btn-sm" title="Complete these papers from Crossref, arXiv and OpenAlex. You see first what would be sent." onClick={() => setDialog('look-up')}>
                  <Globe size={13} aria-hidden /> Look up details…
                </button>
              )}
              <MenuButton label="Mark reading status" items={statusItems} className="btn btn-sm">
                Mark… <ChevronDown size={12} aria-hidden />
              </MenuButton>
              <button type="button" className="btn btn-sm" title="Say whether these papers are published. What nobody confirmed goes only to a model on this computer." onClick={() => setDialog('status')}>
                <Check size={13} aria-hidden /> Publication status…
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={selIds.length > MOST_DRAWN}
                title={selIds.length > MOST_DRAWN ? `Select at most ${MOST_DRAWN} papers` : 'Exactly these papers, linked by citation, author, venue and words. Worked out on this computer; nothing is sent.'}
                onClick={() => nav.goArea('graph', graphOf(selIds))}
              >
                <Network size={13} aria-hidden /> Graph of these papers
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={selIds.length > MOST_DRAWN}
                title={selIds.length > MOST_DRAWN ? `Select at most ${MOST_DRAWN} papers` : 'These papers with what they cite, what cites them and what you linked, in your library. Nothing is sent.'}
                onClick={() => nav.goArea('discover', { scope: 'local', seed: selIds.join(',') })}
              >
                <Network size={13} aria-hidden /> Show links
              </button>
              <button type="button" className="btn btn-sm" title="Order these papers by how they fit what you read, and start the first pass. Nothing is sent." onClick={() => { triageOf(core).set({ of: 'chosen', chosen: selIds }); nav.goArea('discover', { scope: 'triage' }); }}>
                <ListChecks size={13} aria-hidden /> Triage
              </button>
              {mergePair && (
                <button type="button" className="btn btn-sm" onClick={() => setDialog('merge')}>
                  <Dup size={13} aria-hidden /> Merge
                </button>
              )}
              {scope.kind === 'project' && scope.collectionId && (
                <button type="button" className="btn btn-sm" title="Out of this folder and those inside it. The papers stay in the project and in your library." onClick={() => void core.removeFromCollection(selIds, scope.projectId, scope.collectionId)}>
                  <FolderMinus size={13} aria-hidden /> Remove from this folder
                </button>
              )}
              {scope.kind === 'project' && (
                <button type="button" className="btn btn-sm" title="Out of this project and all its folders. The papers stay in your library." onClick={() => void core.removeFromCollection(selIds, scope.projectId)}>
                  <FolderMinus size={13} aria-hidden /> Remove from this project
                </button>
              )}
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => void core.trashWorks(selIds)}>
                <Trash2 size={13} aria-hidden /> Move to Trash
              </button>
              {copied && <span className="small mono truncate" style={{ maxWidth: 360 }}>{copied}</span>}
              {scholarNext && (
                <span className="small" role="status" data-testid="scholar-next">
                  Google Scholar opened in your browser. There choose Cite, then BibTeX, and copy it; then{' '}
                  <button type="button" className="link-btn" onClick={() => { setScholarNext(false); nav.goArea('discover', { scope: 'outside', how: 'web' }); }}>paste it here</button>.
                </span>
              )}
              <span className="spacer" />
              <button type="button" className="icon-btn" aria-label="Clear selection" onClick={() => setSelected(new Set())}>
                <X size={14} />
              </button>
            </div>
          )}
        </div>}
        {/* The details take room only when there is a paper to show: the table gets the width otherwise (walkthrough
            W-I03). */}
        {!showGroup && detailsWanted && detailsShown && focusWork && (
          <div
            style={{ display: 'contents' }}
            onClickCapture={(e) => {
              const c = lastRowClick.current;
              if (!c || Date.now() - c.t > SECOND_CLICK.ms || Math.abs(e.clientX - c.x) > SECOND_CLICK.px || Math.abs(e.clientY - c.y) > SECOND_CLICK.px) return;
              lastRowClick.current = null;
              e.stopPropagation();
              e.preventDefault();
              nav.openPaper(c.id, snap.works.find((w) => w.work.id === c.id)?.reader?.lastPiece ?? undefined);
            }}
          >
            <SidePanel id="library-details" side="right" initial={340} min={260} max={560} label="Paper details">
              <PaperDetails workId={focusWork} />
            </SidePanel>
          </div>
        )}
      </div>

      {rowMenu && selIds.length > 0 && <PopupMenu x={rowMenu.x} y={rowMenu.y} items={rowMenuItems} label={`Actions for ${selIds.length === 1 ? 'the selected paper' : `${selIds.length} selected papers`}`} onClose={() => { setRowMenu(null); focusRow(focusWork ?? selIds[0]!); }} />}
      {(dialog === 'import' || dialog === 'folder') && <ImportDialog mode={dialog === 'import' ? 'files' : 'folder'} onClose={() => setDialog(null)} />}
      {dialog === 'identifier' && <IdentifierDialog onClose={() => setDialog(null)} />}
      {dialog === 'zotero' && <ZoteroDialog onClose={() => setDialog(null)} />}
      {dialog === 'references' && <ReferencesDialog onClose={() => setDialog(null)} />}
      {dialog === 'export' && <ExportDialog workIds={selIds.length ? selIds : rows.map((r) => r.work.id)} onClose={() => setDialog(null)} title={selIds.length ? undefined : `Export ${scopeTitle} (${rows.length})`} />}
      {dialog === 'add' && <AddToProjectDialog workIds={selIds} onClose={() => setDialog(null)} />}
      {dialog === 'share-group' && remote && <ShareWithGroupDialog core={remote} groups={snap.groups?.groups ?? []} libraries={groupLibraries} workIds={selIds} onClose={() => setDialog(null)} />}
      {dialog === 'look-up' && <CheckDetailsDialog lookUp workIds={selIds.filter((id) => snap.works.some((w) => w.work.id === id && isPersonalWork(snap, w)))} onClose={() => setDialog(null)} />}
      {dialog === 'check' && <CheckDetailsDialog workIds={selIds.filter((id) => snap.works.some((w) => w.work.id === id && isPersonalWork(snap, w)))} onClose={() => setDialog(null)} />}
      {dialog === 'check-all' && <CheckDetailsDialog workIds={unchecked} onClose={() => setDialog(null)} />}
      {dialog === 'tag' && <TagDialog workIds={selIds} onClose={() => setDialog(null)} />}
      {dialog === 'shared-keys' && <SharedKeysDialog onClose={() => setDialog(null)} />}
      {dialog === 'unpublished' && <StatusDialog unpublished works={undecided} onClose={() => setDialog(null)} />}
      {dialog === 'share-ai' && isRemote(core) && <ShareWithAiDialog core={core} target="paper" ids={selIds} onClose={() => setDialog(null)} />}
      {dialog === 'status' && <StatusDialog works={snap.works.filter((w) => selected.has(w.work.id)).map((w) => w.work)} onClose={() => setDialog(null)} />}
      {dialog === 'merge' && selIds.length === 2 && <MergeDialog a={selIds[0]!} b={selIds[1]!} onClose={() => setDialog(null)} />}
      {dialog === 'save-search' && (
        <SaveSearchDialog filter={current} scopeNote={scope.kind === 'all' ? null : scopeTitle} onSaved={(id) => { setSavedId(id); setScope({ kind: 'all' }); setDialog(null); }} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

/** A search snippet with the matches the core marked (MATCH_START … MATCH_END), rendered as text (review M2-12). */
export function Snippet({ text }: { text: string }) {
  const parts = text.split(new RegExp(`(${MATCH_START}[^${MATCH_END}]*${MATCH_END})`, 'u'));
  return (
    <div className="muted small snippet">
      {parts.map((p, i) => (p.startsWith(MATCH_START) && p.endsWith(MATCH_END) ? <mark key={i}>{p.slice(1, -1)}</mark> : <span key={i}>{p.replaceAll(MATCH_START, '').replaceAll(MATCH_END, '')}</span>))}
    </div>
  );
}

function Cell({ c, w, snap, snippet, copy }: { c: Col; w: WorkView; snap: CoreSnapshot; snippet?: string; copy?: string }) {
  const x = w.work;
  switch (c) {
    case 'title':
      return (
        <td className="title-cell">
          {x.title ? <span style={{ fontWeight: 500 }}>{x.title}</span> : <span className="muted">Untitled</span>}
          {copy && <> <Pill tone="muted">{copy}</Pill></>}
          {x.metadataReview && <> <Pill tone="warn" title="The details of this paper have not been checked. Open Details to check them.">check details</Pill></>}
          {x.status !== 'published' && x.status !== 'unknown' && <> <Pill tone="warn">{x.status === 'under-review' ? 'under review' : x.status}</Pill></>}
          {snippet && <Snippet text={snippet} />}
        </td>
      );
    case 'authors':
      return <td title={authorsFull(namesOf(x))}>{authorsShort(namesOf(x))}</td>;
    case 'year':
      return <td>{yearLabel(x.year)}</td>;
    case 'venue':
      return <td title={placeOf(x)} style={{ maxWidth: 200 }}>{placeOf(x)}</td>;
    case 'key':
      return <td className="mono" style={{ maxWidth: 180 }}>{x.citationKey || <span className="muted">none</span>}</td>;
    case 'status': {
      const s = w.reader?.status ?? 'unread';
      const p2 = w.reader?.mode === 'pass2' ? Object.values(w.reader.pieces).filter((v) => v === 'clear').length : null;
      return (
        <td className="status-cell" title={STATUS_LABEL[s].label}>
          <span className="status-letter">
            <b>{STATUS_LABEL[s].short}</b>
            <span className="small muted">{p2 !== null ? `P2 · ${p2} clear` : STATUS_LABEL[s].label}</span>
          </span>
        </td>
      );
    }
    case 'where': {
      const personal = x.workspaceId === personalWsId(snap);
      const file = w.versions.some((v) => v.fileAvailable);
      return (
        <td title={personal ? 'Personal: only on this computer' : w.sync.because}>
          <span className="row" style={{ gap: 4 }}>
            {personal ? <Lock size={13} aria-hidden /> : <ResidencyIcon r={w.sync.residency} />}
            <span className="small">{personal ? 'Personal' : w.versions.length > 0 && w.versions.every((v) => v.localOnly || !v.fileAvailable) && w.versions.some((v) => v.localOnly) ? 'On this computer, not shared' : !file ? 'Link only' : w.versions.some((v) => v.downloaded) ? 'On this computer' : RESIDENCY_LABEL[w.sync.residency]}</span>
            {!personal && <Users size={11} aria-label="Shared" />}
          </span>
        </td>
      );
    }
    case 'added':
      return <td className="small">{shortDate(x.addedAt)}</td>;
    case 'citations':
      return <td style={{ textAlign: 'right' }}>{citationsLabel(x.citationCount)}</td>;
  }
}

/**
 * Papers per project and per folder, a folder counting the papers of its subfolders, in one pass over the papers
 * (review M2-04: the tree recounted every folder over all papers on each render).
 */
export function treeCounts(snap: Pick<CoreSnapshot, 'works' | 'collections'>): { projects: Map<Id, number>; folders: Map<Id, number> } {
  const byId = new Map(snap.collections.map((c) => [c.id, c]));
  const up = new Map<Id, Id[]>();
  const ancestors = (id: Id): Id[] => {
    let a = up.get(id);
    if (a) return a;
    a = [];
    const seen = new Set<Id>();
    for (let c = byId.get(id); c && !seen.has(c.id); c = c.parentId ? byId.get(c.parentId) : undefined) { seen.add(c.id); a.push(c.id); }
    up.set(id, a);
    return a;
  };
  const projects = new Map<Id, number>();
  const folders = new Map<Id, number>();
  for (const w of snap.works) {
    for (const p of new Set(w.projectIds)) projects.set(p, (projects.get(p) ?? 0) + 1);
    const hit = new Set<Id>();
    for (const c of w.collectionIds) for (const a of ancestors(c)) if (w.projectIds.includes(byId.get(a)!.projectId)) hit.add(a);
    for (const a of hit) folders.set(a, (folders.get(a) ?? 0) + 1);
  }
  return { projects, folders };
}

const LibraryTree = memo(function LibraryTree({ snap, scope, setScope, dupCount, trashCount, activeSaved, onSaved, groupViews, groupScope, onGroup }: { snap: CoreSnapshot; scope: Scope; setScope: (s: Scope) => void; dupCount: number; trashCount: number; activeSaved: Id | null; onSaved: (s: SavedSearch) => void; groupViews: GroupLibraries['views']; groupScope: GroupScope | null; onGroup: (s: GroupScope) => void }) {
  const core = useCore();
  const [closed, setClosed] = useState<Set<Id>>(new Set());
  const [deleting, setDeleting] = useState<SavedSearch | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const personal = personalWsId(snap);
  const is = (s: Scope) => !groupScope && JSON.stringify(s) === JSON.stringify(scope);
  const counts = useMemo(() => treeCounts(snap), [snap.works, snap.collections]);
  const countIn = (projectId: Id, collectionId: Id | null) => (collectionId ? counts.folders.get(collectionId) : counts.projects.get(projectId)) ?? 0;
  const item = (s: Scope, label: string, icon: ReactNode, count?: number, depth = 0) => (
    <button type="button" className={`tree-item ${is(s) ? 'is-active' : ''}`} style={{ paddingLeft: 6 + depth * 14 }} onClick={() => setScope(s)} aria-current={is(s) ? 'true' : undefined}>
      {icon}
      <span className="truncate">{label}</span>
      {count !== undefined && <span className="tree-count">{count}</span>}
    </button>
  );
  const projectsOf = (wsId: Id) => snap.projects.filter((p) => p.workspaceId === wsId);
  return (
    <nav aria-label="Collections" className="tree-group" style={{ overflowY: 'auto' }}>
      {item({ kind: 'all' }, 'All papers', <LibIcon size={14} aria-hidden />, snap.works.length)}
      {item({ kind: 'unfiled' }, 'Unfiled', <Inbox size={14} aria-hidden />, snap.works.filter((w) => w.projectIds.length === 0).length)}
      {item({ kind: 'duplicates' }, 'Duplicates', <Dup size={14} aria-hidden />, dupCount)}
      {snap.workspaces.map((ws) => (
        <div key={ws.id}>
          <div className="tree-group-label">{ws.id === personal ? 'Personal · this computer' : `${ws.name} · shared`}</div>
          {projectsOf(ws.id).length === 0 && <div className="muted small" style={{ padding: '2px 8px' }}>No projects</div>}
          {projectsOf(ws.id).map((p) => {
            const open = !closed.has(p.id);
            const tree = collectionTree(snap, p.id);
            return (
              <div key={p.id}>
                <div className="row" style={{ gap: 0 }}>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ width: 18, height: 22 }}
                    aria-label={open ? `Collapse ${p.name}` : `Expand ${p.name}`}
                    aria-expanded={open}
                    onClick={() => {
                      const n = new Set(closed);
                      if (open) n.add(p.id);
                      else n.delete(p.id);
                      setClosed(n);
                    }}
                  >
                    {tree.length ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}
                  </button>
                  <div className="grow">{item({ kind: 'project', projectId: p.id, collectionId: null }, p.name, <span className="avatar" style={{ width: 9, height: 9, background: p.color }} aria-hidden />, countIn(p.id, null))}</div>
                </div>
                {open &&
                  tree.map(({ c, depth }) => (
                    <div key={c.id}>
                      {item(
                        { kind: 'project', projectId: p.id, collectionId: c.id },
                        c.name,
                        c.restrictedTo ? <Lock size={12} aria-label="Restricted folder" /> : <span style={{ width: 12 }} />,
                        countIn(p.id, c.id),
                        depth + 1.4,
                      )}
                    </div>
                  ))}
              </div>
            );
          })}
        </div>
      ))}
      {snap.groups && <GroupTree groups={snap.groups.groups} views={groupViews} scope={groupScope} onScope={onGroup} />}
      {snap.savedSearches.length > 0 && <div className="tree-group-label">Saved searches</div>}
      {snap.savedSearches.map((s) => (
        <div key={s.id} className="row saved-search" style={{ gap: 0 }}>
          <button type="button" className={`tree-item grow ${activeSaved === s.id ? 'is-active' : ''}`} onClick={() => onSaved(s)} aria-current={activeSaved === s.id ? 'true' : undefined} title="A saved search: shows the papers that match it now">
            <Filter size={12} aria-hidden />
            <span className="truncate">{s.name}</span>
          </button>
          <button type="button" className="icon-btn" style={{ width: 24, height: 24 }} aria-label={`Delete saved search ${s.name}`} title="Delete this saved search (no paper is removed)" onClick={() => setDeleting(s)}>
            <X size={12} aria-hidden />
          </button>
        </div>
      ))}
      {deleting && (
        <Dialog
          title={`Delete ${deleting.name}?`}
          size="sm"
          onClose={() => { setDeleting(null); setDeleteError(null); }}
          footer={
            <>
              <button type="button" className="btn" onClick={() => { setDeleting(null); setDeleteError(null); }}>Cancel</button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => core.deleteSavedSearch(deleting.id).then(() => { setDeleting(null); setDeleteError(null); }, (e: Error) => setDeleteError(e.message))}
              >
                Delete saved search
              </button>
            </>
          }
        >
          <p>The saved search is deleted. No paper is removed: they all stay in your library.</p>
          {deleteError && <p className="small" role="alert">{deleteError}</p>}
        </Dialog>
      )}
      {snap.tags.length > 0 && <div className="tree-group-label">Tags</div>}
      {snap.tags.map((t) => (
        <div key={t.id}>{item({ kind: 'tag', tagId: t.id }, t.name, <TagIcon size={12} aria-hidden />, snap.works.filter((w) => w.work.tags.includes(t.id)).length)}</div>
      ))}
      <div className="hr" />
      {item({ kind: 'trash' }, 'Trash', <Trash2 size={14} aria-hidden />, trashCount)}
    </nav>
  );
});

function FilterBar({ snap, filters, setFilters }: { snap: CoreSnapshot; filters: Filters; setFilters: (f: Filters) => void }) {
  const venues = [...new Set(snap.works.map((w) => placeOf(w.work)).filter(Boolean))].sort();
  const sources = [...new Set(snap.works.map((w) => w.work.importedFrom))].sort();
  const set = (k: keyof Filters, v: string) => setFilters({ ...filters, [k]: v });
  return (
    <div className="lib-filters" role="group" aria-label="Filters">
      <label className="row" style={{ gap: 4 }}>
        Year
        <input className="input" style={{ width: 62 }} inputMode="numeric" aria-label="Year from" placeholder="from" value={filters.yearFrom} onChange={(e) => set('yearFrom', e.target.value.replace(/\D/g, '').slice(0, 4))} />
        –
        <input className="input" style={{ width: 62 }} inputMode="numeric" aria-label="Year to" placeholder="to" value={filters.yearTo} onChange={(e) => set('yearTo', e.target.value.replace(/\D/g, '').slice(0, 4))} />
      </label>
      <select className="select" aria-label="Venue" value={filters.venue} onChange={(e) => set('venue', e.target.value)} style={{ maxWidth: 200 }}>
        <option value="">Any venue</option>
        {venues.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
      <input className="input" aria-label="Author" placeholder="Author" value={filters.author} onChange={(e) => set('author', e.target.value)} style={{ width: 110 }} />
      <select className="select" aria-label="Tag" value={filters.tag} onChange={(e) => set('tag', e.target.value)}>
        <option value="">Any tag</option>
        {snap.tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
      <select className="select" aria-label="Reading status" value={filters.status} onChange={(e) => set('status', e.target.value)}>
        <option value="">Any status</option>
        {(Object.keys(STATUS_LABEL) as ReadingStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s].label}</option>)}
      </select>
      <select className="select" aria-label="File" value={filters.file} onChange={(e) => set('file', e.target.value)}>
        <option value="">File: any</option>
        <option value="available">File available</option>
        <option value="none">No file (link only)</option>
      </select>
      <select className="select" aria-label="Imported from" value={filters.importedFrom} onChange={(e) => set('importedFrom', e.target.value)}>
        <option value="">Any source</option>
        {sources.map((s) => <option key={s} value={s}>Imported from {s}</option>)}
      </select>
      <select className="select" aria-label="Project" value={filters.project} onChange={(e) => set('project', e.target.value)} style={{ maxWidth: 200 }}>
        <option value="">Any project</option>
        {snap.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFilters(NO_FILTERS)}>Clear</button>
    </div>
  );
}

/** Names the Library's current search words and filters and keeps them as a saved search (REQ-WS-05). */
function SaveSearchDialog({ filter, scopeNote, onSaved, onClose }: { filter: PaperFilter; scopeNote: string | null; onSaved: (id: Id) => void; onClose: () => void }) {
  const core = useCore();
  const [name, setName] = useState(filter.text.slice(0, 120));
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    // Checked here by the core's own rule, so the person reads its sentence and not a validator's (review M14-09).
    const checked = checkSavedSearch({ name, filter });
    if (!checked.ok) {
      setError(checked.reason);
      return;
    }
    core.saveSearch({ name, filter }).then(onSaved, (e: Error) => setError(e.message));
  };
  return (
    <Dialog
      title="Save search"
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <WhyNot when={!name.trim()} id="why-library-1141">{'Type a name first.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!name.trim()) ? 'why-library-1141' : undefined} disabled={!name.trim()} onClick={save}>Save</button>
        </>
      }
    >
      <Field label="Name" htmlFor="ss-name" hint="The saved search keeps these words and filters, not a list of papers: it shows the papers that match whenever you open it.">
        <input id="ss-name" className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && save()} data-autofocus />
      </Field>
      {scopeNote && <p className="muted small">It searches the whole library, not only {scopeNote}. Choose a project in the filters to keep to one project.</p>}
      {error && <p className="small" role="alert">{error}</p>}
    </Dialog>
  );
}

/** What a saved search names that no longer exists: a deleted tag or project matches no paper (review M14-09). */
function SavedSearchGone({ saved, snap }: { saved: SavedSearch; snap: CoreSnapshot }) {
  const gone: string[] = [];
  if (saved.filter.tagId && !snap.tags.some((x) => x.id === saved.filter.tagId)) gone.push('a tag that was deleted');
  if (saved.filter.projectId && !snap.projects.some((x) => x.id === saved.filter.projectId)) gone.push('a project that was deleted');
  if (!gone.length) return null;
  return <span className="small" role="status">It names {gone.join(' and ')}, so no paper matches it.</span>;
}
