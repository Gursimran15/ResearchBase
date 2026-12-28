import { useEffect } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import type { CoreClient, CoreSnapshot } from '@researchbase/domain/client';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { SectionTitle } from '../components/bits';
import { personalWsId } from '../dialogs/common';

/** A citation left the application: the step is done. */
export function wasCited(core: Pick<CoreClient, 'getSnapshot' | 'updateSettings'>): void {
  const { firstSteps: f } = core.getSnapshot().settings;
  if (!f.cited) void core.updateSettings({ firstSteps: { ...f, cited: true } }).catch(() => undefined);
}

/** A mark of one's own was seen in an open paper: the step is done. The example's do not count. */
export function useMarkedStep(): void {
  const snap = useSnap();
  const core = useCore();
  const { firstSteps: f, example } = snap.settings;
  const marked = !f.marked && !f.closed && snap.annotations.some((a) => a.authorId === snap.me.id && !example?.workIds.includes(a.workId));
  useEffect(() => {
    if (marked) void core.updateSettings({ firstSteps: { ...f, marked: true } }).catch(() => undefined);
  }, [marked]); // eslint-disable-line react-hooks/exhaustive-deps
}

export interface Step { id: 'import' | 'check' | 'mark' | 'cite' | 'backup'; label: string; hint: string; done: boolean }

/** The first steps, each ticked by what was really done. The example's papers do not count. */
export function firstSteps(snap: CoreSnapshot): Step[] {
  const own = personalWsId(snap);
  const example = new Set(snap.settings.example?.workIds ?? []);
  const papers = snap.works.filter((w) => w.work.workspaceId === own && !example.has(w.work.id));
  const { marked, cited } = snap.settings.firstSteps;
  return [
    { id: 'import', label: 'Bring in papers', hint: 'PDFs, Zotero, BibTeX or a DOI', done: papers.length > 0 },
    { id: 'check', label: 'Check what was read from them', hint: 'Title, authors, year', done: papers.some((w) => !w.work.metadataReview) },
    { id: 'mark', label: 'Mark a passage', hint: 'Open a paper and select text', done: marked },
    { id: 'cite', label: 'Export or copy a citation', hint: 'BibTeX, BibLaTeX, TeX and others', done: cited },
    { id: 'backup', label: 'Make a backup', hint: 'It is not made by itself', done: snap.settings.backup.lastBackup !== null },
  ];
}

/** On *Home* until every step was done or the person closes it. */
export function FirstSteps({ onImport }: { onImport: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const steps = firstSteps(snap);
  if (snap.settings.firstSteps.closed || steps.every((s) => s.done)) return null;
  const newest = snap.works.filter((w) => w.versions.some((v) => v.fileAvailable)).sort((a, b) => b.work.addedAt.localeCompare(a.work.addedAt))[0];
  const go: Record<Step['id'], () => void> = {
    import: onImport,
    check: () => nav.goArea('library', { dialog: 'check' }),
    mark: () => (newest ? nav.openPaper(newest.work.id) : nav.goArea('help', { topic: 'mark' })),
    cite: () => nav.goArea('library', { dialog: 'export' }),
    backup: () => nav.goArea('settings', { section: 'backup' }),
  };
  return (
    <section className="block" aria-labelledby="steps-h" style={{ marginBottom: 18, maxWidth: 1280 }}>
      <SectionTitle id="steps-h" actions={<><button type="button" className="btn btn-sm btn-ghost" onClick={() => nav.goArea('help', { topic: 'begin' })}>Show me how</button><button type="button" className="btn btn-sm btn-ghost" onClick={() => void core.updateSettings({ firstSteps: { ...snap.settings.firstSteps, closed: true } })}>Close this list</button></>}>First steps</SectionTitle>
      <ol className="first-steps">
        {steps.map((s) => (
          <li key={s.id} className={s.done ? 'is-done' : ''}>
            {s.done ? <CheckCircle2 size={16} aria-hidden /> : <Circle size={16} aria-hidden />}
            {s.done ? <span>{s.label}<span className="sr-only">, done</span></span> : <button type="button" className="linklike title" onClick={go[s.id]}>{s.label}</button>}
            <span className="small muted">{s.hint}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
