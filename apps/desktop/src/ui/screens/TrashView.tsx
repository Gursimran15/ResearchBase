import { Trash2, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { namesOf } from '@researchbase/domain/biblio/fields';
import type { ErasurePreview } from '@researchbase/domain/client';
import type { Id, Work } from '@researchbase/domain/types';
import { Empty } from '../components/bits';
import { Dialog } from '../components/Dialog';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { authorsShort, plural, yearLabel } from '../format';

/** Papers in Trash: several or all restored or deleted for good (U-14). */
export function TrashView({ works }: { works: Work[] }) {
  const nav = useNav();
  const core = useCore();
  const snap = useSnap();
  const { trashDays } = snap.settings;
  const [chosen, setChosen] = useState<ReadonlySet<Id>>(new Set());
  const [asking, setAsking] = useState<Id[] | null>(null);
  const [period, setPeriod] = useState<number | null>(null);
  const merged = new Map(snap.mergedPapers.map((m) => [m.from, m.to]));
  const [error, setError] = useState<string | null>(null);
  // What left Trash meanwhile is not chosen any more.
  const ids = works.filter((w) => chosen.has(w.id)).map((w) => w.id);
  if (works.length === 0) return <Empty title="Trash is empty" icon={<Trash2 size={26} />} actions={<button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'trash' })}>How deleting works</button>}>Papers you move to Trash from your personal workspace appear here and can be restored. {trashDays === null ? 'Nothing is deleted by itself.' : `After ${trashDays} days they are deleted for good.`} Shared papers are never deleted for the group from here.</Empty>;
  const toggle = (id: Id) => setChosen((was) => { const n = new Set(was); if (!n.delete(id)) n.add(id); return n; });
  const restore = async (which: Id[]) => {
    setError(null);
    try { await core.restoreWorks(which); } catch (e) { setError(e instanceof Error ? e.message : 'The papers could not be restored.'); }
  };
  const all = ids.length === works.length;
  const paperOf = (id: Id) => (snap.works.find((x) => x.work.id === id)?.work ?? works.find((x) => x.id === id))?.title || 'Untitled';
  return (
    <>
      <div className="row-wrap" role="toolbar" aria-label="Trash" style={{ padding: '6px 12px', gap: 8 }}>
        <label className="row small" style={{ gap: 6 }}>
          <input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = ids.length > 0 && !all; }} onChange={() => setChosen(new Set(all ? [] : works.map((w) => w.id)))} /> Select all
        </label>
        <button type="button" className="btn btn-sm" disabled={!ids.length} onClick={() => void restore(ids)}><Undo2 size={13} aria-hidden /> Restore{ids.length ? ` ${plural(ids.length, 'paper')}` : ''}</button>
        <button type="button" className="btn btn-sm" disabled={!ids.length} onClick={() => setAsking(ids)}><Trash2 size={13} aria-hidden /> Delete for good…</button>
        <span className="spacer" />
        <label className="row small" style={{ gap: 6 }} title="Checked when ResearchBase starts. A merge cannot be undone any more once the other paper is gone.">
          Delete for good by itself
          <select className="input" value={trashDays ?? ''} onChange={(e) => (e.target.value ? setPeriod(Number(e.target.value)) : void core.updateSettings({ trashDays: null }))}>
            <option value="">never</option>
            <option value="30">after 30 days</option>
            <option value="90">after 90 days</option>
            <option value="365">after a year</option>
          </select>
        </label>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAsking(works.map((w) => w.id))}>Empty Trash…</button>
      </div>
      {error && <p className="callout callout-warn small" role="alert">{error}</p>}
      <div className="table-wrap" style={{ flex: 1 }}>
        <table className="table" aria-label="Trash">
          <thead><tr><th aria-label="Selected" /><th>Title</th><th>Authors</th><th>Year</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {works.map((w) => (
              <tr key={w.id} className={chosen.has(w.id) ? 'is-selected' : undefined}>
                <td><input type="checkbox" aria-label={`Select “${w.title || 'Untitled'}”`} checked={chosen.has(w.id)} onChange={() => toggle(w.id)} /></td>
                <td className="title-cell">{w.title || 'Untitled'}{merged.has(w.id) && <div className="small muted">Merged into “{paperOf(merged.get(w.id)!)}”. Restoring it undoes the merge.</div>}</td>
                <td>{authorsShort(namesOf(w))}</td>
                <td>{yearLabel(w.year)}</td>
                <td><button type="button" className="btn btn-sm" onClick={() => void restore([w.id])}><Undo2 size={13} aria-hidden /> Restore</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {asking && <EraseDialog ids={asking} onClose={() => setAsking(null)} />}
      {period !== null && <PeriodDialog days={period} onClose={() => setPeriod(null)} />}
    </>
  );
}

/** A period deletes without asking each time, so it is asked once, with what would go at the next start (M51-08). */
function PeriodDialog({ days, onClose }: { days: number; onClose: () => void }) {
  const core = useCore();
  const [p, setP] = useState<{ papers: number; merged: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    core.previewTrashPeriod(days).then((x) => { if (live) setP(x); }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'This could not be prepared.'); });
    return () => { live = false; };
  }, [core, days]);
  const save = () => core.updateSettings({ trashDays: days }).then(onClose, (e: unknown) => setError(e instanceof Error ? e.message : 'This could not be saved.'));
  const when = days === 365 ? 'a year' : `${days} days`;
  return (
    <Dialog
      title={`Delete for good after ${when}`}
      size="sm"
      onClose={onClose}
      footer={<>
        <button type="button" className="btn" onClick={onClose} autoFocus>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={!p} onClick={() => void save()}>Delete after {when}</button>
      </>}
    >
      <div className="stack small">
        <p>Each time ResearchBase starts, papers that have been in Trash for longer than {when} are deleted with their files and notes, without another question. <strong>This cannot be undone.</strong></p>
        {p && <p>{p.papers ? `At the next start this deletes ${plural(p.papers, 'paper')}${p.merged ? `, and ${p.merged === 1 ? 'one merge' : `${p.merged} merges`} cannot be undone any more` : ''}.` : 'Nothing in Trash is that old now.'}</p>}
        {error && <p className="callout callout-warn small" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

/** The one question of the application whose answer cannot be taken back: it says what goes, and what stays elsewhere. */
export function EraseDialog({ ids, onClose }: { ids: Id[]; onClose: () => void }) {
  const core = useCore();
  const [p, setP] = useState<ErasurePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    core.previewErasure(ids).then((x) => { if (live) setP(x); }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'This could not be prepared.'); });
    return () => { live = false; };
  }, [core, ids]);
  const erase = async () => {
    setBusy(true);
    setError(null);
    try {
      await core.eraseWorks(ids);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The papers could not be deleted.');
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Delete for good"
      size="sm"
      onClose={onClose}
      footer={<>
        <button type="button" className="btn" onClick={onClose} autoFocus>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={!p || !p.papers || busy} onClick={() => void erase()}>{p ? `Delete ${plural(p.papers, 'paper')} for good` : 'Delete for good'}</button>
      </>}
    >
      {p && (
        <div className="stack small">
          <p>{plural(p.papers, 'paper')}, {plural(p.notes, 'note and mark', 'notes and marks')}{p.nuggets > 0 && `, ${plural(p.nuggets, 'nugget')}`}{p.problems > 0 && `, ${plural(p.problems, 'open problem')}`} and {plural(p.files, 'file')}{p.files ? ` (${p.megabytes < 0.1 ? 'less than 0.1' : p.megabytes.toFixed(1)} MB)` : ''} will be deleted. <strong>This cannot be undone.</strong></p>
          {p.along > 0 && <p>{plural(p.along, 'paper')} of these had been merged into another one that goes, and {p.along === 1 ? 'goes' : 'go'} with it.</p>}
          {p.merged > 0 && <p>{p.merged === 1 ? 'One merge' : `${p.merged} merges`} cannot be undone any more afterwards. What came from there stays with the paper you kept.</p>}
          <p className="muted">Backups made before, and libraries that a restore replaced, still hold them.</p>
        </div>
      )}
      {!p && !error && <p className="small" role="status">Counting what would go…</p>}
      {error && <p className="callout callout-warn small" role="alert">{error}</p>}
    </Dialog>
  );
}
