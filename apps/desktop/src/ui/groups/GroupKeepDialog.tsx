import { useState } from 'react';
import { KEEP_DEFAULTS, type KeepDefaults, type KeepScope, type KeepSetting } from '@researchbase/domain/groupKeeping';
import type { KeepSpace, PaperKeep } from '@researchbase/domain/groupLibrary';
import type { Id, Residency } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { Dialog } from '../components/Dialog';
import { RESIDENCY_LABEL } from '../format';

export type GroupKeepCore = Pick<RemoteCore, 'groupKeep'>;

/** What each setting means for a group's content on this computer (D-47, ADR 0024). */
const MEANS: Record<Residency | 'excluded', string> = {
  offline: 'Files are fetched by themselves and open without the server, with the notes and discussions.',
  'on-demand': 'Notes and discussions are here; a file is kept once you opened it.',
  'online-only': 'Details only. Files and discussions are shown while the server answers, and nothing of them is kept.',
  metadata: 'Details only. Files and discussions are fetched only when you ask for them, and not kept.',
  excluded: 'Nothing is kept here: the papers are not listed on this computer until you include them again.',
};
/** What a place holds and takes here: details always, files as kept (Run 4 W5.4). */
export function spaceText(s: KeepSpace): string {
  const papers = `${s.papers.toLocaleString('en')} ${s.papers === 1 ? 'paper' : 'papers'}`;
  if (!s.files) return `In it: ${papers}, with no file listed. Details, notes and marks take little space.`;
  return `In it: ${papers} with ${s.files.toLocaleString('en')} ${s.files === 1 ? 'file' : 'files'} of ${bytesText(s.bytes)}, as last listed; ${bytesText(s.here)} of them are on this computer. Details, notes and marks take little space.`;
}
const bytesText = (n: number) => (n < 1e6 ? `${Math.round(n / 1e3).toLocaleString('en')} kB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`);
export const KEEP_LABEL: Record<Residency | 'excluded', string> = { ...RESIDENCY_LABEL, excluded: 'Excluded' };
const SETTINGS = ['offline', 'on-demand', 'online-only', 'metadata', 'excluded'] as const;

/** Which setting holds for something, and why, in a sentence. */
export const keepText = (k: PaperKeep): string => `${RESIDENCY_LABEL[k.residency]}: ${k.because.charAt(0).toLowerCase()}${k.because.slice(1)}.`;

/**
 * What this computer keeps of a group, a project, a folder or papers (REQ-SHR-04, REQ-SHR-05, REQ-SHR-11). It is this
 * computer's alone: the group is not told, and nobody else's copy changes.
 */
export function GroupKeepDialog({ core, workspaceId, scopes, about, now, below, space, onClose, onDone }: {
  core: GroupKeepCore; workspaceId: Id; scopes: readonly KeepScope[]; about: string; now: PaperKeep | null; below?: boolean; space?: KeepSpace | undefined; onClose: () => void; onDone: (said: string) => void;
}) {
  const [setting, setSetting] = useState<KeepSetting | null>(now?.own ?? null);
  const folder = scopes[0]?.kind === 'collection';
  const [inside, setInside] = useState(below ?? true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      for (const s of scopes) await core.groupKeep(workspaceId, s.kind === 'collection' ? { ...s, includeDescendants: inside } : s, setting);
      onDone(setting === 'excluded' ? 'Excluded on this computer.' : 'What this computer keeps was changed.');
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'That did not work.');
      setBusy(false);
    }
  };
  const option = (value: KeepSetting | null, label: string, text: string) => (
    <label key={label} className="row" style={{ alignItems: 'baseline', gap: 8 }}>
      <input type="radio" name="group-keep" checked={setting === value} onChange={() => setSetting(value)} />
      <span><strong>{label}</strong><br /><span className="small muted">{text}</span></span>
    </label>
  );
  const above = scopes[0]?.kind === 'workspace' ? 'Follows the setting for all groups, in Sync and storage.' : 'Follows the folder, project or group it is in. In several places, the one that keeps most counts.';
  return (
    <Dialog
      title={`Keep on this computer: ${about}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>Save</button>
        </>
      }
    >
      <div className="stack">
        {now && <p className="small">Now {keepText(now)}</p>}
        {space && <p className="small" data-testid="keep-space">{spaceText(space)}</p>}
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        <fieldset className="stack" style={{ border: 0, margin: 0, padding: 0 }}>
          <legend className="small">What this computer keeps</legend>
          {option(null, 'As set above it', above)}
          {SETTINGS.map((s) => option(s, KEEP_LABEL[s], MEANS[s]))}
        </fieldset>
        {folder && setting !== null && <label className="row" style={{ gap: 8 }}><input type="checkbox" checked={inside} onChange={(e) => setInside(e.target.checked)} /> Also for the folders in it, and those made later</label>}
        <p className="small muted">Only for this computer. The group is not told, and other members and your other computers keep what they keep. Changes of yours that were not sent yet stay until they are, and your private notes are not touched.</p>
      </div>
    </Dialog>
  );
}

/** What computers keep of groups where nothing else is set, and which kinds of content at all (REQ-SYNC-04). */
export function KeepDefaultsForm({ core, value = KEEP_DEFAULTS }: { core: Pick<RemoteCore, 'groupKeepDefaults'>; value?: KeepDefaults | undefined }) {
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<KeepDefaults>) => {
    setProblem(null);
    void core.groupKeepDefaults({ ...value, ...patch }).catch((e: unknown) => setProblem(e instanceof Error && e.message ? e.message : 'That did not work.'));
  };
  const kind = (key: 'pdfs' | 'supplements' | 'words', label: string) => (
    <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={value[key]} onChange={(e) => set({ [key]: e.target.checked })} /> {label}</label>
  );
  return (
    <details style={{ marginTop: 10 }}>
      <summary className="small">What this computer keeps of groups: {KEEP_LABEL[value.all].toLowerCase()}</summary>
      <div className="stack" style={{ gap: 6, marginTop: 6 }}>
        <label className="field">Where a group, project, folder or paper has no setting of its own
          <select className="select" value={value.all} onChange={(e) => set({ all: e.target.value as Residency })}>
            {(['offline', 'on-demand', 'online-only', 'metadata'] as const).map((s) => <option key={s} value={s}>{KEEP_LABEL[s]}</option>)}
          </select>
        </label>
        <p className="small muted">{MEANS[value.all]}</p>
        <fieldset className="stack" style={{ border: 0, margin: 0, padding: 0, gap: 4 }}>
          <legend className="small">Kinds of content to keep here</legend>
          {kind('pdfs', 'PDFs')}
          {kind('supplements', 'Supplements')}
          {kind('words', 'Shared notes, discussions, pages and reading sessions')}
        </fieldset>
        <p className="small muted">What is not kept can still be opened while the server answers. A paper’s details are always here unless it is excluded. Groups, projects, folders and papers have their own settings in the Library.</p>
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
      </div>
    </details>
  );
}
