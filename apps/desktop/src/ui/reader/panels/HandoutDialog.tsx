import { useEffect, useState } from 'react';
import { WhyNot } from '../../components/WhyNot';
import { handoutOf } from '@researchbase/domain/ai/pass3';
import { mayEdit, type GroupProject } from '@researchbase/domain/groupLibrary';
import { SHARED_PAGE_MAX, SHARED_TITLE_MAX } from '@researchbase/domain/groupShared';
import type { AiFragment, Nugget, OpenProblem } from '@researchbase/domain/types';
import { pageCalled, titleProblem } from '@researchbase/domain/wiki/links';
import { isRemote } from '../../../remote/remoteCore';
import { Dialog } from '../../components/Dialog';
import { Field } from '../../components/bits';
import { authorsShort } from '../../format';
import { useNav } from '../../nav';
import { Markdown } from '../../wiki/Markdown';
import { useReader } from '../context';

/**
 * The handout before it is saved (READ-PTHR-08, READ-PTHR-10): put together by the application, changed as the reader
 * likes. For a paper of one's own library it becomes a wiki page; for a group's paper a page of one of its projects,
 * because its quotations are the group's.
 */
export function HandoutDialog({ nuggets, problems, wording, onClose }: { nuggets: Nugget[]; problems: OpenProblem[]; wording: AiFragment[]; onClose: () => void }) {
  const r = useReader();
  const nav = useNav();
  const { work, group } = r.wv;
  const [start] = useState(() => handoutOf({ title: work.title, authors: work.authors.length ? authorsShort(work.authors) : '', year: work.year, ...(work.doi ? { doi: work.doi } : {}), workId: group ? null : work.id, nuggets, problems, wording }));
  const [title, setTitle] = useState(start.title);
  const [body, setBody] = useState(start.body);
  const [look, setLook] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [replace, setReplace] = useState(false);
  const [projects, setProjects] = useState<GroupProject[] | null>(null);
  const [projectId, setProjectId] = useState('');
  const core = isRemote(r.core) ? r.core : null;

  useEffect(() => {
    if (!core || !group) return undefined;
    let left = false;
    core.groupLibrary(group.workspaceId).then((view) => {
      if (left) return;
      const here = new Set(view.papers.find((p) => p.id === group.workId)?.places.map((p) => p.projectId));
      const mine = (view.directory?.projects ?? []).filter((p) => here.has(p.id) && mayEdit(p.role));
      setProjects(mine);
      setProjectId(mine[0]?.id ?? '');
    }, (e: unknown) => { if (!left) { setProjects([]); setProblem(e instanceof Error ? e.message : 'The group’s projects could not be read.'); } });
    return () => { left = true; };
  }, [core, group?.workspaceId, group?.workId]); // eslint-disable-line react-hooks/exhaustive-deps

  const own = { audience: { kind: 'private' } } as const;
  // One of this title, most often the handout as it was before: it can be written anew, and keeps what it said in its history.
  const there = group ? undefined : pageCalled(r.snap.wikiPages, own, title);
  const wrong = !group && title.trim() ? titleProblem(r.snap.wikiPages, there && replace ? { ...own, id: there.id } : own, title) : null;
  const tooLong = !!group && body.length > SHARED_PAGE_MAX;
  const save = async () => {
    setBusy(true);
    setProblem('');
    try {
      if (group) await core!.groupSharedChange(group.workspaceId, { do: 'write-page', projectId, workId: group.workId, title: title.trim().slice(0, SHARED_TITLE_MAX), text: body, handout: true });
      else {
        const pageId = there ? there.id : await r.core.saveWikiPage({ title: title.trim(), body, tags: ['handout'], parentId: null, audience: { kind: 'private' }, workspaceId: work.workspaceId });
        if (there) await r.core.changeWikiPage(pageId, { body, addTag: 'handout' });
        nav.open({ kind: 'wiki', pageId });
      }
      onClose();
    } catch (e) {
      // What was written stays here.
      setProblem(e instanceof Error ? e.message : 'The handout could not be saved.');
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Handout"
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <WhyNot when={!busy && (!title.trim() || !body.trim() || !!wrong || tooLong || (!!group && !projectId))} id="why-handoutdialog-78">{!title.trim() ? 'Give the page a title first.' : !body.trim() ? 'The page is empty.' : wrong ? 'Correct the title first.' : tooLong ? 'The page is too long to share.' : 'Choose the project to share it with.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!busy && (!title.trim() || !body.trim() || !!wrong || tooLong || (!!group && !projectId))) ? 'why-handoutdialog-78' : undefined} disabled={busy || !title.trim() || !body.trim() || !!wrong || tooLong || (!!group && !projectId)} onClick={() => void save()}>{group ? 'Share with the project' : there && replace ? 'Replace the page' : 'Save in my wiki'}</button>
        </>
      }
    >
      <div className="stack">
        <p className="small muted">{group ? 'Members of the project can read it with the paper. Your notes stay private.' : 'A private page on this computer. Nothing is sent to anyone.'}</p>
        {group && projects?.length === 0 && !problem && <p className="callout callout-warn small">You may not write pages in a project of this paper. You can copy the text.</p>}
        {group && (projects?.length ?? 0) > 1 && (
          <Field label="Project" htmlFor="ho-project">
            <select id="ho-project" className="select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>{projects!.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </Field>
        )}
        <Field label="Title" htmlFor="ho-title" hint={wrong ?? undefined}>
          <input id="ho-title" className="input" data-autofocus maxLength={group ? SHARED_TITLE_MAX : 300} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        {there && (
          <label className="check small"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace what the page “{there.title}” says. Its text until now stays in its history.</label>
        )}
        <div className="row">
          <label htmlFor="ho-text" className="grow strong small">Text</label>
          <button type="button" className="btn btn-sm" aria-pressed={look} onClick={() => setLook(!look)}>{look ? 'Edit' : 'Preview'}</button>
        </div>
        {look ? <Markdown source={body} /> : <textarea id="ho-text" className="textarea" rows={18} value={body} onChange={(e) => setBody(e.target.value)} />}
        {tooLong && <p className="callout callout-warn small">A shared page holds at most {SHARED_PAGE_MAX.toLocaleString()} characters; this has {body.length.toLocaleString()}.</p>}
        {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      </div>
    </Dialog>
  );
}
