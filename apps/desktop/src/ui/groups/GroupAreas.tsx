import { useMemo, useState, type ReactNode } from 'react';
import { BookOpen, Library as LibIcon, MessageSquare, Users } from 'lucide-react';
import { mayEdit, type GroupLibraryView, type GroupProject } from '@researchbase/domain/groupLibrary';
import type { GroupView } from '@researchbase/domain/groups';
import type { SharedOverview, SharedSession, SharedWord } from '@researchbase/domain/groupShared';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { useSnap } from '../core';
import { useNav } from '../nav';
import { Empty, Pill } from '../components/bits';
import { plural, relTime, shortDate, STATUS_LABEL } from '../format';
import { Confirm, groupLabel } from './GroupLibraryDialogs';
import { paperCounts, useEachGroup, useGroupLibraries } from './GroupLibrary';
import { groupStatus } from './GroupsPanel';
import { GroupTalkDialog, type GroupTalkCore, type TalkAbout } from './GroupTalk';
import '../dialogs/dialogs.css';

export type GroupAreasCore = Pick<RemoteCore, 'groupLibrary' | 'groupOverview' | 'groupLetPaperGo'> & GroupTalkCore;
interface Here { group: GroupView; view: GroupLibraryView; projects: GroupProject[]; said: SharedOverview; open: (about: TalkAbout) => void }

const list = { listStyle: 'none', margin: 0, padding: 0 } as const;
const WROTE: Record<SharedWord['kind'], string> = { 'shared-annotation': 'shared a note', discussion: 'started a discussion', page: 'wrote a page', comment: 'commented' };
const paperOf = (v: GroupLibraryView, id: Id | null) => (id ? v.papers.find((p) => p.id === id) : undefined);
const titleOf = (p: { title: string } | undefined) => (p ? p.title || 'Untitled paper' : 'a paper that is no longer here');
const nameOf = (v: GroupLibraryView, id: Id) => (id === v.memberId ? 'You' : v.directory?.people.find((p) => p.id === id)?.name ?? 'Someone who left the group');

/** The frame of both areas: each group joined on this computer, or why nothing of it can be shown. */
function Area({ core, title, lead, after, children }: { core: GroupAreasCore; title: string; lead: string; after?: ReactNode; children: (h: Here) => ReactNode }) {
  const snap = useSnap();
  const nav = useNav();
  const groups = snap.groups?.groups ?? [];
  const libraries = useGroupLibraries(core, snap.groups);
  const said = useEachGroup(useMemo(() => (id: Id) => core.groupOverview(id), [core]), snap.groups);
  const [talk, setTalk] = useState<{ workspaceId: Id; about: TalkAbout } | null>(null);
  const toGroups = <button type="button" className="btn btn-sm" onClick={() => nav.goArea('sync')}>Sync and storage</button>;
  const body = (g: GroupView): ReactNode => {
    if (g.state !== 'open') return <div className="row-wrap small"><span>{groupStatus(g)}</span>{toGroups}</div>;
    const [view, words] = [libraries.views.get(g.workspaceId), said.views.get(g.workspaceId)];
    if (!view || !words) return <p className="small" role="status">{libraries.done && said.done ? 'This group’s copy could not be read. Start ResearchBase again; if this stays, remove the group from this computer and add it again.' : 'Reading…'}</p>;
    if (!view.directory) return <div className="row-wrap small"><span>Shown after the first exchange with the group’s server.</span>{toGroups}</div>;
    if (!view.directory.projects.length) return <p className="small muted">You see no project of this group yet.</p>;
    return children({ group: g, view, projects: view.directory.projects, said: words, open: (about) => setTalk({ workspaceId: g.workspaceId, about }) });
  };
  const at = talk && groups.find((g) => g.workspaceId === talk.workspaceId && g.state === 'open');
  const talkView = talk && libraries.views.get(talk.workspaceId);
  return (
    <div className="page">
      <div className="page-header"><h1>{title}</h1></div>
      <div className="page-body" style={{ maxWidth: 1080 }}>
        {groups.length === 0 ? (
          <Empty title="You are in no group on this computer" icon={<Users size={26} />} actions={<button type="button" className="btn btn-primary" onClick={() => nav.goArea('sync')}>Join or create a group</button>}>
            {lead} Your personal library works fully without a group.
          </Empty>
        ) : (
          <div className="stack-lg">
            {groups.map((g) => {
              const label = groupLabel(g, groups);
              return <section key={g.workspaceId} className="stack" aria-label={label}><h2>{label}</h2>{body(g)}</section>;
            })}
          </div>
        )}
        {after}
      </div>
      {talk && at && talkView && <GroupTalkDialog core={core} group={at} view={talkView} about={talk.about} onClose={() => setTalk(null)} />}
    </div>
  );
}

