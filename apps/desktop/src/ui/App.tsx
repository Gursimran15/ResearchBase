import { forgetHistories } from './reader/history';
import { KIND_COLOURS, KINDS } from '@researchbase/domain/library/marks';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  BookOpen, Compass, FolderKanban, HelpCircle, Home, Lightbulb, Library, Network, NotebookText, PanelLeftClose, PanelLeftOpen, RefreshCw, Settings, Share2, Trash2, Users, X,
} from 'lucide-react';
import { useCore, useIsDemo, useSnap } from './core';
import { NavProvider, useNav, type Area, type Tab } from './nav';
import { DemoBanner } from './shell/DemoBanner';
import { StatusBar } from './shell/StatusBar';
import { AssistantPanel } from './shell/AssistantPanel';
import { TourPanel } from '../tours/TourPanel';
import { TourOffer } from '../tours/TourOffer';
import { CommandPalette } from './shell/CommandPalette';
import { Toasts } from './shell/Toasts';
import { useMarkedStep } from './shell/FirstSteps';
import { Onboarding } from './shell/Onboarding';
import { ShortcutSheet } from './shell/ShortcutSheet';
import { GLOBAL_SHORTCUTS, isTyping, shortcutOf, type GlobalShortcut } from './shell/shortcuts';
import { RailTip, useRailTip } from './shell/RailTip';
import { askView, Hint, hint } from './shell/hint';
import { desktopBridge } from '../remote/bridge';
import { renderTab, tabLabel } from './screens/registry';
import { keys } from './platformKeys';

export const AREAS: { area: Area; label: string; icon: ReactNode; key?: string }[] = [
  { area: 'home', label: 'Home', icon: <Home size={16} />, key: '1' },
  { area: 'library', label: 'Library', icon: <Library size={16} />, key: '2' },
  { area: 'projects', label: 'Projects', icon: <FolderKanban size={16} />, key: '3' },
  { area: 'graph', label: 'Graph', icon: <Network size={16} />, key: '9' },
  { area: 'discover', label: 'Discover', icon: <Compass size={16} />, key: '4' },
  { area: 'wiki', label: 'Wiki', icon: <NotebookText size={16} />, key: '5' },
  { area: 'ideas', label: 'Ideas', icon: <Lightbulb size={16} />, key: '6' },
  { area: 'reading-group', label: 'Reading group', icon: <BookOpen size={16} />, key: '7' },
  { area: 'shared', label: 'Shared with me', icon: <Share2 size={16} />, key: '8' },
];

export function App() {
  return (
    <NavProvider>
      <Shell />
    </NavProvider>
  );
}

