import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Copy, FileText, FolderMinus, FolderPlus, Library as LibIcon, MessageSquare, Pencil, Trash2, Undo2, Users, X } from 'lucide-react';
import type { KeepScope } from '@researchbase/domain/groupKeeping';
import { mayEdit, mayShareFiles, type GroupFolder, type GroupLibraryChange, type GroupLibraryView, type GroupPaper, type GroupProject, type KeepSpace, type PaperKeep } from '@researchbase/domain/groupLibrary';
import type { GroupsView, GroupView } from '@researchbase/domain/groups';
import type { Id } from '@researchbase/domain/types';
import type { RemoteCore } from '../../remote/remoteCore';
import { useNav } from '../nav';
import { Empty, Pill, Segmented } from '../components/bits';
import { MenuButton, type MenuItem } from '../components/Menu';
import { WorkDetailsDialog } from '../dialogs/WorkDetailsDialog';
import { authorsShort, plural, RESIDENCY_LABEL, ResidencyIcon, ROLE_LABEL, yearLabel } from '../format';
import { GroupFilesDialog, type GroupFilesCore } from './GroupFilesDialog';
import { GroupGraph } from './GroupGraph';
import { GroupKeepDialog, type GroupKeepCore } from './GroupKeepDialog';
import { Confirm, groupLabel, NameDialog, PlaceDialog } from './GroupLibraryDialogs';
import { GroupTalkDialog, type GroupTalkCore } from './GroupTalk';
import { PdfSharingDialog, SharePdfsDialog, type PdfSharingCore } from './SharePdfsDialog';
import { whyNotPaper, whyPaper, whyPlace, type Why } from './whyKept';
import { WhyKeptDialog } from './WhyKeptDialog';

/** The calls these parts need, so tests can give their own. */
export type GroupLibraryCore = Pick<RemoteCore, 'groupLibrary' | 'groupLinks' | 'groupAddPapers' | 'groupCopyToLibrary' | 'groupChange' | 'groupExchange'> & GroupFilesCore & GroupTalkCore & GroupKeepCore & PdfSharingCore;

/** Where in a group's library the person is; `trash` is the whole group's. */
export interface GroupScope {
  workspaceId: Id;
  projectId: Id | null;
  folderId: Id | null;
  trash?: boolean;
}

export interface GroupLibraries {
  views: ReadonlyMap<Id, GroupLibraryView>;
  /** Once every open group was asked; one that could not be read is missing then. */
  done: boolean;
  reload: () => Promise<void>;
}

/**
 * The libraries of the groups open on this computer, read again when something in a group changed. They are asked for
 * only while the Library is shown, and never become part of the personal library's own list.
 */
export function useGroupLibraries(core: Pick<GroupLibraryCore, 'groupLibrary'> | null, groups: GroupsView | undefined): GroupLibraries {
  return useEachGroup(useMemo(() => core && ((id: Id) => core.groupLibrary(id)), [core]), groups);
}

/** How long a pause is, in terms of how long the last answer took, and at most. */
const REST = 3;
const REST_MAX_MS = 3_000;

/**
 * Reads something of each group open here, again when something in a group changed. One that cannot be read is left out;
 * `done` once all were asked. While records arrive every one of them is a change: one question is asked at a time, and
 * after it a pause in proportion to what it cost, so a large group leaves the core free for the rest (review M29-08).
 */
export function useEachGroup<T>(read: ((workspaceId: Id) => Promise<T>) | null, groups: GroupsView | undefined): { views: ReadonlyMap<Id, T>; done: boolean; reload: () => Promise<void> } {
  const [{ views, done }, setViews] = useState<{ views: ReadonlyMap<Id, T>; done: boolean }>({ views: new Map(), done: false });
  const now = useRef({ read, groups });
  now.current = { read, groups };
  const asked = useRef(0);
  const own = useRef<{ running: boolean; again: boolean; until: number; timer: ReturnType<typeof setTimeout> | undefined }>({ running: false, again: false, until: 0, timer: undefined });
  const reload = useCallback(async () => {
    const mine = ++asked.current;
    const { read: ask, groups: of } = now.current;
    const open = ask ? (of?.groups ?? []).filter((g) => g.state === 'open') : [];
    const all = await Promise.all(open.map((g) => ask!(g.workspaceId).then((v) => [g.workspaceId, v] as const, () => null)));
    // An answer overtaken by a later question is dropped: it may be older.
    if (mine === asked.current) setViews({ views: new Map(all.filter((x) => x !== null)), done: true });
  }, []);
  const follow = useCallback(() => {
    const s = own.current;
    if (s.running) { s.again = true; return; }
    clearTimeout(s.timer);
    const run = async () => {
      s.running = true;
      s.again = false;
      const from = performance.now();
      await reload();
      s.until = performance.now() + Math.min(REST_MAX_MS, (performance.now() - from) * REST);
      s.running = false;
      if (s.again) follow();
    };
    const wait = s.until - performance.now();
    if (wait <= 0) void run();
    else s.timer = setTimeout(() => void run(), wait);
  }, [reload]);
  useEffect(follow, [follow, read, groups]);
  useEffect(() => {
    const s = own.current;
    return () => { asked.current++; s.again = false; clearTimeout(s.timer); };
  }, []);
  return { views, done, reload };
}