/** Shared with me: the projects this member sees in each group, and what the others wrote last (REQ-SHR-03, REQ-SHR-06). */
export function GroupSharedArea({ core }: { core: GroupAreasCore }) {
  return (
    <Area core={core} title="Shared with me" lead="Papers, files, notes and discussions that members share with you appear here." after={<ReadHere core={core} />}>
      {(h) => <Shared {...h} />}
    </Area>
  );
}

/**
 * The papers of groups this person read with notes of their own (B-08, review M29-05), also when the file is no longer
 * shared or the group is not on this computer: the notes are theirs, and here is the way to them.
 */
function ReadHere({ core }: { core: GroupAreasCore }) {
  const papers = useSnap().groupPapers ?? [];
  const nav = useNav();
  const [sure, setSure] = useState<{ id: Id; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const go = async (id: Id) => {
    setBusy(true);
    setProblem(null);
    try {
      setNote((await core.groupLetPaperGo(id)) ? 'Your words are notes on the paper in your library now.' : 'Removed. You had written nothing about it.');
      setSure(null);
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'That did not work.');
    }
    setBusy(false);
  };
  if (!papers.length && !note) return null;
  return (
    <section className="stack" aria-labelledby="read-here" style={{ marginTop: 24 }}>
      <h2 id="read-here">Papers of groups you read here</h2>
      <p className="small muted">Your highlights, notes and progress on them are private and stay on this computer.</p>
      <p className="small" role="status">{note}</p>
      <ul aria-label="Papers of groups you read here" style={list}>
        {papers.map(({ work, reader, group }) => (
          <li key={work.id} className="home-row">
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="title">{work.title || 'Untitled paper'}</div>
              <div className="small muted">{[group?.name, reader && STATUS_LABEL[reader.status], !group?.usable && 'its file cannot be opened now; your notes can'].filter(Boolean).join(' · ')}</div>
            </div>
            <button type="button" className="btn btn-sm" aria-label={`Open ${work.title || 'Untitled paper'}`} onClick={() => nav.openPaper(work.id)}><BookOpen size={13} aria-hidden /> Open</button>
            <button type="button" className="btn btn-sm btn-ghost" aria-label={`Keep only my words: ${work.title || 'Untitled paper'}`} onClick={() => setSure({ id: work.id, title: work.title || 'Untitled paper' })}>Keep only my words…</button>
          </li>
        ))}
      </ul>
      {sure && (
        <Confirm title={`Keep only your words about “${sure.title}”?`} action="Keep only my words" busy={busy} problem={problem} onClose={() => { setSure(null); setProblem(null); }} onYes={() => void go(sure.id)}>
          What you wrote moves to your library, as notes on the paper. Quotations, highlighted places and reading progress are deleted, and cannot be brought back. The group is not changed.
        </Confirm>
      )}
    </section>
  );
}

