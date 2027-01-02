import { useEffect, useMemo, useRef, useState } from 'react';
import type { GroupShareResult, ShareFileInput } from '@researchbase/domain/groupFiles';
import { paperMarks, type GroupPaper, type GroupPerson, type GroupProject } from '@researchbase/domain/groupLibrary';
import type { GroupView } from '@researchbase/domain/groups';
import { decideFileSharing, recordedStatus, type RightsOutcome } from '@researchbase/domain/sharing/rights';
import type { Id, RightsBasis } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { Pill } from '../components/bits';
import { plural } from '../format';

/**
 * Sharing the PDFs of several papers with a group project at once (D-235, ADR 0063 §5, REQ-SHR-14 and 15): one basis
 * and one confirmation for the batch, which a paper may change or leave out; what will happen to each paper shown
 * before anything is sent, then what did: shared, skipped with the reason, or failed with the error. Files go one at a
 * time (a group takes one upload at a time); a failure is recorded and the next paper goes on. The group decides again
 * for each file, from its own record of the paper's status (R7-1-05): for internal reading, a paper whose status nobody
 * confirmed is asked about here, one by one, and work under review needs the institution's approval.
 */

/** The sharer's confirmation for internal reading (D-235, ADR 0063 §2), one sentence for a batch. */
export const INTERNAL_READING_CONFIRMATION = 'Every member who can open this project is an authorized user under my institution’s licence for these papers, and that licence permits sharing copies for internal research reading.';

export type SharePdfsCore = Pick<RemoteCore, 'groupShareVersion'>;

export const BASES: { value: RightsBasis; label: string }[] = [
  { value: 'unknown', label: 'I don’t know' },
  { value: 'open-licence', label: 'An open licence (CC BY, CC0, public domain)' },
  { value: 'own-work', label: 'It is the group’s own work' },
  { value: 'author-permission', label: 'The authors gave permission' },
  { value: 'institutional-licence', label: 'My institution subscribes to it' },
  { value: 'publisher-restricted', label: 'The publisher restricts sharing' },
];

/** What the person confirmed for a project, kept on this computer when they asked for it (REQ-SHR-15). */
export interface SharePref {
  basis: RightsBasis;
  licence: string;
  /** The internal-reading confirmation was given, in these words (ADR 0063 §2). */
  internalReading: boolean;
  words: string;
  /** Who could open the project when it was confirmed (`audienceOf`): asked again once that changes (R7-1-06). */
  audience: string;
  at: string;
}

/**
 * Who can open a project, as far as this member can tell: whether it is open to the group, and the group's people. A
 * member does not see who was added to a project limited to selected members, so that change is not seen here.
 */
export const audienceOf = (project: GroupProject, people: readonly Pick<GroupPerson, 'id'>[]): string =>
  `${project.visibility} ${people.map((x) => x.id).sort().join(',')}`;

const PREFS = 'researchbase.sharePdfs';
const prefKey = (workspaceId: Id, projectId: Id) => `${workspaceId} ${projectId}`;
function allPrefs(): Record<string, SharePref> {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, SharePref>) : {};
  } catch {
    return {};
  }
}
/** The preference remembered on this computer for a project, if any. */
export const readPref = (workspaceId: Id, projectId: Id): SharePref | null => allPrefs()[prefKey(workspaceId, projectId)] ?? null;
export function writePref(workspaceId: Id, projectId: Id, pref: SharePref | null): void {
  const all = allPrefs();
  if (pref) all[prefKey(workspaceId, projectId)] = pref;
  else delete all[prefKey(workspaceId, projectId)];
  if (Object.keys(all).length) localStorage.setItem(PREFS, JSON.stringify(all));
  else localStorage.removeItem(PREFS);
}

/** Work the institution must approve before it is stored with the group: unpublished, and for internal reading also under review. */
const needsApproval = (paper: Pick<GroupPaper, 'status'>) => paper.status === 'unpublished' || paper.status === 'under-review';