/** A project's folders in order, each with its depth. A folder whose parent is gone stands at the top. */
export function folderRows(folders: readonly GroupFolder[], projectId: Id): { f: GroupFolder; depth: number }[] {
  const mine = folders.filter((f) => f.projectId === projectId).sort((a, b) => a.name.localeCompare(b.name));
  const ids = new Set(mine.map((f) => f.id));
  const out: { f: GroupFolder; depth: number }[] = [];
  const done = new Set<Id>();
  const walk = (f: GroupFolder, depth: number) => {
    if (done.has(f.id)) return;
    done.add(f.id);
    out.push({ f, depth });
    for (const c of mine) if (c.parentId === f.id) walk(c, depth + 1);
  };
  for (const f of mine) if (!f.parentId || !ids.has(f.parentId)) walk(f, 0);
  // Folders in a circle, which two people may have made at once, are shown as well.
  for (const f of mine) walk(f, 0);
  return out;
}

/** The folder and every folder below it. */
export function folderAndBelow(folders: readonly GroupFolder[], id: Id): Set<Id> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

export function papersIn(v: GroupLibraryView, s: GroupScope): GroupPaper[] {
  if (!s.projectId) return v.papers;
  const folders = s.folderId ? folderAndBelow(v.folders, s.folderId) : null;
  return v.papers.filter((p) => p.places.some((x) => x.projectId === s.projectId && (!folders || (x.folderId !== null && folders.has(x.folderId)))));
}

