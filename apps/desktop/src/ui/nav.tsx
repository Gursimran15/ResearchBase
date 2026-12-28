import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import type { Id } from '@researchbase/domain/types';
import type { PaperPart } from '@researchbase/domain/wiki/portable';

/**
 * Tabs and navigation. Areas (Home, Library...) are singleton tabs; papers,
 * projects, wiki pages and ideas open as their own tabs. Tabs and the active
 * tab are restored after a restart (REQ-RDR-05).
 */

export type Area = 'home' | 'library' | 'projects' | 'graph' | 'discover' | 'wiki' | 'ideas' | 'reading-group' | 'shared' | 'sync' | 'settings' | 'help';

export type TabTarget =
  | { kind: 'area'; area: Area; params?: Record<string, string> }
  /** `at`: a page or a part of one to show; taken away once it was shown. */
  | { kind: 'paper'; workId: Id; pieceId?: Id; split?: Id; at?: PaperPart }
  | { kind: 'project'; projectId: Id; section?: string }
  | { kind: 'wiki'; pageId: Id }
  | { kind: 'idea'; ideaId: Id };

export interface Tab {
  key: string;
  target: TabTarget;
}

interface NavState {
  tabs: Tab[];
  active: string;
  /** Tabs closed, the last at the end, for Ctrl+Shift+T (Run 4 W7). */
  closed?: Tab[];
}

/** How many closed tabs can be opened again. */
export const CLOSED_KEPT = 20;

type NavAction =
  | { type: 'open'; target: TabTarget; background?: boolean }
  | { type: 'activate'; key: string }
  | { type: 'close'; key: string }
  | { type: 'update'; key: string; target: TabTarget }
  | { type: 'cycle'; dir: 1 | -1 }
  | { type: 'reopen' };

export function tabKey(t: TabTarget): string {
  switch (t.kind) {
    case 'area':
      return `area:${t.area}`;
    case 'paper':
      return `paper:${t.workId}`;
    case 'project':
      return `project:${t.projectId}`;
    case 'wiki':
      return `wiki:${t.pageId}`;
    case 'idea':
      return `idea:${t.ideaId}`;
  }
}

const NAV_KEY = 'researchbase.prototype.tabs';
const HOME: Tab = { key: 'area:home', target: { kind: 'area', area: 'home' } };

function reducer(s: NavState, a: NavAction): NavState {
  switch (a.type) {
    case 'open': {
      const key = tabKey(a.target);
      const exists = s.tabs.some((t) => t.key === key);
      const tabs = exists ? s.tabs.map((t) => (t.key === key ? { key, target: a.target } : t)) : insertTab(s, { key, target: a.target });
      return { tabs, active: a.background ? s.active : key };
    }
    case 'activate':
      return s.tabs.some((t) => t.key === a.key) ? { ...s, active: a.key } : s;
    case 'close': {
      const i = s.tabs.findIndex((t) => t.key === a.key);
      if (i < 0) return s;
      const gone = s.tabs[i]!;
      const closed = [...(s.closed ?? []).filter((t) => t.key !== gone.key), gone].slice(-CLOSED_KEPT);
      if (s.tabs.length === 1) return { tabs: [HOME], active: HOME.key, closed: gone.key === HOME.key ? s.closed : closed };
      const tabs = s.tabs.filter((t) => t.key !== a.key);
      const active = s.active === a.key ? tabs[Math.min(i, tabs.length - 1)]!.key : s.active;
      return { tabs, active, closed };
    }
    case 'reopen': {
      const closed = [...(s.closed ?? [])];
      // The last closed that is not open now.
      let back: Tab | undefined;
      while ((back = closed.pop()) && s.tabs.some((t) => t.key === back!.key));
      if (!back) return { ...s, closed };
      return { tabs: insertTab(s, back), active: back.key, closed };
    }
    case 'update':
      return { ...s, tabs: s.tabs.map((t) => (t.key === a.key ? { key: tabKey(a.target), target: a.target } : t)) };
    case 'cycle': {
      const i = s.tabs.findIndex((t) => t.key === s.active);
      const n = s.tabs.length;
      return { ...s, active: s.tabs[(i + a.dir + n) % n]!.key };
    }
  }
}

/** Area tabs stay to the left of document tabs, in a single slot each. */
function insertTab(s: NavState, tab: Tab): Tab[] {
  if (tab.target.kind === 'area') {
    // Reuse a single area slot: replace the current area tab, keep document tabs.
    const areaIdx = s.tabs.findIndex((t) => t.target.kind === 'area');
    if (areaIdx >= 0) return s.tabs.map((t, i) => (i === areaIdx ? tab : t));
    return [tab, ...s.tabs];
  }
  const i = s.tabs.findIndex((t) => t.key === s.active);
  const copy = [...s.tabs];
  copy.splice(i + 1, 0, tab);
  return copy;
}

function load(): NavState {
  try {
    const raw = localStorage.getItem(NAV_KEY);
    if (raw) {
      const s = JSON.parse(raw) as NavState;
      if (Array.isArray(s.tabs) && s.tabs.length && s.tabs.some((t) => t.key === s.active)) return s;
    }
  } catch {
    /* ignore */
  }
  return { tabs: [HOME], active: HOME.key };
}

interface NavApi {
  tabs: Tab[];
  active: Tab;
  open: (t: TabTarget, opts?: { background?: boolean }) => void;
  activate: (key: string) => void;
  close: (key: string) => void;
  update: (key: string, t: TabTarget) => void;
  cycle: (dir: 1 | -1) => void;
  /** Opens the tab closed last again; false when there is none. */
  reopen: () => boolean;
  canReopen: boolean;
  goArea: (area: Area, params?: Record<string, string>) => void;
  openPaper: (workId: Id, pieceId?: Id, at?: PaperPart) => void;
}

const NavCtx = createContext<NavApi | null>(null);

export function NavProvider({ children, persist = true }: { children: ReactNode; persist?: boolean }) {
  const [s, dispatch] = useReducer(reducer, undefined, () => (persist ? load() : { tabs: [HOME], active: HOME.key }));
  useEffect(() => {
    if (persist) localStorage.setItem(NAV_KEY, JSON.stringify(s));
  }, [s, persist]);
  const open = useCallback((target: TabTarget, opts?: { background?: boolean }) => dispatch({ type: 'open', target, background: opts?.background }), []);
  const api = useMemo<NavApi>(
    () => ({
      tabs: s.tabs,
      active: s.tabs.find((t) => t.key === s.active) ?? s.tabs[0]!,
      open,
      activate: (key) => dispatch({ type: 'activate', key }),
      close: (key) => dispatch({ type: 'close', key }),
      update: (key, target) => dispatch({ type: 'update', key, target }),
      cycle: (dir) => dispatch({ type: 'cycle', dir }),
      reopen: () => { const can = (s.closed ?? []).some((c) => !s.tabs.some((t) => t.key === c.key)); if (can) dispatch({ type: 'reopen' }); return can; },
      canReopen: (s.closed ?? []).some((c) => !s.tabs.some((t) => t.key === c.key)),
      goArea: (area, params) => open({ kind: 'area', area, params }),
      openPaper: (workId, pieceId, at) => open({ kind: 'paper', workId, pieceId, ...(at ? { at } : {}) }),
    }),
    [s, open],
  );
  return <NavCtx.Provider value={api}>{children}</NavCtx.Provider>;
}

export function useNav(): NavApi {
  const n = useContext(NavCtx);
  if (!n) throw new Error('useNav outside NavProvider');
  return n;
}

export { reducer as navReducer };