/** The outcome for a paper of this project under a basis and these confirmations (for showing beforehand, and for the preference). */
export function outcomeFor(project: GroupProject, paper: Pick<GroupPaper, 'status' | 'statusConfirmed'>, o: { basis: RightsBasis; licence: string; approved: boolean; confirmed: boolean; internal: boolean; publicChecked?: boolean }): RightsOutcome {
  const unpublished = paper.status === 'unpublished';
  return decideFileSharing({
    basis: o.basis, licence: o.licence.trim(), audience: project.visibility === 'group' ? 'group' : 'selected', unpublished, institutionApprovedExternalStore: needsApproval(paper) && o.approved,
    projectPolicy: project.filePolicy, uploaderConfirmed: o.confirmed,
    internalReading: { projectAllows: project.internalReading === true, confirmed: o.internal, publicChecked: o.publicChecked === true, status: recordedStatus(paper) },
  });
}

/**
 * Whether a remembered preference still holds for the project: its option and policy still allow what was confirmed,
 * in the words confirmed, for the same audience (R7-1-06). Otherwise the person is asked again.
 */
export const prefHolds = (project: GroupProject, pref: SharePref, people: readonly Pick<GroupPerson, 'id'>[]): boolean =>
  pref.audience === audienceOf(project, people)
  && outcomeFor(project, { status: 'published', statusConfirmed: { status: 'published', at: '' } }, { basis: pref.basis, licence: pref.licence, approved: false, confirmed: true, internal: pref.internalReading && pref.words === INTERNAL_READING_CONFIRMATION }).share === 'file';

/**
 * The person's own PDF of a group paper: which file, how it was found, and whether another could have been meant
 * (R7-2-04): several papers of the library match by title alone, or the paper has several PDFs.
 */
export interface OwnPdf { versionId: Id; fileName: string; by: 'copied' | 'identifier' | 'title'; several: boolean }

/**
 * The person's own PDF of each group paper on this computer: of the paper it was copied from when known (`personal`,
 * group paper to personal paper), else the same paper by DOI or arXiv identifier, else by exact title. Of a paper's
 * PDFs the one added last, as the reader opens.
 */
export function useOwnPdfs(papers: readonly GroupPaper[], personal?: ReadonlyMap<Id, Id>): Map<Id, OwnPdf> {
  const snap = useSnap();
  return useMemo(() => {
    const out = new Map<Id, OwnPdf>();
    const pdfsOf = (w: (typeof snap.works)[number]) => w.versions.filter((x) => x.fileAvailable && x.version.fileHash && x.version.kind !== 'supplement')
      .sort((a, b) => b.version.addedAt.localeCompare(a.version.addedAt));
    const take = (w: (typeof snap.works)[number], by: OwnPdf['by'], others: number): OwnPdf | null => {
      const all = pdfsOf(w);
      const v = all[0];
      return v ? { versionId: v.version.id, fileName: v.version.fileName ?? 'paper.pdf', by, several: all.length > 1 || others > 0 } : null;
    };
    for (const p of papers) {
      const from = personal?.get(p.id);
      const w = from ? snap.works.find((x) => x.work.id === from) : undefined;
      const copied = w && take(w, 'copied', 0);
      if (copied) { out.set(p.id, copied); continue; }
      const marks = new Set(paperMarks(p));
      const byMark = snap.works.filter((x) => paperMarks(x.work).some((m) => marks.has(m)) && pdfsOf(x).length > 0);
      const title = p.title.trim().toLowerCase();
      const byTitle = title === '' ? [] : snap.works.filter((x) => x.work.title.trim().toLowerCase() === title && pdfsOf(x).length > 0);
      const found = byMark.length ? take(byMark[0]!, 'identifier', byMark.length - 1) : byTitle.length ? take(byTitle[0]!, 'title', byTitle.length - 1) : null;
      if (found) out.set(p.id, found);
    }
    return out;
  }, [snap.works, papers, personal]);
}

type Result = { workId: Id; title: string; kind: 'shared' | 'shared-internal' | 'skipped' | 'failed'; why: string };