function Shared({ group, view, projects, said, open }: Here) {
  const nav = useNav();
  const counts = useMemo(() => paperCounts(view), [view]);
  const named = (id: Id) => projects.find((p) => p.id === id);
  const about = (w: SharedWord): TalkAbout | null => {
    const paper = paperOf(view, w.workId);
    const project = named(w.projectId);
    if (paper) return { paper: { id: paper.id, title: paper.title } };
    return project && !w.workId ? { project } : null;
  };
  return (
    <div className="stack">
      <ul aria-label="Projects" style={list}>
        {projects.map((p) => (
          <li key={p.id} className="home-row">
            <div className="grow">
              <div className="title">{p.name}</div>
              <div className="small muted">{plural(counts.get(p.id) ?? 0, 'paper')} · {p.visibility === 'group' ? 'seen by everyone in the group' : p.visibility === 'selected' ? 'seen by selected members' : 'seen by its owner only'}</div>
            </div>
            <button type="button" className="btn btn-sm" aria-label={`Open in the Library: ${p.name}`} onClick={() => nav.goArea('library', { group: group.workspaceId, project: p.id })}><LibIcon size={13} aria-hidden /> Open in the Library</button>
          </li>
        ))}
      </ul>
      <h3>What others wrote last</h3>
      {said.partial && <p className="small">Some of what the group wrote is not kept on this computer, so it is not listed here. Open the paper, or the pages and reading group of its project, in the Library to see it.</p>}
      {said.words.length === 0 ? <p className="small muted">Nothing yet. Notes, discussions, pages and comments of the other members appear here.</p> : (
        <ul aria-label="What others wrote last" style={list}>
          {said.words.map((w) => {
            const to = about(w);
            return (
              <li key={w.id} className="home-row">
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="truncate">{w.words || 'Without words'}</div>
                  <div className="small muted">
                    {nameOf(view, w.authorId)} {WROTE[w.kind]} <span title={w.createdAt}>{relTime(w.createdAt)}</span>
                    {w.workId && ` on “${titleOf(paperOf(view, w.workId))}”`} · {named(w.projectId)?.name ?? 'a project'}
                    {w.lost && <> <Pill tone="warn">Not on the server</Pill> The server was restored from a backup that lacks it; only its author can send it again.</>}
                  </div>
                </div>
                {to && <button type="button" className="btn btn-sm" aria-label={`Open: ${w.words.slice(0, 80) || WROTE[w.kind]}`} onClick={() => open(to)}><MessageSquare size={13} aria-hidden /> Open</button>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Reading group: the sessions of every project, the next ones first, and the archive (REQ-IDEA-05). */
export function GroupReadingArea({ core }: { core: GroupAreasCore }) {
  return (
    <Area core={core} title="Reading group" lead="Reading sessions with their handouts and questions belong to a group.">
      {(h) => <Sessions {...h} />}
    </Area>
  );
}

/** Today as the sessions write it: a day on this computer's calendar, without a time. */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function Sessions({ view, projects, said, open }: Here) {
  const now = today();
  const offered = said.partial ? projects : projects.filter((p) => mayEdit(p.role));
  const next = said.sessions.filter((s) => !s.archived && s.date >= now);
  const past = said.sessions.filter((s) => s.archived || s.date < now).reverse();
  const row = (s: SharedSession, ahead: boolean) => {
    const project = projects.find((p) => p.id === s.projectId);
    const presents = s.presenterId && nameOf(view, s.presenterId);
    return (
      <li key={s.id} className="home-row">
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="title">{shortDate(s.date)}: {titleOf(paperOf(view, s.workId))}</div>
          <div className="small muted">
            {[project?.name ?? 'a project', presents && (presents === 'You' ? 'you present' : `${presents} presents`), s.questions.length > 0 && plural(s.questions.length, 'question'), !ahead && !s.archived && 'not marked as over'].filter(Boolean).join(' · ')}
          </div>
          {ahead && s.questions.length > 0 && <ul className="small" aria-label="Questions to discuss" style={{ margin: 0 }}>{s.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>}
        </div>
        {project && <button type="button" className="btn btn-sm" aria-label={`Open the reading session of ${shortDate(s.date)} in ${project.name}`} onClick={() => open({ project, item: s.id })}><BookOpen size={13} aria-hidden /> Open</button>}
      </li>
    );
  };
  return (
    <div className="stack">
      <h3>Next sessions</h3>
      {next.length ? <ul aria-label="Next sessions" style={list}>{next.map((s) => row(s, true))}</ul> : !said.partial && <p className="small muted">None is planned.</p>}
      {said.partial && <p className="small">Some of what the group wrote is not kept on this computer, so sessions may be missing here. Open a project’s pages and reading group to see all of its sessions.</p>}
      {past.length > 0 && <details><summary>Earlier sessions ({past.length})</summary><ul aria-label="Earlier sessions" style={list}>{past.map((s) => row(s, false))}</ul></details>}
      {offered.length > 0 && <div className="row-wrap">
        <span className="small muted">{said.partial ? 'Pages, ideas and reading group of:' : 'Plan a session, write a handout or discuss in:'}</span>
        {offered.map((p) => <button key={p.id} type="button" className="btn btn-sm" onClick={() => open({ project: p })}>{p.name}…</button>)}
      </div>}
    </div>
  );
}
