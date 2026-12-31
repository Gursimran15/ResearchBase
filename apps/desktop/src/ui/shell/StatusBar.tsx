import { AlertTriangle, ArrowDownUp, Bot, Plug, Cloud, CloudOff, HardDrive, Lock, Search, Share2, Upload } from 'lucide-react';
import { useCore, useIsDemo, useSnap } from '../core';
import { isRemote } from '../../remote/remoteCore';
import { useNav } from '../nav';
import { openablePaper, relTime } from '../format';
import { groupsBrief } from '../groups/GroupsPanel';
import { paperMode, strictest } from '@researchbase/domain/ai/privacy';
import type { AiPrivacyMode } from '@researchbase/domain/types';
import { keys } from '../platformKeys';

/**
 * Always shows where the current item lives, save and sync state, the AI
 * privacy mode in force and background tasks (UX blueprint, REQ-AI-02).
 */
export function StatusBar({ onOpenPalette }: { onOpenPalette: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const demo = useIsDemo();
  const nav = useNav();
  const t = nav.active.target;
  const work = t.kind === 'paper' ? openablePaper(snap, t.workId) : undefined;
  const personalId = snap.workspaces.find((w) => w.kind === 'personal')?.id;
  const project =
    t.kind === 'project'
      ? snap.projects.find((p) => p.id === t.projectId)
      : work
        ? snap.projects.find((p) => work.projectIds.includes(p.id))
        : undefined;

  let where = 'Personal · this computer';
  let whereIcon = <HardDrive size={13} aria-hidden />;
  if (work && work.work.workspaceId !== personalId) {
    where = `Shared: ${work.group?.name ?? snap.workspaces.find((w) => w.id === work.work.workspaceId)?.name ?? 'group'}`;
    whereIcon = <Share2 size={13} aria-hidden />;
  } else if (project && project.workspaceId !== personalId) {
    where = `Shared: ${project.name}`;
    whereIcon = <Share2 size={13} aria-hidden />;
  }

  // The strictest of one's own setting, the paper's rule and those of all its projects, as in the reader (REQ-AI-03).
  const mine = snap.settings.aiEnabled ? snap.settings.aiMode : 'disabled';
  const rule = strictest([mine, ...(work ? [work.group ? ('disabled' as const) : paperMode(work.work), ...snap.projects.filter((p) => work.projectIds.includes(p.id)).map((p) => p.aiPolicy)] : project ? [project.aiPolicy] : [])]);
  const aiLabel = mine === 'disabled' ? 'AI off' : rule === 'disabled' ? `AI off for this ${work ? 'paper' : 'project'}` : `AI: ${modeLabel(rule)}${demo ? ' · simulated' : ''}`;
  const running = snap.sync.transfers.filter((x) => x.state === 'running' || x.state === 'paused' || x.state === 'failed');
  const locked = snap.sync.locked.workspaceIds.length > 0;
  const queued = snap.sync.outbox.length;
  const syncText = locked
    ? 'Group access ended · locked'
    : !snap.sync.online
      ? `Offline · ${queued} queued`
      : snap.sync.conflicts.length
        ? `${snap.sync.conflicts.length} conflict to review`
        : `Synced ${relTime(snap.sync.lastSuccess)}`;
  const groups = snap.groups ? groupsBrief(snap.groups) : null;

  return (
    <footer className="statusbar" aria-label="Status">
      <button type="button" className="status-item gives" title={`Where the current item is stored and who can see it: ${where}`} onClick={() => nav.goArea('sync')}>
        {whereIcon}
        <span className="status-text">{where}</span>
      </button>
      <span className="status-item" aria-live="polite" style={{ cursor: 'default' }}>
        {queued ? `Saved locally · ${queued} to send` : 'Saved'}
      </span>
      {snap.members.length > 0 || locked ? (
        <button
          type="button"
          className={`status-item gives ${locked ? 'is-danger' : !snap.sync.online ? 'is-warn' : snap.sync.conflicts.length ? 'is-warn' : ''}`}
          onClick={() => nav.goArea('sync')}
          title={`Synchronization details: ${syncText}`}
        >
          {locked ? <Lock size={13} aria-hidden /> : snap.sync.online ? <Cloud size={13} aria-hidden /> : <CloudOff size={13} aria-hidden />}
          <span className="status-text">{syncText}</span>
        </button>
      ) : groups ? (
        <button type="button" className={`status-item gives ${groups.warn ? 'is-warn' : ''}`} onClick={() => nav.goArea('sync')} title={`Synchronization details: ${groups.text}`}>
          {groups.warn ? <AlertTriangle size={13} aria-hidden /> : <Cloud size={13} aria-hidden />}
          <span className="status-text">{groups.text}</span>
        </button>
      ) : (
        <span className="status-item">Sync: not set up</span>
      )}
      <button type="button" className="status-item" onClick={() => nav.goArea('settings', { section: 'ai' })} title="AI and privacy mode in force for the current item">
        <Bot size={13} aria-hidden />
        {aiLabel}
      </button>
      {snap.serving && (
        <span className="status-item is-warn" role="group" aria-label="Serving the library">
          <button type="button" className="status-item" onClick={() => nav.goArea('settings', { section: 'ai' })} title="An AI application on this computer may read the papers its rules allow (Settings › AI and privacy)">
            <Plug size={13} aria-hidden />
            Serving the library
          </button>
          {isRemote(core) && <button type="button" className="status-item" onClick={() => void core.setServing(false)}>Stop</button>}
        </span>
      )}
      {running.length > 0 && (
        <button type="button" className={`status-item ${running.some((r) => r.state === 'failed') ? 'is-danger' : ''}`} onClick={() => nav.goArea('sync')}>
          {running.some((r) => r.direction === 'upload') ? <Upload size={13} aria-hidden /> : <ArrowDownUp size={13} aria-hidden />}
          {running.length} transfer{running.length > 1 ? 's' : ''}
          {running.some((r) => r.state === 'failed') && <AlertTriangle size={12} aria-hidden />}
        </button>
      )}
      <span className="spacer" />
      <button type="button" className="status-item" onClick={onOpenPalette} title="Command palette">
        <Search size={13} aria-hidden /> {keys('Ctrl+K')}
      </button>
      <span className="status-item gives" style={{ cursor: 'default' }} title={`${snap.me.name} · ${snap.device.label}`}>
        <span className="status-text">{snap.me.name} · {snap.device.label}</span>
      </span>
    </footer>
  );
}

/**
 * The project page's AI chip (Run 5 audit UX-03): what holds for the project now, the stricter of the person's own
 * setting and the project's rule, as the status bar says it; the project's rule itself in the title. Before, the chip
 * said the rule alone, "AI: cloud, ask each time", beside a status bar saying "AI off".
 */
export function projectAiChip(settings: { aiEnabled: boolean; aiMode: AiPrivacyMode }, policy: AiPrivacyMode): { label: string; title: string; off: boolean } {
  const mine = settings.aiEnabled ? settings.aiMode : 'disabled';
  const rule = strictest([mine, policy]);
  const own = `This project's AI rule: ${modeLabel(policy)}.`;
  if (mine === 'disabled') return { label: 'AI off', off: true, title: `${own} AI is turned off in Settings › AI and privacy; the rule applies once it is on.` };
  if (policy === 'disabled') return { label: 'AI off for this project', off: true, title: `${own} Its papers are not sent to any AI model.` };
  return { label: `AI: ${modeLabel(rule)}`, off: false, title: rule === policy ? own : `${own} Your own setting, ${modeLabel(mine)}, is stricter and holds.` };
}

export function modeLabel(m: string): string {
  // The names Settings › AI and privacy gives the modes, so that one mode has one name (Run 5 audit UX-06).
  return ({ disabled: 'off', 'local-only': 'local only', 'lab-only': 'group server only', 'cloud-confirm': 'cloud, ask each time', 'cloud-allowed': 'cloud allowed' } as Record<string, string>)[m] ?? m;
}