function Shell() {
  const snap = useSnap();
  const nav = useNav();
  const demo = useIsDemo();
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(() => localStorage.getItem('researchbase.rail') === 'collapsed');
  // While a paper is open the sidebar has its own state, collapsed until the person opens it, so the paper has the
  // width (walkthrough W-I01).
  const [railReading, setRailReading] = useState(() => localStorage.getItem('researchbase.rail.reading') !== 'open');
  const core = useCore();
  useMarkedStep();
  // The shell is shown with the first projection: the title says so, and the desktop application logs the moment
  // (start-up measured on the release build from outside, review M2-01).
  useEffect(() => { document.title = 'ResearchBase'; }, []);

  // The papers open in the reader (tabs and split views): the core sends their annotations (TC-PERF-02).
  const focus = [...new Set(nav.tabs.flatMap((t) => (t.target.kind === 'paper' ? [t.target.workId, ...(t.target.split ? [t.target.split] : [])] : [])))].sort().slice(0, 50).join(' ');
  useEffect(() => { core.focusWorks(focus ? focus.split(' ') : []); }, [core, focus]);

  useEffect(() => {
    const theme = snap.settings.theme === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : snap.settings.theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.density = snap.settings.density;
  }, [snap.settings.theme, snap.settings.density]);

  // The colours chosen for the five kinds of mark; the ones that come with ResearchBase suit both themes as they are.
  const colours = snap.settings.highlightColors;
  useEffect(() => {
    const css = document.documentElement.style;
    for (const k of KINDS) {
      const c = colours?.[k];
      const own = !!c && c.toLowerCase() !== KIND_COLOURS[k];
      for (const [name, value] of [[`--c-${k}`, c], [`--hl-${k}`, `${c}40`]] as const) if (own) css.setProperty(name, value!); else css.removeProperty(name);
    }
  }, [colours]);

  useEffect(() => localStorage.setItem('researchbase.rail', railCollapsed ? 'collapsed' : 'open'), [railCollapsed]);
  useEffect(() => localStorage.setItem('researchbase.rail.reading', railReading ? 'collapsed' : 'open'), [railReading]);

  useEffect(() => {
    const run: Record<GlobalShortcut, (e: KeyboardEvent) => void> = {
      palette: () => setPalette((p) => !p),
      import: () => nav.goArea('library', { dialog: 'import' }),
      area: (e) => { const a = AREAS.find((x) => x.key === e.key); if (a) nav.goArea(a.area); },
      settings: () => nav.goArea('settings'),
      help: () => nav.goArea('help'),
      close: () => nav.close(nav.active.key),
      reopen: () => { if (!nav.reopen()) hint('No closed tab to open again.'); },
      cycle: (e) => nav.cycle(e.shiftKey ? -1 : 1),
      // The view saves what is being written; elsewhere there is nothing to save (Run 4 W7).
      save: () => { if (!askView('save')) hint('Everything is saved as you go: there is nothing to save here.'); },
      print: () => { if (!askView('print')) hint('Open a paper or a wiki page to print it. A list of references prints from Export (PDF).'); },
      zoomIn: () => zoom(1),
      zoomOut: () => zoom(-1),
      zoomReset: () => zoom(0),
      sheet: () => setShortcuts(true),
      assistant: () => setAssistant((a) => !a),
    };
    /** The reader zooms its pages; elsewhere the window is zoomed. */
    const zoom = (dir: 1 | -1 | 0) => { if (!askView('zoom', { dir })) void desktopBridge()?.zoomWindow?.(dir); };
    const onKey = (e: KeyboardEvent) => {
      const id = shortcutOf(GLOBAL_SHORTCUTS, e);
      if (!id) return;
      // A view that already did what the key means (the wiki's own Ctrl+S) is left alone.
      if (e.defaultPrevented && ['save', 'print', 'zoomIn', 'zoomOut', 'zoomReset'].includes(id)) return;
      // These two would take the person away from what they are writing or deciding.
      if (id === 'sheet' && isTyping(e.target)) return;
      if (id === 'import') {
        e.preventDefault();
        if (isTyping(e.target) || document.querySelector('.dialog')) return;
      }
      // A dialog keeps Ctrl+S, Ctrl+P and the zoom keys from the view behind it.
      if (['save', 'print'].includes(id) && document.querySelector('.dialog')) { e.preventDefault(); return; }
      if (id !== 'sheet') e.preventDefault();
      run[id](e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav]);

  const activeArea = nav.active.target.kind === 'area' ? nav.active.target.area : null;
  const reading = nav.active.target.kind === 'paper';
  const collapsed = reading ? railReading : railCollapsed;
  const toggleRail = () => (reading ? setRailReading((c) => !c) : setRailCollapsed((c) => !c));
  const railTip = useRailTip(collapsed);
  // Collapsed, the rail's buttons show only icons: each is named by aria-label (review M12-13); expanded, by its text.
  const syncTitle = snap.sync.conflicts.length ? `Sync and storage: ${snap.sync.conflicts.length} conflict(s)` : snap.sync.outbox.length ? `Sync and storage: ${snap.sync.outbox.length} queued` : 'Sync and storage';
  const sharedCount = snap.works.filter((w) => w.work.workspaceId !== snap.workspaces.find((x) => x.kind === 'personal')?.id).length;
  // Trash is one click away from everywhere (Run 4 W10).
  const trashCount = useMemo(() => core.trashedWorks().length, [core, snap]);
  const inTrash = activeArea === 'library' && nav.active.target.kind === 'area' && nav.active.target.params?.scope === 'trash';

  return (
    <div className="app">
      {__RB_DEMO__ && demo ? <DemoBanner /> : <div />}
      <div className={`body ${collapsed ? 'rail-collapsed' : ''} ${assistant ? 'assistant-open' : ''}`}>
        <aside className="rail" aria-label="Main areas" onFocus={railTip.onFocus} onBlur={railTip.onBlur}>
          <div className="rail-brand">
            <span className="logo" aria-hidden>
              Rb
            </span>
            <span className="rail-brand-name">ResearchBase</span>
            <button type="button" className="icon-btn" style={{ marginLeft: 'auto' }} onClick={toggleRail} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
              {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </button>
          </div>
          <nav>
            {AREAS.map((a) => (
              <button
                key={a.area}
                type="button"
                className={`rail-item ${activeArea === a.area && !(a.area === 'library' && inTrash) ? 'is-active' : ''}`}
                onClick={() => nav.goArea(a.area, a.area === 'library' && inTrash ? { scope: 'all' } : undefined)}
                aria-current={activeArea === a.area && !(a.area === 'library' && inTrash) ? 'page' : undefined}
                title={`${a.label} (${keys(`Ctrl+${a.key}`)})`}
                aria-label={collapsed ? (a.area === 'shared' && sharedCount > 0 ? `${a.label}, ${sharedCount}` : a.label) : undefined}
              >
                {a.icon}
                <span className="rail-label">{a.label}</span>
                {a.area === 'shared' && sharedCount > 0 && <span className="rail-count">{sharedCount}</span>}
              </button>
            ))}
            <button type="button" className={`rail-item ${inTrash ? 'is-active' : ''}`} onClick={() => nav.goArea('library', { scope: 'trash' })} aria-current={inTrash ? 'page' : undefined} title={`Trash: ${trashCount === 1 ? '1 paper' : `${trashCount} papers`}. Restore them, or delete for good.`} aria-label={collapsed ? `Trash, ${trashCount}` : undefined}>
              <Trash2 size={16} />
              <span className="rail-label">Trash</span>
              {trashCount > 0 && <span className="rail-count">{trashCount}</span>}
            </button>
            <div className="rail-sep" />
            <button type="button" className={`rail-item ${activeArea === 'sync' ? 'is-active' : ''}`} onClick={() => nav.goArea('sync')} aria-current={activeArea === 'sync' ? 'page' : undefined} title={syncTitle} aria-label={collapsed ? syncTitle : undefined}>
              <RefreshCw size={16} />
              <span className="rail-label">Sync and storage</span>
              {snap.sync.conflicts.length + snap.sync.outbox.length > 0 && <span className="rail-count">{snap.sync.conflicts.length ? `${snap.sync.conflicts.length} conflict` : `${snap.sync.outbox.length} queued`}</span>}
            </button>
            <button type="button" className={`rail-item ${activeArea === 'settings' ? 'is-active' : ''}`} onClick={() => nav.goArea('settings')} aria-current={activeArea === 'settings' ? 'page' : undefined} title="Settings" aria-label={collapsed ? 'Settings' : undefined}>
              <Settings size={16} />
              <span className="rail-label">Settings</span>
            </button>
            <button type="button" className={`rail-item ${activeArea === 'help' ? 'is-active' : ''}`} onClick={() => nav.goArea('help')} aria-current={activeArea === 'help' ? 'page' : undefined} title="Help (F1)" aria-label={collapsed ? 'Help' : undefined}>
              <HelpCircle size={16} />
              <span className="rail-label">Help</span>
            </button>
            {snap.members.length > 0 && (snap.me.role === 'owner' || snap.me.role === 'admin') && (
              <button type="button" className="rail-item" onClick={() => nav.goArea('settings', { section: 'members' })} title="Members and access" aria-label={collapsed ? 'Members and access' : undefined}>
                <Users size={16} />
                <span className="rail-label">Members and access</span>
              </button>
            )}
          </nav>
          <div className="rail-foot">
            <span className="rail-foot-text">
              Inspired by{' '}
              <a href="https://github.com/HongyuHe/Paperbraid" target="_blank" rel="noreferrer noopener">
                Paperbraid
              </a>{' '}
              and{' '}
              <a href="https://scholaris.study/" target="_blank" rel="noreferrer noopener">
                Scholaris
              </a>
            </span>
          </div>
        </aside>
        <RailTip tip={railTip.tip} />
        <div className="main">
          <TabBar />
          <main className="view" id="main" aria-label={tabLabel(snap, nav.active)}>
            <TourOffer />
            {renderTab(nav.active)}
          </main>
        </div>
        {assistant && <AssistantPanel onClose={() => setAssistant(false)} />}
        <TourPanel />
      </div>
      <StatusBar onOpenPalette={() => setPalette(true)} />
      <Toasts />
      <Hint />
      {palette && <CommandPalette reading={reading} onShortcuts={() => setShortcuts(true)} onClose={() => setPalette(false)} />}
      {shortcuts && <ShortcutSheet onClose={() => setShortcuts(false)} />}
      {!snap.settings.onboarded && <Onboarding />}
    </div>
  );
}

function TabBar() {
  const nav = useNav();
  const snap = useSnap();
  // The undo history of a paper lasts while its tab is open, through changes of tab (REQ-RDR-13, Run 5 M2).
  const papers = nav.tabs.flatMap((t) => (t.target.kind === 'paper' ? [t.target.workId] : [])).join(' ');
  useEffect(() => { const open = new Set(papers.split(' ')); forgetHistories((id) => open.has(id)); }, [papers]);
  return (
    <div className="tabbar" role="tablist" aria-label="Open tabs">
      {nav.tabs.map((t: Tab) => {
        const active = t.key === nav.active.key;
        return (
          <div
            key={t.key}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={`tab ${active ? 'is-active' : ''}`}
            onClick={() => nav.activate(t.key)}
            onAuxClick={(e) => e.button === 1 && nav.close(t.key)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') nav.cycle(1);
              if (e.key === 'ArrowLeft') nav.cycle(-1);
              if (e.key === 'Delete') nav.close(t.key);
            }}
            title={tabLabel(snap, t)}
            aria-description={keys('Delete or Ctrl+W closes this tab')}
          >
            <span className="tab-title">{tabLabel(snap, t)}</span>
            {/* Mouse affordance only; keyboard users close with Delete or Ctrl+W, announced on the tab. */}
            <span
              aria-hidden
              className="tab-close"
              title={`Close ${tabLabel(snap, t)} (${keys('Ctrl+W')})`}
              onClick={(e) => {
                e.stopPropagation();
                nav.close(t.key);
              }}
            >
              <X size={12} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function useAreaShortcuts() {
  return useCore();
}
