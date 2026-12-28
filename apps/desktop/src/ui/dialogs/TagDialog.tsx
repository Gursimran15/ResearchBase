import { useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import type { Id, Tag } from '@researchbase/domain/types';
import { Dialog } from '../components/Dialog';
import { useCore, useSnap } from '../core';
import { plural } from '../format';

/** Adds tags to the chosen papers, and renames or deletes tags for the whole library (U-33). `workIds` empty: the second alone. */
export function TagDialog({ workIds, onClose }: { workIds: Id[]; onClose: () => void }) {
  const core = useCore();
  const snap = useSnap();
  const [text, setText] = useState('');
  const submit = async () => {
    const names = text.split(',').map((s) => s.trim()).filter(Boolean);
    if (names.length) await core.setTags(workIds, names);
    onClose();
  };
  const list = (
    <ul className="tag-list" aria-label="All tags">
      {[...snap.tags].sort((a, b) => a.name.localeCompare(b.name)).map((t) => <TagRow key={t.id} tag={t} used={snap.works.filter((w) => w.work.tags.includes(t.id)).length} all={snap.tags} />)}
      {!snap.tags.length && <li className="muted small">There are no tags yet.</li>}
    </ul>
  );
  if (!workIds.length) return <Dialog title="Tags" size="sm" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>{list}</Dialog>;
  return (
    <Dialog title={`Tag ${plural(workIds.length, 'paper')}`} size="sm" onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><WhyNot when={!text.trim()} id="why-tag">Type a tag first.</WhyNot><button type="button" className="btn btn-primary" onClick={() => void submit()} aria-describedby={!text.trim() ? 'why-tag' : undefined} disabled={!text.trim()}>Add tags</button></>}>
      <div className="field">
        <label htmlFor="tag-input">Tags, separated by commas</label>
        <input id="tag-input" className="input" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void submit()} list="tag-suggestions" />
        <datalist id="tag-suggestions">{snap.tags.map((t) => <option key={t.id} value={t.name} />)}</datalist>
      </div>
      <div className="row-wrap">{snap.tags.map((t) => <button key={t.id} type="button" className="tag-chip" style={{ cursor: 'pointer' }} onClick={() => setText((x) => (x ? `${x}, ${t.name}` : t.name))}>{t.name}</button>)}</div>
      {snap.tags.length > 0 && <details className="small" style={{ marginTop: 10 }}><summary>Rename or delete tags</summary>{list}</details>}
    </Dialog>
  );
}

function TagRow({ tag, used, all }: { tag: Tag; used: number; all: readonly Tag[] }) {
  const core = useCore();
  const [name, setName] = useState(tag.name);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<void>) => { setError(null); void p.catch((e: Error) => setError(e.message)); };
  const other = all.find((t) => t.id !== tag.id && t.name.toLowerCase() === name.trim().toLowerCase());
  return (
    <li>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (name.trim() && name.trim() !== tag.name) run(core.renameTag(tag.id, name.trim())); }}>
        <input className="input input-sm grow" aria-label={`Name of the tag ${tag.name}`} value={name} onChange={(e) => setName(e.target.value)} />
        <span className="muted small">{used}</span>
        <button type="submit" className="btn btn-sm" disabled={!name.trim() || name.trim() === tag.name}>{other ? `Join with “${other.name}”` : 'Rename'}</button>
        <button type="button" className="btn btn-sm btn-ghost" aria-label={`Delete the tag ${tag.name}`} onClick={() => (used ? setAsking(true) : run(core.deleteTag(tag.id)))}>Delete</button>
      </form>
      {asking && (
        <div className="small callout callout-warn" role="alert">
          Take “{tag.name}” off {plural(used, 'paper')}? The papers stay.{' '}
          <button type="button" className="btn btn-sm" onClick={() => run(core.deleteTag(tag.id))}>Delete the tag</button>{' '}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAsking(false)}>Keep it</button>
        </div>
      )}
      {error && <div className="small" role="alert">{error}</div>}
    </li>
  );
}