/** How many papers each project and each folder with those below it holds, counted in one pass. */
export function paperCounts(v: GroupLibraryView): ReadonlyMap<Id, number> {
  const parent = new Map(v.folders.map((f) => [f.id, f.parentId]));
  const out = new Map<Id, number>();
  for (const p of v.papers) {
    const at = new Set<Id>();
    for (const x of p.places) {
      at.add(x.projectId);
      for (let f = x.folderId; f && !at.has(f); f = parent.get(f) ?? null) at.add(f);
    }
    for (const id of at) out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}

/** The part of the Library's tree that shows the groups. */
export function GroupTree({ groups, views, scope, onScope }: { groups: readonly GroupView[]; views: GroupLibraries['views']; scope: GroupScope | null; onScope: (s: GroupScope) => void }) {
  const counts = useMemo(() => new Map([...views].map(([id, v]) => [id, paperCounts(v)])), [views]);
  const item = (s: GroupScope, label: string, icon: ReactNode, count: number, depth: number) => {
    const on = scope !== null && scope.workspaceId === s.workspaceId && scope.projectId === s.projectId && scope.folderId === s.folderId && !!scope.trash === !!s.trash;
    return (
      <button type="button" className={`tree-item ${on ? 'is-active' : ''}`} style={{ paddingLeft: 6 + depth * 14 }} aria-current={on ? 'true' : undefined} onClick={() => onScope(s)}>
        {icon}
        <span className="truncate">{label}</span>
        <span className="tree-count">{count}</span>
      </button>
    );
  };
  return (
    <>
      {groups.filter((g) => g.state === 'open').map((g) => {
        const v = views.get(g.workspaceId);
        const count = (id: Id) => counts.get(g.workspaceId)?.get(id) ?? 0;
        const at = (projectId: Id | null, folderId: Id | null = null): GroupScope => ({ workspaceId: g.workspaceId, projectId, folderId });
        return (
          <div key={g.workspaceId} role="group" aria-label={`Group ${groupLabel(g, groups)}`}>
            <div className="tree-group-label">{groupLabel(g, groups)} · group</div>
            {!v ? null : !v.directory ? (
              <div className="muted small" style={{ padding: '2px 8px' }}>Shown after the first exchange</div>
            ) : (
              <>
                {item(at(null), 'All of the group’s papers', <Users size={14} aria-hidden />, v.papers.length, 0)}
                {v.directory.projects.map((p) => (
                  <div key={p.id}>
                    {item(at(p.id), p.name, <LibIcon size={12} aria-hidden />, count(p.id), 1)}
                    {folderRows(v.folders, p.id).map(({ f, depth }) => (
                      <div key={f.id}>{item(at(p.id, f.id), f.name, <span style={{ width: 12 }} />, count(f.id), depth + 2)}</div>
                    ))}
                  </div>
                ))}
                {v.trash.length > 0 && item({ ...at(null), trash: true }, 'Trash of the group', <Trash2 size={14} aria-hidden />, v.trash.length, 0)}
              </>
            )}
          </div>
        );
      })}
    </>
  );
}

/** Rows shown at first, and added at a time. */
const STEP = 300;
type Asking = { kind: 'edit' | 'files' | 'talk'; paper: GroupPaper } | { kind: 'pdfs'; papers: GroupPaper[] } | { kind: 'pdf-sharing' } | { kind: 'rename-folder'; folderId: Id; seen: string } | { kind: 'project-talk'; project: GroupProject } | { kind: 'keep'; scopes: KeepScope[]; about: string; now: PaperKeep | null; below?: boolean; space?: KeepSpace | undefined } | { kind: 'why'; why: Why; then?: Asking } | { kind: 'file' | 'trash' | 'new-folder' | 'move-folder' | 'delete-folder' };

/** One group's papers, with what this member's role allows. The server decides each change again. */
export function GroupPapers({ core, group, view, scope, onScope, reload }: {
  core: GroupLibraryCore; group: GroupView; view: GroupLibraryView; scope: GroupScope; onScope: (s: GroupScope) => void; reload: () => Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [as, setAs] = useState<'papers' | 'graph' | 'list'>('papers');
  const [shown, setShown] = useState(STEP);
  const [selected, setSelected] = useState<ReadonlySet<Id>>(new Set());
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; problem: boolean } | null>(null);
  const projects = view.directory?.projects ?? [];
  const project = scope.projectId ? projects.find((p) => p.id === scope.projectId) ?? null : null;
  const folder = scope.folderId ? view.folders.find((f) => f.id === scope.folderId) ?? null : null;
  // A project or folder that is gone since: what is above it is shown.
  const gone = (scope.projectId !== null && !project) || (scope.folderId !== null && !folder);
  const projectId = project?.id ?? null;
  useEffect(() => {
    if (gone) onScope({ workspaceId: scope.workspaceId, projectId, folderId: null });
  }, [gone, onScope, projectId, scope.workspaceId]);
  useEffect(() => {
    setShown(STEP);
    setSelected(new Set());
    setMessage(null);
  }, [scope.workspaceId, scope.projectId, scope.folderId, scope.trash]);

  const words = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const place = useMemo(() => papersIn(view, scope), [view, scope]);
  const rows = useMemo(
    () =>
      place
        .filter((p) => {
          const text = `${p.title} ${p.authors.map((a) => `${a.given} ${a.family}`).join(' ')} ${p.year ?? ''} ${p.venue} ${p.citationKey} ${p.doi ?? ''} ${p.arxiv ?? ''}`.toLowerCase();
          return words.every((w) => text.includes(w));
        })
        .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)),
    [place, words],
  );
  const chosen = rows.filter((p) => selected.has(p.id));
  const one = chosen.length === 1 ? chosen[0]! : null;
  const names = new Map(projects.map((p) => [p.id, p.name]));
  const editable = new Set(projects.filter((p) => mayEdit(p.role)).map((p) => p.id));
  const here = projectId !== null && editable.has(projectId);

  /** Runs a command and shows what came of it; `done` is called when it worked. */
  const run = async (f: () => Promise<string | null>, done?: () => void) => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await f();
      done?.();
      if (text) setMessage({ text, problem: false });
    } catch (e) {
      setMessage({ text: e instanceof Error && e.message ? e.message : 'That did not work.', problem: true });
    } finally {
      await reload();
      setBusy(false);
    }
  };
  const change = (c: GroupLibraryChange) => core.groupChange(group.workspaceId, c);
  /** One change, or the same for each paper chosen. */
  const make = (cs: GroupLibraryChange | GroupLibraryChange[], done?: () => void) =>
    void run(async () => {
      for (const c of [cs].flat()) await change(c);
      return null;
    }, done);
  const close = () => { setAsking(null); setMessage(null); };
  const unselect = () => setSelected(new Set());
  const copyToLibrary = () =>
    void run(async () => {
      const n = await core.groupCopyToLibrary(group.workspaceId, chosen.map((p) => p.id));
      return `${plural(n.added, 'paper')} copied to your library${n.already ? `; ${n.already} already there` : ''}.`;
    }, unselect);

  const folderItems: MenuItem[] = [
    { label: folder ? 'New folder in this one…' : 'New folder…', onSelect: () => setAsking({ kind: 'new-folder' }) },
    ...(folder
      ? [
          { label: 'Rename this folder…', onSelect: () => setAsking({ kind: 'rename-folder', folderId: folder.id, seen: folder.name }) },
          { label: 'Move this folder…', onSelect: () => setAsking({ kind: 'move-folder' }) },
          { label: 'Delete this folder…', danger: true, onSelect: () => setAsking({ kind: 'delete-folder' }) },
        ]
      : []),
  ];
  // What this computer keeps of the place shown (ADR 0024).
  const keeping = view.keeping;
  const inFolder = folder ? keeping?.folders[folder.id] : undefined;
  const keptHere = scope.trash ? undefined : (inFolder ?? (project ? keeping?.projects[project.id] : keeping?.group));
  const keepPlace = (): Asking => folder
    ? { kind: 'keep', scopes: [{ kind: 'collection', collectionId: folder.id, includeDescendants: true }], about: `the folder “${folder.name}”`, now: keptHere ?? null, below: inFolder?.below ?? true, space: view.keeping?.space?.folders[folder.id] }
    : project ? { kind: 'keep', scopes: [{ kind: 'project', projectId: project.id }], about: `the project “${project.name}”`, now: keptHere ?? null, space: view.keeping?.space?.projects[project.id] }
      : { kind: 'keep', scopes: [{ kind: 'workspace', workspaceId: group.workspaceId }], about: `the group “${group.name}”`, now: keptHere ?? null, space: view.keeping?.space?.group };
  const within = scope.folderId ? folderAndBelow(view.folders, scope.folderId) : null;
  const left = scope.trash ? [] : (keeping?.excluded ?? []).filter((x) => !scope.projectId || x.places.some((p) => p.projectId === scope.projectId && (!within || (p.folderId !== null && within.has(p.folderId)))));
  const leftAlone = left.filter((x) => x.own);
  const include = () => void run(async () => {
    for (const x of leftAlone) await core.groupKeep(group.workspaceId, { kind: 'paper', workId: x.id }, null);
    return 'They are listed again once the group’s server has answered.';
  });
  const title = scope.trash ? 'Trash of the group' : folder ? `${project?.name} › ${folder.name}` : (project?.name ?? group.name);
  const dialog = { problem: message?.problem ? message.text : null, busy, onClose: close };
  const said = asking ? '' : (message?.text ?? '');

  return (
    <div className="lib-center">
      <div className="lib-toolbar">
        <h1 style={{ fontSize: 15, marginRight: 6 }}>{title}</h1>
        <span className="muted small">{plural(scope.trash ? view.trash.length : rows.length, 'paper')}</span>
        {title !== group.name && <Pill tone="accent" icon={<Users size={11} aria-hidden />}>{group.name}</Pill>}
        {project && (
          <span className="muted small">
            {project.visibility === 'group' ? 'Seen by everyone in the group' : project.visibility === 'selected' ? 'Seen by selected members' : 'Seen by its owner only'} · you: {ROLE_LABEL[project.role]}
          </span>
        )}
        <span className="spacer" />
        {!scope.trash && <Segmented label="Show as" value={as} onChange={setAs} options={[{ value: 'papers', label: 'Papers' }, { value: 'graph', label: 'Graph' }, { value: 'list', label: 'Graph as a list' }]} />}
        {!scope.trash && <input className="input input-search" type="search" placeholder="Search this group’s papers" aria-label="Search this group’s papers" value={query} onChange={(e) => setQuery(e.target.value)} style={{ width: 240 }} />}
        {project && !scope.trash && <button type="button" className="btn btn-sm" onClick={() => setAsking({ kind: 'project-talk', project })}><MessageSquare size={13} aria-hidden /> Pages, ideas and reading group…</button>}
        {project && !scope.trash && <button type="button" className="btn btn-sm" onClick={() => setAsking({ kind: 'pdf-sharing' })}><FileText size={13} aria-hidden /> PDF sharing…</button>}
        {keptHere && <button type="button" className="btn btn-sm" onClick={() => setAsking(keepPlace())}><ResidencyIcon r={keptHere.residency} /> Keep here: {RESIDENCY_LABEL[keptHere.residency]}…</button>}
        {keptHere && (folder || project) && (
          <button type="button" className="btn btn-sm btn-ghost" aria-label={`Why? ${folder ? `The folder “${folder.name}”` : `The project “${project?.name ?? ''}”`}`} onClick={() => { const k = keepPlace(); if (k.kind === 'keep') setAsking({ kind: 'why', why: whyPlace(keptHere, k.about, view, project?.id ?? null), then: k }); }}>Why?</button>
        )}
        {here && !scope.trash && (
          <MenuButton label="Folder" items={folderItems} className="btn btn-sm">
            <FolderPlus size={13} aria-hidden /> Folder <ChevronDown size={12} aria-hidden />
          </MenuButton>
        )}
      </div>
      <div className="small" role="status" style={{ padding: said ? '4px 10px' : 0 }}>{said}</div>
      {left.length > 0 && (
        <div className="small row-wrap" style={{ padding: '4px 10px' }}>
          <span>{plural(left.length, 'paper')} {left.length === 1 ? 'is' : 'are'} excluded on this computer and not listed.{leftAlone.length < left.length && ` ${leftAlone.length ? 'Some are' : left.length === 1 ? 'It is' : 'They are'} excluded with the project, folder or group: choose another setting there.`}</span>
          <button type="button" className="btn btn-sm btn-ghost" aria-label={`Why? ${left.length === 1 ? 'The excluded paper' : `The ${left.length} excluded papers`}`} onClick={() => setAsking({ kind: 'why', why: whyNotPaper(left, view) })}>Why?</button>
          {leftAlone.length > 0 && <button type="button" className="btn btn-sm" disabled={busy} onClick={include}>Include {leftAlone.length === 1 ? 'one paper' : plural(leftAlone.length, 'paper')} again</button>}
        </div>
      )}
      {scope.trash ? (
        <GroupTrash view={view} busy={busy} onRestore={(workId) => void run(async () => { await change({ do: 'restore', workId }); return 'Restored for everyone.'; })} />
      ) : rows.length === 0 ? (
        <Empty title={query ? 'No papers match' : left.length ? 'No papers are kept here' : 'No papers here yet'} icon={<LibIcon size={28} />} actions={query ? <button type="button" className="btn" onClick={() => setQuery('')}>Clear the search</button> : <HowSharing />}>
          {query ? 'Try fewer words.' : 'Select papers in your own library and choose “Share with a group”. Only their bibliographic details are copied.'}
        </Empty>
      ) : as !== 'papers' ? (
        <GroupGraph core={core} view={view} all={place} shown={rows} as={as} selected={selected} onSelect={setSelected} onOpen={(paper) => setAsking({ kind: 'files', paper })} />
      ) : (
        <div className="table-wrap" style={{ flex: 1 }}>
          <table className="table lib-table" aria-label="The group’s papers">
            <thead>
              <tr>
                <th style={{ width: 28 }}>
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    checked={chosen.length === rows.length}
                    ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < rows.length; }}
                    onChange={(e) => setSelected(new Set(e.target.checked ? rows.map((p) => p.id) : []))}
                  />
                </th>
                <th>Title</th><th>Authors</th><th>Year</th><th>Venue</th><th>Key</th><th>Projects</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, shown).map((p) => (
                <tr key={p.id} className={selected.has(p.id) ? 'is-selected' : ''}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${p.title || 'Untitled paper'}`}
                      checked={selected.has(p.id)}
                      onChange={() => {
                        const n = new Set(selected);
                        if (!n.delete(p.id)) n.add(p.id);
                        setSelected(n);
                      }}
                    />
                  </td>
                  <td className="title-cell">
                    {p.title || 'Untitled paper'} {p.unsent && <Pill tone="warn" title="Changed here; the server does not have it yet">Not sent yet</Pill>}
                    {p.keep && (p.keep.own !== null || (keptHere && p.keep.residency !== keptHere.residency)) && <> <Pill tone="muted" title={p.keep.because}>{RESIDENCY_LABEL[p.keep.residency]}</Pill></>}
                  </td>
                  <td>{authorsShort(p.authors)}</td>
                  <td>{yearLabel(p.year)}</td>
                  <td>{p.venue}</td>
                  <td className="mono small">{p.citationKey}</td>
                  <td className="small">{p.places.map((x) => names.get(x.projectId)).filter(Boolean).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > shown && (
            <div style={{ padding: 8 }}>
              <button type="button" className="btn btn-sm" onClick={() => setShown(shown + STEP)}>Show more ({rows.length - shown} left)</button>
            </div>
          )}
        </div>
      )}
      {chosen.length > 0 && !scope.trash && (
        <div className="selection-bar" role="toolbar" aria-label="Selection actions">
          <strong className="small">{chosen.length} selected</strong>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={copyToLibrary}><Copy size={13} aria-hidden /> Copy to my library</button>
          {one && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAsking({ kind: 'talk', paper: one })}><MessageSquare size={13} aria-hidden /> Notes and discussion…</button>}
          {one && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAsking({ kind: 'files', paper: one })}><FileText size={13} aria-hidden /> Files…</button>}
          {project && mayShareFiles(project.role) && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAsking({ kind: 'pdfs', papers: chosen })}><FileText size={13} aria-hidden /> Share their PDFs…</button>}
          {keeping && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAsking({ kind: 'keep', scopes: chosen.map((p) => ({ kind: 'paper', workId: p.id })), about: one ? `“${one.title || 'Untitled paper'}”` : plural(chosen.length, 'paper'), now: one?.keep ?? null })}>Keep on this computer…</button>}
          {keeping && one && (
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAsking({ kind: 'why', why: whyPaper(one, view), then: { kind: 'keep', scopes: [{ kind: 'paper', workId: one.id }], about: `“${one.title || 'Untitled paper'}”`, now: one.keep ?? null } })}>Why is it here?</button>
          )}
          {one && one.places.some((x) => editable.has(x.projectId)) && (
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAsking({ kind: 'edit', paper: one })}><Pencil size={13} aria-hidden /> Edit details</button>
          )}
          {editable.size > 0 && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setAsking({ kind: 'file' })}><FolderPlus size={13} aria-hidden /> File in…</button>}
          {here && chosen.every((p) => p.places.length > 1) && (
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => make(chosen.map((p) => ({ do: 'take-out', workId: p.id, projectId: projectId! })), unselect)}>
              <FolderMinus size={13} aria-hidden /> Take out of this project
            </button>
          )}
          {chosen.every((p) => p.places.every((x) => editable.has(x.projectId))) && (
            <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setAsking({ kind: 'trash' })}><Trash2 size={13} aria-hidden /> Delete for everyone…</button>
          )}
          <span className="spacer" />
          <button type="button" className="icon-btn" aria-label="Clear selection" onClick={unselect}><X size={14} /></button>
        </div>
      )}

      {asking?.kind === 'edit' && (
        <WorkDetailsDialog
          work={asking.paper}
          note="The change is sent to everyone who can see this paper."
          onClose={close}
          save={async (patch, seen) => {
            try {
              await change({ do: 'edit', workId: asking.paper.id, patch, seen });
            } finally {
              await reload();
            }
          }}
        />
      )}
      {asking?.kind === 'talk' && <GroupTalkDialog core={core} group={group} view={view} about={{ paper: asking.paper }} onClose={close} />}
      {/* Also when the project goes meanwhile: what is being written there is not lost with it (review M27-07). */}
      {asking?.kind === 'project-talk' && <GroupTalkDialog core={core} group={group} view={view} about={{ project: asking.project }} onClose={close} />}
      {asking?.kind === 'keep' && (
        <GroupKeepDialog
          core={core} workspaceId={group.workspaceId} scopes={asking.scopes} about={asking.about} now={asking.now} space={asking.space} {...(asking.below === undefined ? {} : { below: asking.below })} onClose={close}
          onDone={(text) => { setAsking(null); unselect(); setMessage({ text, problem: false }); void reload(); }}
        />
      )}
      {asking?.kind === 'why' && <WhyKeptDialog why={asking.why} onChange={asking.then ? () => setAsking(asking.then!) : undefined} onClose={close} />}
      {asking?.kind === 'files' && <GroupFilesDialog core={core} group={group} view={view} paper={asking.paper} onClose={close} />}
      {asking?.kind === 'pdfs' && project && <SharePdfsDialog core={core} group={group} project={project} people={view.directory?.people ?? []} papers={asking.papers} onClose={() => { close(); unselect(); void reload(); }} />}
      {asking?.kind === 'pdf-sharing' && project && (
        <PdfSharingDialog core={core} group={group} project={project} people={view.directory?.people ?? []} papers={place.filter((p) => p.places.some((x) => x.projectId === project.id))} onChanged={reload} onClose={close}
          onShare={(papers) => setAsking({ kind: 'pdfs', papers })} />
      )}
      {asking?.kind === 'file' && (
        <PlaceDialog {...dialog} title={`File ${plural(chosen.length, 'paper')}`} action="File here" view={view} start={projectId} onChoose={(p, f) => make({ do: 'file', workIds: chosen.map((x) => x.id), projectId: p, folderId: f }, close)}>
          <p className="small muted">A paper has one place in each project. Filed in another project, it stays where it is as well, and that project’s members can see it.</p>
        </PlaceDialog>
      )}
      {asking?.kind === 'move-folder' && folder && (
        <PlaceDialog {...dialog} title={`Move ${folder.name}`} action="Move here" view={view} only={folder.projectId} without={folderAndBelow(view.folders, folder.id)} start={folder.projectId} onChoose={(_p, f) => make({ do: 'move-folder', folderId: folder.id, parentId: f }, close)} />
      )}
      {asking?.kind === 'new-folder' && project && (
        <NameDialog {...dialog} title="New folder" action="Create" start="" onName={(name) => make({ do: 'create-folder', projectId: project.id, parentId: folder?.id ?? null, name }, close)} />
      )}
      {asking?.kind === 'rename-folder' && (
        <NameDialog {...dialog} title="Rename folder" action="Rename" start={asking.seen} onName={(name) => make({ do: 'rename-folder', folderId: asking.folderId, name, seen: asking.seen }, close)} />
      )}
      {asking?.kind === 'trash' && (
        <Confirm {...dialog} title={`Delete ${plural(chosen.length, 'paper')} for everyone?`} action="Delete for everyone" onYes={() => make(chosen.map((p) => ({ do: 'trash', workId: p.id })), () => { close(); unselect(); })}>
          They leave every project of the group they are in, for all its members. They can be restored from the group’s Trash. Copies in anyone’s own library are not touched.
        </Confirm>
      )}
      {asking?.kind === 'delete-folder' && folder && (
        <Confirm {...dialog} title={`Delete ${folder.name}?`} action="Delete folder" onYes={() => make({ do: 'delete-folder', folderId: folder.id }, () => { close(); onScope({ ...scope, folderId: folder.parentId }); })}>
          The folder and those in it are deleted for everyone in the project. Their papers stay in the project, filed in the folder above.
        </Confirm>
      )}
    </div>
  );
}

/** Where a group shows nothing yet. */
function HowSharing() {
  const nav = useNav();
  return <button type="button" className="btn" onClick={() => nav.goArea('help', { topic: 'group' })}>How sharing works</button>;
}

function GroupTrash({ view, busy, onRestore }: { view: GroupLibraryView; busy: boolean; onRestore: (workId: Id) => void }) {
  if (view.trash.length === 0) return <Empty title="The group’s Trash is empty" icon={<Trash2 size={26} />} actions={<HowSharing />}>Papers that were deleted for the whole group appear here and can be restored.</Empty>;
  return (
    <div className="table-wrap" style={{ flex: 1 }}>
      <table className="table" aria-label="Trash of the group">
        <thead><tr><th>Title</th><th /></tr></thead>
        <tbody>
          {view.trash.map((t) => (
            <tr key={t.id}>
              <td className="title-cell">{t.title || 'Untitled paper'}</td>
              <td>
                {t.canRestore && (
                  <button type="button" className="btn btn-sm" aria-label={`Restore ${t.title || 'Untitled paper'} for everyone`} disabled={busy} onClick={() => onRestore(t.id)}>
                    <Undo2 size={13} aria-hidden /> Restore for everyone
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
