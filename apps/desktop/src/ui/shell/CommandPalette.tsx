import { useMemo, useState } from 'react';
import { useCore, useSnap } from '../core';
import { useNav, type TabTarget } from '../nav';
import { AREAS } from '../App';
import { ACTIONS, matching, type Needs } from './actions';
import { pressEvent, READER_SHORTCUTS } from './shortcuts';
import { SYSTEM } from '../system';
import { useCapability } from '../capabilities';
import { isRemote } from '../../remote/remoteCore';

interface Entry {
  label: string;
  kind: string;
  /** Other words people look for it by. */
  words?: string;
  run: () => void;
}

/** Ctrl+K: every command, setting and object, by its name or by everyday words for it (U-18). */
export function CommandPalette({ onClose, onShortcuts, reading = false }: { onClose: () => void; onShortcuts?: () => void; /** A paper is open: what can be done with it comes first. */ reading?: boolean }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  // Commands of features this core does not provide are not offered (review M1-02).
  const can: Record<Needs, boolean> = {
    zotero: useCapability('zotero'), referenceImport: useCapability('referenceImport'), identifierLookup: useCapability('identifierLookup'),
    discovery: useCapability('discovery'), groupWorkspaces: useCapability('groupWorkspaces'), microsoft: useCapability('microsoft'),
  };
  const canNow = Object.entries(can).filter(([, v]) => v).map(([k]) => k).join(' ');
  const sync = useCapability('sync') && (!isRemote(core) || !!snap.groups?.groups.length);

  const commands = useMemo<Entry[]>(() => {
    const have = new Set(canNow.split(' '));
    return [
      ...(reading ? READER_SHORTCUTS.flatMap((s) => (s.found ?? []).map((f) => ({ label: f.label, kind: `In this paper · ${s.keys}`, words: f.words, run: () => { setTimeout(() => window.dispatchEvent(new KeyboardEvent('keydown', { ...pressEvent(SYSTEM, f.press), bubbles: true }))); } }))) : []),
      ...AREAS.map((a) => ({ label: `Go to ${a.label}`, kind: 'Area', run: () => nav.goArea(a.area) })),
      { label: 'Go to Sync and storage', kind: 'Area', words: 'synchronize groups space disk files kept', run: () => nav.goArea('sync') },
      { label: 'Go to Settings', kind: 'Area', words: 'options preferences configuration', run: () => nav.goArea('settings') },
      { label: 'Go to Help', kind: 'Area', words: 'guide manual documentation how support f1', run: () => nav.goArea('help') },
      ...ACTIONS.filter((a) => !a.needs || have.has(a.needs)).map((a) => ({ label: a.label, kind: a.kind, words: a.words, run: () => ('help' in a.to ? nav.goArea('help', { topic: a.to.help }) : nav.goArea(a.to.area, a.to.params)) })),
      ...(onShortcuts ? [{ label: 'Keyboard shortcuts', kind: 'Command', words: 'keys hotkeys help', run: onShortcuts }] : []),
      { label: `Switch to ${snap.settings.theme === 'dark' ? 'light' : 'dark'} theme`, kind: 'Command', words: 'mode appearance night', run: () => void core.updateSettings({ theme: snap.settings.theme === 'dark' ? 'light' : 'dark' }) },
      // The online switch exists only in the demonstration, where the network is simulated.
      ...(__RB_DEMO__ && snap.capabilities === undefined ? [{ label: snap.sync.online ? 'Go offline (simulated)' : 'Go online (simulated)', kind: 'Command', run: () => void core.setOnline(!snap.sync.online) }] : []),
      ...(sync ? [{ label: 'Synchronize now', kind: 'Command', words: 'sync exchange send receive group', run: () => void (isRemote(core) ? core.groupExchange() : core.syncNow()).catch(() => undefined) }] : []),
    ];
  }, [snap.settings.theme, snap.capabilities, snap.sync.online, nav, core, canNow, sync, reading, onShortcuts]);
  const objects = useMemo<Entry[]>(() => {
    const go = (t: TabTarget) => () => nav.open(t);
    return [
      ...snap.works.map((w) => ({ label: w.work.title, kind: `Paper · ${w.work.citationKey || 'no key'}`, run: go({ kind: 'paper', workId: w.work.id }) })),
      ...(snap.groupPapers ?? []).map((w) => ({ label: w.work.title, kind: `Paper of ${w.group?.name ?? 'a group'}, read here`, run: go({ kind: 'paper', workId: w.work.id }) })),
      ...snap.projects.map((p) => ({ label: p.name, kind: 'Project', run: go({ kind: 'project', projectId: p.id }) })),
      ...snap.wikiPages.map((p) => ({ label: p.title, kind: 'Wiki page', run: go({ kind: 'wiki', pageId: p.id }) })),
      ...snap.ideas.map((x) => ({ label: x.title, kind: 'Idea', run: go({ kind: 'idea', ideaId: x.id }) })),
    ];
  }, [snap, nav]);

  // What is called by all that was typed comes first, a project as much as a command; then what can be done, then the
  // papers, pages and projects with these words.
  const filtered = useMemo(() => {
    const all = [...matching(commands, q), ...matching(objects, q)];
    const whole = q.trim().toLowerCase();
    if (whole.length < 3) return all.slice(0, 80);
    const called = (e: Entry) => e.label.toLowerCase().startsWith(whole);
    return [...all.filter(called), ...all.filter((e) => !called(e))].slice(0, 80);
  }, [commands, objects, q]);

  const run = (e: Entry | undefined) => {
    if (!e) return;
    e.run();
    onClose();
  };

  return (
    <>
      <div className="dialog-backdrop" style={{ background: 'rgba(15,17,20,0.25)' }} onMouseDown={onClose} />
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={filtered[i] ? `pal-${i}` : undefined}
          placeholder="What do you want to do or find?"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setI(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') setI((x) => Math.min(filtered.length - 1, x + 1));
            else if (e.key === 'ArrowUp') setI((x) => Math.max(0, x - 1));
            else if (e.key === 'Enter') run(filtered[i]);
            else if (e.key === 'Escape') onClose();
            else return;
            e.preventDefault();
          }}
        />
        <div className="palette-list" id="palette-list" role="listbox" aria-label="Results">
          {filtered.length === 0 && <div className="empty">Nothing is called that. <button type="button" className="link-btn" onClick={() => { nav.goArea('help'); onClose(); }}>Search the guides in Help</button></div>}
          {filtered.map((e, k) => (
            <button key={`${e.kind}-${e.label}-${k}`} id={`pal-${k}`} type="button" role="option" aria-selected={k === i} className={`palette-item ${k === i ? 'is-active' : ''}`} onMouseEnter={() => setI(k)} onClick={() => run(e)}>
              <span className="truncate">{e.label}</span>
              <span className="kind">{e.kind}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