export function SharePdfsDialog({ core, group, project, people, papers, personal, auto = false, expected = 0, sendWaitMs = 60_000, before, onClose }: {
  core: SharePdfsCore; group: GroupView; project: GroupProject; papers: readonly GroupPaper[];
  /** The group's people as this member sees them, for the preference's audience. */
  people: readonly Pick<GroupPerson, 'id'>[];
  /** The personal paper each group paper was just copied from (group paper to personal paper). */
  personal?: ReadonlyMap<Id, Id>;
  /** Share at once under the preference remembered for this project, when it still holds (REQ-SHR-15). */
  auto?: boolean;
  /** How many papers are on their way (just copied): the automatic share waits until all of them are in `papers`. */
  expected?: number;
  /** How long the automatic share waits for papers just copied to appear and to reach the group. After it, those that
   * appeared are shared and the rest reported; if some never appeared, the person chooses and shares by hand. */
  sendWaitMs?: number;
  /** What happened just before, told above (the papers copied). */
  before?: string;
  onClose: () => void;
}) {
  const found = useOwnPdfs(papers, personal);
  const own = (id: Id) => found.get(id);
  const remembered = readPref(group.workspaceId, project.id);
  const usable = remembered && prefHolds(project, remembered, people) ? remembered : null;
  const [basis, setBasis] = useState<RightsBasis>(usable?.basis ?? 'unknown');
  const [licence, setLicence] = useState(usable?.licence ?? '');
  const [approved, setApproved] = useState(false);
  const [confirmed, setConfirmed] = useState(usable !== null);
  const [internal, setInternal] = useState(usable?.internalReading ?? false);
  const [remember, setRemember] = useState(usable !== null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [results, setResults] = useState<Result[] | null>(null);
  /** Whether a share has started: the automatic one runs at most once, and never after one by hand. */
  const started = useRef(false);
  // Ticked: what the person ticked or unticked, else every paper without a file in the group. Worked out on each
  // drawing, since papers just copied reach the group's view after the dialog opens.
  const [picked, setPicked] = useState<ReadonlyMap<Id, boolean>>(() => new Map());
  // Ticked by default unless its file is in the group already or another file could have been meant (R7-2-04).
  const chosen = useMemo(() => new Set(papers.filter((p) => picked.get(p.id) ?? !((p.keep?.files?.asked && p.keep.files.listed > 0) || found.get(p.id)?.several)).map((p) => p.id)), [papers, picked, found]);
  /** A basis chosen for one paper instead of the batch's. */
  const [own1, setOwn1] = useState<ReadonlyMap<Id, RightsBasis>>(new Map());
  /** Papers whose status the person checked: published, accepted or a preprint (R7-1-05). */
  const [checked, setChecked] = useState<ReadonlySet<Id>>(new Set());
  const toggle = (set: (f: (s: ReadonlySet<Id>) => ReadonlySet<Id>) => void, id: Id, on: boolean) => set((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });

  const plan = papers.map((p) => {
    const mine = own(p.id);
    const title = p.title || 'Untitled paper';
    const b = own1.get(p.id) ?? basis;
    if (p.unsent) return { p, title, mine, b, skip: 'It has not reached the group yet. Exchange with the group, then share its PDF from PDF sharing.' };
    if (!mine) return { p, title, mine, b, skip: 'There is no PDF of it in your library on this computer.' };
    if (p.keep?.files?.asked && p.keep.files.listed > 0) return { p, title, mine, b, skip: 'A file of it is shared in the group already.', already: true };
    const lic = b === basis ? licence : '';
    const would = outcomeFor(project, p, { basis: b, licence: lic, approved, confirmed: true, internal: true, publicChecked: checked.has(p.id) });
    // Asked about one by one: a paper for internal reading whose status nobody confirmed.
    const asksPublic = outcomeFor(project, p, { basis: b, licence: lic, approved, confirmed: true, internal: true, publicChecked: false }).share === 'needs-confirmation';
    return { p, title, mine, b, lic, would, asksPublic, skip: would.share === 'file' ? null : would.explanation };
  });
  const going = plan.filter((x) => chosen.has(x.p.id) && x.skip === null);
  const needsInternal = going.some((x) => x.would?.share === 'file' && x.would.reading === 'internal');
  const ready = going.length > 0 && confirmed && (!needsInternal || internal) && !busy;
  const approvalAsked = plan.some((x) => chosen.has(x.p.id) && x.mine && !x.already && !x.p.unsent && (x.p.status === 'unpublished' || (x.p.status === 'under-review' && project.internalReading === true)));

  const share = async () => {
    // Once, whoever starts it: a share by hand ends the automatic one (R7-6c-01).
    started.current = true;
    setBusy(true);
    const out: Result[] = [];
    for (const x of plan.filter((y) => chosen.has(y.p.id))) {
      if (x.skip !== null || !x.mine) { out.push({ workId: x.p.id, title: x.title, kind: 'skipped', why: x.skip ?? 'There is no PDF of it here.' }); continue; }
      setProgress(`Sending ${out.length + 1} of ${chosen.size}: ${x.title}`);
      const o: ShareFileInput = {
        workId: x.p.id, projectId: project.id, kind: 'pdf', label: '', confirmed: true,
        rights: { basis: x.b, licence: (x.lic ?? '').trim(), unpublished: x.p.status === 'unpublished', institutionApproved: needsApproval(x.p) && approved },
        ...(x.would?.share === 'file' && x.would.reading === 'internal' ? { internalReading: true, ...(checked.has(x.p.id) ? { publicChecked: true } : {}) } : {}),
      };
      try {
        const r: GroupShareResult = await core.groupShareVersion(group.workspaceId, x.mine.versionId, o);
        // As the group holds it, where it said; a share of a grant already held leaves it as it was (R7-2-02).
        const internal = r.shared && (r.reading ? r.reading === 'internal' : o.internalReading === true);
        out.push(r.shared ? { workId: x.p.id, title: x.title, kind: internal ? 'shared-internal' : 'shared', why: internal ? 'Shared for internal reading in this project.' : 'Shared.' } : { workId: x.p.id, title: x.title, kind: 'skipped', why: r.explanation });
      } catch (e) {
        out.push({ workId: x.p.id, title: x.title, kind: 'failed', why: e instanceof Error && e.message ? e.message : 'That did not work.' });
      }
    }
    // Kept as it is when it was used by itself; otherwise what the person confirmed now, the internal confirmation
    // included when they gave it (now or under the preference they started from).
    if (remember && !(auto && usable)) writePref(group.workspaceId, project.id, { basis, licence: licence.trim(), internalReading: internal, words: internal ? INTERNAL_READING_CONFIRMATION : '', audience: audienceOf(project, people), at: new Date().toISOString() });
    setProgress('');
    setResults(out);
    setBusy(false);
  };

  // Under a remembered preference that still holds, the PDFs of papers just added go without asking again (REQ-SHR-15).
  // It waits until every paper just copied is in the group's view and none is marked as not sent: the view the dialog
  // opens with can be one read before the copy was acknowledged (seen on GitHub's Macs, R7-6c-02), and a copy can also
  // be slow to reach the group. After sendWaitMs it goes on and reports what had not arrived, so that an offline group
  // never leaves the dialog waiting; if some papers never appeared at all, it gives the choice back to the person.
  // While it waits, the form cannot be changed: what goes is what the person confirmed before (R7-6c-01).
  const [waitedOut, setWaitedOut] = useState(false);
  const complete = papers.length > 0 && papers.length >= expected;
  const waiting = auto && !!usable && !waitedOut && (!complete || papers.some((p) => p.unsent));
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setWaitedOut(true), sendWaitMs);
    return () => clearTimeout(t);
  }, [waiting, sendWaitMs]);
  // Once the choice is given back, it stays with the person: a paper that arrives later does not start the automatic
  // share again with the form as they have changed it since (R7-6d-01).
  const [handedBack, setHandedBack] = useState(false);
  useEffect(() => { if (auto && usable && waitedOut && !complete && !started.current) setHandedBack(true); }, [auto, usable, waitedOut, complete]);
  const automatic = auto && !!usable && !started.current && !handedBack && (complete || !waitedOut);
  useEffect(() => {
    if (started.current || !automatic || !complete || waiting) return;
    void share();
  });
  const locked = busy || automatic;

  if (results) return <ShareReport results={results} project={project} remembered={remember} before={before} onClose={onClose} />;
  return (
    <Dialog title={`Share PDFs with ${project.name}`} size="lg" onClose={onClose} footer={<>
      <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="btn btn-primary" disabled={!ready || automatic} title={automatic ? 'They are shared by themselves under your remembered preference, once they have reached the group.' : undefined} onClick={() => void share()}>{busy ? 'Sharing…' : `Share ${plural(going.length, 'PDF')}`}</button>
    </>}>
      <div className="stack">
        {before && <p role="status">{before}</p>}
        {automatic && <p className="small" role="status">{waiting ? `Waiting for the papers to reach the group, then sharing their PDFs under your preference remembered for ${project.name}…` : `Sharing their PDFs under your preference remembered for ${project.name}…`}</p>}
        {auto && usable && (handedBack || !automatic) && !started.current && <p className="small" role="status">Not every paper reached the group within a minute. Choose which PDFs to share, then share them.</p>}
        <p className="small">The group decides again for each file. Your notes and highlights are never sent with them.{group.folder !== undefined ? ' The files are encrypted in the group’s shared folder.' : ''}</p>
        <label className="field">Why may these files be passed on?
          <select className="select" value={basis} disabled={locked} onChange={(e) => { setBasis(e.target.value as RightsBasis); setConfirmed(false); setInternal(false); }}>
            {BASES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
          </select>
        </label>
        {(basis === 'open-licence' || basis === 'author-permission') && (
          <label className="field">{basis === 'open-licence' ? 'Licence, for example CC BY 4.0' : 'Where the permission is recorded'}
            <input className="input" maxLength={200} value={licence} disabled={locked} onChange={(e) => { setLicence(e.target.value); setConfirmed(false); }} />
          </label>
        )}
        {project.internalReading && <div className="callout callout-info small">This project allows Internal Research Group Reading: PDFs you have through your institution’s licence, or whose rights you do not know, can be shared with its members for internal research reading only, if you confirm that they are all authorized users under that licence.</div>}
        <ul aria-label="Papers" className="stack" style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 280, overflow: 'auto' }}>
          {plan.map((x) => (
            <li key={x.p.id} aria-label={x.title} className="row-wrap small">
              <label className="check"><input type="checkbox" disabled={locked} checked={chosen.has(x.p.id)} onChange={(e) => { const on = e.target.checked; setPicked((m) => new Map(m).set(x.p.id, on)); setConfirmed(false); setInternal(false); }} /> <strong>{x.title}</strong></label>
              {x.mine && <span className="muted" data-testid="own-file">{x.mine.fileName}{x.mine.by === 'title' ? ' · found by its title only' : ''}{x.mine.several ? ' · another file could be meant: check it before sharing' : ''}</span>}
              {x.mine && !x.already && !x.p.unsent && (
                <select className="select select-sm" aria-label={`Why ${x.title} may be passed on`} value={own1.get(x.p.id) ?? ''} disabled={locked || !chosen.has(x.p.id)}
                  onChange={(e) => { const v = e.target.value as RightsBasis | ''; setOwn1((m) => { const n = new Map(m); if (v) n.set(x.p.id, v); else n.delete(x.p.id); return n; }); setConfirmed(false); setInternal(false); }}>
                  <option value="">As above</option>
                  {BASES.filter((y) => y.value !== 'open-licence' && y.value !== 'author-permission').map((y) => <option key={y.value} value={y.value}>{y.label}</option>)}
                </select>
              )}
              {x.asksPublic && chosen.has(x.p.id) && (
                <label className="check"><input type="checkbox" disabled={locked} checked={checked.has(x.p.id)} onChange={(e) => toggle(setChecked, x.p.id, e.target.checked)} /> <span>I checked: it is published, accepted or a preprint</span></label>
              )}
              {x.skip === null
                ? <Pill tone="ok">{x.would?.share === 'file' && x.would.reading === 'internal' ? 'Shared for internal reading' : 'Shared'}</Pill>
                : x.p.unsent && waiting ? <span className="muted">Waiting for it to reach the group…</span> : <span className="muted">Not shared: {x.skip}</span>}
            </li>
          ))}
        </ul>
        {approvalAsked && <label className="check"><input type="checkbox" checked={approved} disabled={locked} onChange={(e) => setApproved(e.target.checked)} /> <span>The unpublished papers among them{project.internalReading ? ', and those under review,' : ''}: my institution approved storing them {group.folder !== undefined ? 'in the group’s shared folder at our storage provider' : 'on the group’s server'}.</span></label>}
        <label className="check"><input type="checkbox" checked={confirmed} disabled={locked || going.length === 0} onChange={(e) => setConfirmed(e.target.checked)} /> <span>I confirm that passing these files on to the members of {project.name} is permitted.</span></label>
        {needsInternal && <label className="check"><input type="checkbox" checked={internal} disabled={locked} onChange={(e) => setInternal(e.target.checked)} /> <span>{INTERNAL_READING_CONFIRMATION}</span></label>}
        <label className="check"><input type="checkbox" checked={remember} disabled={locked} onChange={(e) => setRemember(e.target.checked)} /> <span>Remember my preference for this project: PDFs of papers I add to it later are shared the same way, until I turn this off in its PDF sharing.</span></label>
        <p className="small" role="status">{progress}</p>
      </div>
    </Dialog>
  );
}

/** What came of sharing several PDFs: each paper shared, skipped with the reason, or failed with the error (REQ-SHR-14). */
export function ShareReport({ results, project, remembered, before, onClose }: { results: readonly Result[]; project: GroupProject; remembered: boolean; before?: string; onClose: () => void }) {
  const n = (k: Result['kind'][]) => results.filter((r) => k.includes(r.kind)).length;
  const shared = n(['shared', 'shared-internal']);
  return (
    <Dialog title={`PDFs shared with ${project.name}`} size="lg" onClose={onClose} footer={<button type="button" className="btn btn-primary" onClick={onClose}>Close</button>}>
      <div className="stack">
        {before && <p>{before}</p>}
        <p role="status">{[`${plural(shared, 'PDF')} shared`, `${n(['skipped'])} skipped`, `${n(['failed'])} failed`].join(', ')}.{remembered ? ' Your preference for this project is remembered on this computer.' : ''}</p>
        {(['failed', 'skipped', 'shared-internal', 'shared'] as const).map((k) => {
          const these = results.filter((r) => r.kind === k);
          if (!these.length) return null;
          const head = { failed: 'Failed', skipped: 'Skipped', 'shared-internal': 'Shared for internal reading', shared: 'Shared' }[k];
          return (
            <section key={k} aria-label={head}>
              <h3>{head}</h3>
              <ul className="small" style={{ margin: 0 }}>
                {these.map((r) => <li key={r.workId}><strong>{r.title}</strong>{k === 'failed' || k === 'skipped' ? `: ${r.why}` : ''}</li>)}
              </ul>
            </section>
          );
        })}
        {n(['failed']) > 0 && <p className="small">Share a failed PDF again from here or from its paper’s Files…; what was sent is kept and the sending goes on where it stopped.</p>}
      </div>
    </Dialog>
  );
}

export type PdfSharingCore = Pick<RemoteCore, 'groupAdminChange' | 'folderGroupSetInternalReading'>;

/** Whether this member decides about a project's files: its owner or an admin (the group's, in a shared folder). */
export const decidesFiles = (project: GroupProject): boolean => project.role === 'owner' || project.role === 'admin';

/**
 * A project's PDF sharing (D-235, ADR 0063 §2 and §5): its Internal Research Group Reading, for who decides about its
 * files; the preference this computer remembers for it; and sharing the PDFs of its papers that have none in the group.
 */
export function PdfSharingDialog({ core, group, project, people, papers, onShare, onChanged, onClose }: {
  core: PdfSharingCore; group: GroupView; project: GroupProject; papers: readonly GroupPaper[]; people: readonly Pick<GroupPerson, 'id'>[];
  onShare: (papers: GroupPaper[]) => void; onChanged: () => Promise<void>; onClose: () => void;
}) {
  const [pref, setPref] = useState(() => readPref(group.workspaceId, project.id));
  const [turning, setTurning] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const without = papers.filter((p) => !(p.keep?.files?.asked && p.keep.files.listed > 0));
  const on = project.internalReading === true;
  const turn = async (to: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      if (group.folder !== undefined) await core.folderGroupSetInternalReading(group.workspaceId, project.id, to);
      else await core.groupAdminChange(group.workspaceId, { do: 'internal-reading', projectId: project.id, on: to });
      await onChanged();
      setNote(to ? 'Internal Research Group Reading is on.' : 'Internal Research Group Reading is off. Files shared only for internal reading cannot be opened in this project until it is on again.');
      setTurning(null);
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  };
  const basisLabel = (b: RightsBasis) => BASES.find((x) => x.value === b)?.label ?? b;
  return (
    <Dialog title={`PDF sharing in ${project.name}`} size="md" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      <div className="stack-lg">
        {problem && <div className="callout callout-warn small" role="alert">{problem}</div>}
        <p className="small" role="status">{note}</p>
        <section aria-labelledby="ps-reading" className="stack">
          <h3 id="ps-reading">Internal Research Group Reading</h3>
          <p className="small">{on ? 'On.' : 'Off.'} {project.filePolicy === 'none' ? 'Files may not be shared in this project at all, so this changes nothing until they may.' : ''}</p>
          <p className="small muted">{READING_EXPLAINED}</p>
          {project.readingNotOffered && <p className="small">This group’s server does not offer it yet: its operator updates it to ResearchBase 1.0.0-rc.7 or later.</p>}
          {decidesFiles(project) && !project.readingNotOffered && turning === null && (
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => (on ? void turn(false) : setTurning(true))}>{on ? 'Turn it off' : 'Turn it on…'}</button>
          )}
          {turning && (
            <div className="callout callout-info small stack">
              <span>{READING_ON_TEXT}</span>
              <div className="row-wrap">
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void turn(true)}>Turn it on for {project.name}</button>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setTurning(null)}>Cancel</button>
              </div>
            </div>
          )}
          {!decidesFiles(project) && <p className="small muted">Its owner or an administrator decides this.</p>}
        </section>
        <section aria-labelledby="ps-pref" className="stack">
          <h3 id="ps-pref">Your preference on this computer</h3>
          {pref ? (
            <>
              <p className="small">
                PDFs of papers you add to {project.name} are shared too, on the basis “{basisLabel(pref.basis)}”{pref.internalReading ? ', for internal reading, with your confirmation that its members are authorized users under your institution’s licence' : ''} (since {new Date(pref.at).toLocaleDateString()}).
                {!prefHolds(project, pref, people) && (pref.audience !== audienceOf(project, people)
                  ? ' It does not apply now: who can open the project changed since you confirmed it, so you are asked again.'
                  : ' It does not apply now: the project no longer allows it, so you are asked each time.')}
              </p>
              <button type="button" className="btn btn-sm" onClick={() => { writePref(group.workspaceId, project.id, null); setPref(null); setNote('Your preference for this project is forgotten on this computer.'); }}>Forget my preference</button>
            </>
          ) : <p className="small muted">None. When you share PDFs here you can ask ResearchBase to remember how.</p>}
        </section>
        <section aria-labelledby="ps-share" className="stack">
          <h3 id="ps-share">Papers here without a PDF in the group</h3>
          <p className="small">{without.length ? `${plural(without.length, 'paper')} of ${project.name} ${without.length === 1 ? 'has' : 'have'} no file shared in the group, as far as this computer knows.` : 'Every paper here has a file in the group, as far as this computer knows.'}</p>
          {without.length > 0 && <button type="button" className="btn btn-sm" onClick={() => onShare(without)}>Share their PDFs from my library…</button>}
        </section>
      </div>
    </Dialog>
  );
}

export const READING_EXPLAINED = 'When it is on, members may share PDFs they have through an institutional licence, or whose rights they do not know, with this project’s members for internal research reading only, after confirming that every member here is an authorized user under that licence. A publisher’s restriction is never shared this way; unpublished work and work under review only with the institution’s approval. These files are read inside the project only: not saved, exported or passed on to another project or group.';
export const READING_ON_TEXT = 'Turn this on only if everyone you let into this project is an authorized user under the licences of the papers shared this way. ResearchBase cannot read a licence: this rests on your choice and on each sharer’s confirmation.';
