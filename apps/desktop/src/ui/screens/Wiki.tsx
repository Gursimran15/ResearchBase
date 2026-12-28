import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from 'react';
import { WhyNot } from '../components/WhyNot';
import { cleanForPrint, textPrintHtml } from '../reader/print';
import { desktopBridge } from '../../remote/bridge';
import { ChevronDown, ChevronRight, Download, Eye, FilePlus2, FileText, Link2, Lock, Maximize2, Minimize2, Plus, Share2, Trash2, Users } from 'lucide-react';
import type { AnnotationAudience, Id, WikiPage } from '@researchbase/domain/types';
import { backlinks, findPageByTitle, linkMention, pageIn, pagesAbove, pageTree, renameLinks, titleProblem, unlinkedMentions } from '@researchbase/domain/wiki/links';
import { portablePage, type PaperPart } from '@researchbase/domain/wiki/portable';
import type { WikiPageChange } from '@researchbase/domain/client';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { saveTextFile } from '../dialogs/common';
import { Dialog } from '../components/Dialog';
import { SidePanel } from '../components/Splitter';
import { Empty, Field, Pill, SectionTitle, Segmented } from '../components/bits';
import { namesOf } from '@researchbase/domain/biblio/fields';
import { authorsShort, memberName, paperHere, relTime, yearLabel } from '../format';
import { useDraft } from '../reader/useDraft';
import { Markdown } from '../wiki/Markdown';
import '../wiki/wiki.css';
import { GeneratedPageView, generatedPageId, pageOfId } from '../wiki/GeneratedPage';
import { keys } from '../platformKeys';
import { commandKey } from '../shell/shortcuts';
import { SYSTEM } from '../system';

const command = commandKey(SYSTEM);

type PageX = WikiPage & { _pending?: boolean };
type ViewMode = 'source' | 'preview' | 'split';

function audienceLabel(projects: { id: Id; name: string }[], a: AnnotationAudience): string {
  return a.kind === 'private' ? 'Private · this computer' : `Shared with ${projects.find((p) => p.id === a.projectId)?.name ?? 'a project'}`;
}

export function WikiScreen({ tabKey, pageId, params }: { tabKey: string; pageId?: Id; params?: Record<string, string> }) {
  const snap = useSnap();
  const nav = useNav();
  const [search, setSearch] = useState('');
  // The field follows the keys; what it finds in a large wiki may come a moment later.
  const wanted = useDeferredValue(search);
  const [tag, setTag] = useState('');
  const [newPage, setNewPage] = useState<{ title: string; audience: AnnotationAudience } | null>(params?.new === '1' ? { title: '', audience: { kind: 'private' } } : null);
  const pages = snap.wikiPages as PageX[];

  useEffect(() => {
    if (params?.new === '1') setNewPage({ title: '', audience: { kind: 'private' } });
  }, [params?.new]);

  const newOwn = useCallback(() => setNewPage({ title: '', audience: { kind: 'private' } }), []);
  const openByTitle = useCallback(
    (title: string, audience: AnnotationAudience) => {
      const p = findPageByTitle(pages, title, audience);
      if (p) nav.open({ kind: 'wiki', pageId: p.id });
      else setNewPage({ title, audience });
    },
    [pages, nav],
  );

  return (
    <div className="page" data-testid="wiki-screen">
      <div className="split">
        <SidePanel id="wiki-tree" side="left" initial={240} label="Wiki pages" className="wiki-side">
          <PageTree pages={pages} activeId={pageId} search={search} wanted={wanted} setSearch={setSearch} tag={tag} setTag={setTag} onNew={() => setNewPage({ title: '', audience: { kind: 'private' } })} />
        </SidePanel>
        <div className="split-main">
          {pageOfId(pageId) ? (
            <GeneratedPageView key={pageId} of={pageOfId(pageId)!} />
          ) : pageId ? (
            <PageEditor key={pageId} tabKey={tabKey} pageId={pageId} onOpenTitle={openByTitle} />
          ) : (
            <WikiHome pages={pages} search={wanted} tag={tag} onNew={newOwn} />
          )}
        </div>
      </div>
      {newPage && <NewPageDialog initialTitle={newPage.title} defaultAudience={newPage.audience} onClose={() => setNewPage(null)} />}
    </div>
  );
}

/** So many rows are drawn at first: thousands would hold the window for seconds. A search finds any page. */
const ROWS = 200;

function matches(p: WikiPage, search: string, tag: string): boolean {
  if (tag && !p.tags.includes(tag)) return false;
  if (!search) return true;
  const q = search.toLowerCase();
  return p.title.toLowerCase().includes(q) || p.body.toLowerCase().includes(q);
}

function PageTree({ pages, activeId, search, wanted, setSearch, tag, setTag, onNew }: { pages: PageX[]; activeId?: Id; search: string; wanted: string; setSearch: (s: string) => void; tag: string; setTag: (s: string) => void; onNew: () => void }) {
  const snap = useSnap();
  const nav = useNav();
  const tags = useMemo(() => [...new Set(pages.flatMap((p) => p.tags))].sort(), [pages]);
  const groups = useMemo(() => {
    const out: { key: string; label: string; icon: ReactElement; pages: PageX[] }[] = [];
    const personal = pages.filter((p) => p.audience.kind === 'private');
    out.push({ key: 'personal', label: 'Personal (this computer)', icon: <Lock size={12} aria-hidden />, pages: personal });
    for (const proj of snap.projects) {
      const list = pages.filter((p) => p.audience.kind === 'project' && p.audience.projectId === proj.id);
      if (list.length) out.push({ key: proj.id, label: proj.name, icon: <Users size={12} aria-hidden />, pages: list });
    }
    return out;
  }, [pages, snap.projects]);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const recent = useMemo(() => [...pages].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5), [pages]);
  const activePage = activeId ?? null;
  const [room, setRoom] = useState(ROWS);

  const trees = useMemo(() => new Map(groups.map((g) => {
    const all = pageTree(g.pages, (p) => matches(p, wanted, tag));
    const left = all.length - room;
    // The open page is always there.
    const rows = left > 0 ? all.filter((x, i) => i < room || x.page.id === activePage) : all;
    return [g.key, { left, rows: rows.map(({ page: p, depth }) => (
      <div key={p.id} role="listitem" aria-level={depth + 1}>
        <button type="button" className={`tree-item ${p.id === activePage ? 'is-active' : ''}`} style={{ paddingLeft: 22 + Math.min(depth, 12) * 14 }} onClick={() => nav.open({ kind: 'wiki', pageId: p.id })} aria-current={p.id === activePage ? 'page' : undefined}>
          <FileText size={12} aria-hidden />
          <span className="truncate">{p.title}</span>
          {p._pending && (
            <span className="tree-count" title="Change queued to send">
              ●
            </span>
          )}
        </button>
      </div>
    )) }];
  })), [groups, wanted, tag, activePage, nav, room]);

  return (
    <>
      <div className="panel-header">
        Wiki
        <span className="spacer" />
        <button type="button" className="icon-btn" onClick={onNew} aria-label="New page" title="New page">
          <Plus size={15} />
        </button>
      </div>
      <div className="panel-section stack">
        <input className="input input-search" placeholder="Search pages" aria-label="Search pages" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="select" aria-label="Filter by tag" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">All tags</option>
          {tags.map((t) => (
            <option key={t} value={t}>
              #{t}
            </option>
          ))}
        </select>
      </div>
      <nav className="panel-section" aria-label="Page tree">
        {groups.map((g) => (
          <div key={g.key} style={{ marginBottom: 6 }}>
            <button type="button" className="tree-item" onClick={() => setClosed((c) => ({ ...c, [g.key]: !c[g.key] }))} aria-expanded={!closed[g.key]}>
              {closed[g.key] ? <ChevronRight size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
              {g.icon}
              <strong className="truncate">{g.label}</strong>
              <span className="tree-count">{g.pages.length}</span>
            </button>
            {!closed[g.key] && (g.pages.length ? <><div role="list" aria-label={g.label}>{trees.get(g.key)!.rows}</div>{trees.get(g.key)!.left > 0 && <button type="button" className="tree-item muted" onClick={() => setRoom((n) => n + ROWS)}>Show more ({trees.get(g.key)!.left} left)</button>}</> : <div className="muted small" style={{ paddingLeft: 28 }}>No pages</div>)}
          </div>
        ))}
      </nav>
      <div className="panel-section">
        <SectionTitle>Recent</SectionTitle>
        {recent.map((p) => (
          <button key={p.id} type="button" className="tree-item" onClick={() => nav.open({ kind: 'wiki', pageId: p.id })}>
            <span className="truncate">{p.title}</span>
            <span className="tree-count">{relTime(p.updatedAt)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

const WikiHome = memo(function WikiHome({ pages, search, tag, onNew }: { pages: PageX[]; search: string; tag: string; onNew: () => void }) {
  const snap = useSnap();
  const nav = useNav();
  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    // A page called so comes before one that only says it.
    const rank = (p: PageX) => { const t = p.title.toLowerCase(); return !q || t === q ? 0 : t.includes(q) ? 1 : 2; };
    return pages.filter((p) => matches(p, search, tag)).map((p) => ({ p, r: rank(p) })).sort((a, b) => a.r - b.r || b.p.updatedAt.localeCompare(a.p.updatedAt)).map((x) => x.p);
  }, [pages, search, tag]);
  const [room, setRoom] = useState(ROWS);
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Wiki</h1>
          <div className="subtitle">Small linked pages: concepts, methods, meeting notes and handouts. Personal pages stay on this computer; shared pages belong to a project.</div>
        </div>
        <span className="spacer" />
        <button type="button" className="btn btn-primary" onClick={onNew}>
          <Plus size={14} aria-hidden /> New page
        </button>
      </div>
      <div className="page-body is-flush" style={{ flexDirection: 'column' }}>
        {list.length === 0 ? (
          <Empty title={pages.length ? 'No page matches' : 'No pages yet'} icon={<FileText size={28} />} actions={<button type="button" className="btn btn-primary" onClick={onNew}>New page</button>}>
            {pages.length ? 'Change the search or tag filter.' : 'Write a page for a concept, a method or a meeting. Link it from other pages, or to papers, with the button Link or by typing [[.'}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Where</th>
                  <th>Tags</th>
                  <th>Links here</th>
                  <th>Updated</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {list.slice(0, room).map((p) => (
                  <tr key={p.id} tabIndex={0} onDoubleClick={() => nav.open({ kind: 'wiki', pageId: p.id })} onKeyDown={(e) => e.key === 'Enter' && nav.open({ kind: 'wiki', pageId: p.id })}>
                    <td className="title-cell">
                      <button type="button" className="wikilink" onClick={() => nav.open({ kind: 'wiki', pageId: p.id })}>
                        {p.title}
                      </button>
                      {p._pending && (
                        <>
                          {' '}
                          <Pill tone="warn">queued</Pill>
                        </>
                      )}
                    </td>
                    <td>
                      {p.audience.kind === 'private' ? (
                        <Pill icon={<Lock size={11} aria-hidden />}>Private</Pill>
                      ) : (
                        <Pill tone="accent" icon={<Users size={11} aria-hidden />}>
                          {snap.projects.find((x) => x.id === (p.audience as { projectId: Id }).projectId)?.name}
                        </Pill>
                      )}
                    </td>
                    <td>{p.tags.map((t) => `#${t}`).join(' ')}</td>
                    <td>{backlinks(pages, p).length}</td>
                    <td>{relTime(p.updatedAt)}</td>
                    <td>{memberName(snap, p.updatedBy)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {list.length > room && <p style={{ padding: '8px 16px' }}><button type="button" className="btn btn-sm" onClick={() => setRoom((n) => n + ROWS)}>Show more ({list.length - room} left)</button></p>}
          </div>
        )}
        <MadePages search={search} />
        <DeletedPages />
      </div>
    </div>
  );
});

/** A page for each project and paper, made from the library (Run 4 W9); the search above narrows them too. */
function MadePages({ search }: { search: string }) {
  const snap = useSnap();
  const nav = useNav();
  const [room, setRoom] = useState(50);
  const q = search.trim().toLowerCase();
  const has = (t: string) => !q || t.toLowerCase().includes(q);
  const projects = snap.projects.filter((p) => has(p.name));
  const papers = snap.works.filter((w) => !w.locked && has(w.work.title)).sort((a, b) => a.work.title.localeCompare(b.work.title));
  if (!projects.length && !papers.length) return null;
  const go = (of: { kind: 'paper' | 'project'; id: Id }) => nav.open({ kind: 'wiki', pageId: generatedPageId(of) });
  return (
    <section aria-labelledby="made-pages" style={{ padding: '8px 16px' }}>
      <h2 id="made-pages" style={{ fontSize: 15, margin: '8px 0 4px' }}>Pages made from your library</h2>
      <p className="muted small">One for each project and paper, with its details, your marks and notes, and what is related. They are made again each time they are shown.</p>
      {projects.length > 0 && (
        <ul className="stack" style={{ listStyle: 'none', padding: 0, gap: 4 }} aria-label="Project pages">
          {projects.map((p) => <li key={p.id}><button type="button" className="wikilink" onClick={() => go({ kind: 'project', id: p.id })}>{p.name}</button> <span className="muted small">project</span></li>)}
        </ul>
      )}
      <ul className="stack" style={{ listStyle: 'none', padding: 0, gap: 4 }} aria-label="Paper pages">
        {papers.slice(0, room).map((w) => <li key={w.work.id}><button type="button" className="wikilink" onClick={() => go({ kind: 'paper', id: w.work.id })}>{w.work.title || 'Untitled paper'}</button></li>)}
      </ul>
      {papers.length > room && <button type="button" className="btn btn-sm" onClick={() => setRoom((n) => n + 200)}>Show more ({papers.length - room} left)</button>}
    </section>
  );
}

/** One's own deleted pages: back, or away for good. */
function DeletedPages() {
  const snap = useSnap();
  const core = useCore();
  const [problem, setProblem] = useState('');
  const [sure, setSure] = useState<{ id: Id; title: string } | null>(null);
  if (!snap.deletedPages.length) return null;
  const act = (done: Promise<void>) => void done.then(() => setProblem(''), (e: unknown) => setProblem(e instanceof Error ? e.message : 'This did not work.'));
  return (
    <details style={{ padding: '10px 16px' }}>
      <summary>Deleted pages ({snap.deletedPages.length})</summary>
      {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
      <ul className="stack" style={{ listStyle: 'none', padding: 0, gap: 4 }}>
        {snap.deletedPages.map((p) => (
          <li key={p.id} className="row small">
            <span className="truncate">{p.title}</span>
            <span className="muted">deleted {relTime(p.at)}</span>
            <button type="button" className="btn btn-sm" aria-label={`Restore “${p.title}”`} onClick={() => act(core.restoreWikiPage(p.id))}>Restore</button>
            <button type="button" className="btn btn-sm btn-ghost" aria-label={`Remove for good: “${p.title}”`} onClick={() => setSure(p)}>Remove for good</button>
          </li>
        ))}
      </ul>
      {sure && (
        <Dialog title={`Remove “${sure.title}” for good?`} size="sm" onClose={() => setSure(null)} footer={<><button type="button" className="btn" onClick={() => setSure(null)}>Cancel</button><button type="button" className="btn btn-danger" onClick={() => { act(core.eraseWikiPage(sure.id)); setSure(null); }}>Remove for good</button></>}>
          <p>The page and its earlier versions are erased from this computer. Only a backup could bring them back.</p>
        </Dialog>
      )}
    </details>
  );
}

function NewPageDialog({ initialTitle, defaultAudience, onClose }: { initialTitle: string; defaultAudience: AnnotationAudience; onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const groupProjects = snap.projects.filter((p) => snap.workspaces.find((w) => w.id === p.workspaceId)?.kind === 'group');
  const [title, setTitle] = useState(initialTitle);
  const [audience, setAudience] = useState(defaultAudience.kind === 'private' ? 'private' : defaultAudience.projectId);
  const aud: AnnotationAudience = audience === 'private' ? { kind: 'private' } : { kind: 'project', projectId: audience };
  const wrong = title.trim() ? titleProblem(snap.wikiPages, { audience: aud }, title) : null;
  const create = async () => {
    if (!title.trim() || wrong) return;
    const ws = aud.kind === 'private' ? snap.workspaces.find((w) => w.kind === 'personal')!.id : snap.projects.find((p) => p.id === audience)!.workspaceId;
    const id = await core.saveWikiPage({ title: title.trim(), body: `# ${title.trim()}\n\n`, tags: [], parentId: null, audience: aud, workspaceId: ws });
    onClose();
    nav.open({ kind: 'wiki', pageId: id });
  };
  return (
    <Dialog
      title="New wiki page"
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!title.trim() || !!wrong} id="why-wiki-303">{wrong ? 'Correct the title first.' : 'Give the page a title first.'}</WhyNot>
          <button type="button" className="btn btn-primary" onClick={() => void create()} aria-describedby={(!title.trim() || !!wrong) ? 'why-wiki-303' : undefined} disabled={!title.trim() || !!wrong}>
            Create page
          </button>
        </>
      }
    >
      <Field label="Title" htmlFor="np-title" hint={wrong ?? undefined}>
        <input id="np-title" className="input" data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void create()} />
      </Field>
      <Field label="Who can see it" htmlFor="np-aud" hint={audience === 'private' ? 'Private pages stay on this computer and are never synchronized.' : 'Members who can see this project can read and edit it. Changes synchronize through the group server.'}>
        <select id="np-aud" className="select" value={audience} onChange={(e) => setAudience(e.target.value)}>
          <option value="private">Private · this computer</option>
          {groupProjects.map((p) => (
            <option key={p.id} value={p.id}>
              Shared with {p.name}
            </option>
          ))}
        </select>
      </Field>
    </Dialog>
  );
}

/** What a link can lead to: a page by its title, or a paper, written by its identifier with the title as its words. */
interface LinkTo { key: string; label: string; detail: string; write: string }
/** Words that would end a link early, taken out of a title. */
const inLink = (t: string) => t.replace(/[[\]|]/g, ' ').replace(/\s+/g, ' ').trim();

function caretQuery(text: string, caret: number): string | null {
  const before = text.slice(0, caret);
  const open = before.lastIndexOf('[[');
  if (open < 0) return null;
  const segment = before.slice(open + 2);
  if (segment.includes(']]') || segment.includes('\n') || segment.length > 60) return null;
  return segment;
}

/** Text that could not be saved before its page was left: it is there again when the page is opened. */
const unsaved = new Map<Id, { text: string; given: string }>();

function PageEditor({ tabKey, pageId, onOpenTitle }: { tabKey: string; pageId: Id; onOpenTitle: (title: string, audience: AnnotationAudience) => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const pages = snap.wikiPages as PageX[];
  const page = pages.find((p) => p.id === pageId);
  const over = useRef(false);
  const draft = useDraft(page?.body ?? '', async (text, was) => {
    if (!page) throw new Error('This page is not there any more.');
    // What is written over somebody else's text leaves that in the history; writing that goes on is one version.
    const goesOn = !over.current;
    over.current = false;
    try {
      await core.changeWikiPage(page.id, { body: text, was, goesOn });
      unsaved.delete(page.id);
    } catch (e) {
      unsaved.set(page.id, { text, given: was });
      throw e;
    }
  }, unsaved.get(pageId));
  const { text: body, set: setBody, flush, unsaved: dirty } = draft;
  const shown = useDeferredValue(body);
  const [title, setTitle] = useState(page?.title ?? '');
  const [mode, setMode] = useState<ViewMode>(() => (localStorage.getItem('researchbase.wiki.mode') as ViewMode) || 'split');
  const [light, setLight] = useState(false);
  const [ac, setAc] = useState<{ query: string; index: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [historyView, setHistoryView] = useState<{ body: string; label: string } | null>(null);
  const [tagInput, setTagInput] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [told, setTold] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  /** Where the caret goes once the field shows the text just put there. */
  const caretAt = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    const at = caretAt.current;
    if (!at || !ta.current) return;
    caretAt.current = null;
    ta.current.focus();
    ta.current.setSelectionRange(at[0], at[1]);
  });

  useEffect(() => localStorage.setItem('researchbase.wiki.mode', mode), [mode]);
  useEffect(() => {
    if (page) setTitle(page.title);
  }, [page?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.body.classList.toggle('wiki-light', light);
    if (!light) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setLight(false);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.classList.remove('wiki-light');
    };
  }, [light]);

  /** Something of the page but the text being written, which is saved first. */
  const change = async (next: WikiPageChange) => {
    if (!(await flush())) return;
    try {
      await core.changeWikiPage(pageId, next);
      setProblem(null);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The page could not be saved.');
    }
  };

  // None of these depends on what is being typed.
  const audience = page?.audience;
  const back = useMemo(() => (page ? backlinks(pages, page) : []), [pages, page]);
  const calm = useDeferredValue(pages);
  const unlinked = useMemo(() => { const p = calm.find((x) => x.id === pageId); return p ? unlinkedMentions(calm, p) : []; }, [calm, pageId]);
  // Only pages a link from here leads to are offered, each title once.
  const titles = useMemo(() => [...new Set(pages.filter((p) => p.id !== pageId && findPageByTitle(pages, p.title, audience)?.id === p.id).map((p) => p.title))], [pages, pageId, audience]);
  const above = useMemo(() => (page ? pagesAbove(pages, page) : []), [pages, page]);
  const places = useMemo(() => above.map((p) => <option key={p.id} value={p.id}>{p.title}</option>), [above]);

  // Ctrl+S from anywhere on this page, and Ctrl+P (Run 4 W7).
  const keysNow = useRef({ flush, title: page?.title ?? '', body });
  keysNow.current = { flush, title: page?.title ?? '', body };
  useEffect(() => {
    const onSave = (e: Event) => { e.preventDefault(); setTold(''); void keysNow.current.flush().then((ok) => setTold(ok ? 'Saved.' : '')); };
    const onPrint = (e: Event) => {
      e.preventDefault();
      const bridge = desktopBridge();
      if (!bridge?.printHtml) { setTold('Printing needs the desktop application.'); return; }
      const shown = document.querySelector('.wiki-layout .md-preview');
      const { title, body: text } = keysNow.current;
      const html = shown ? cleanForPrint(shown) : `<pre>${text.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}</pre>`;
      void bridge.printHtml(textPrintHtml(title || 'Wiki page', `<h1>${(title || '').replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`)}</h1>${html}`)).then((ok) => setTold(ok ? 'Sent to the printer.' : 'Not printed.'));
    };
    window.addEventListener('rb:save', onSave);
    window.addEventListener('rb:print', onPrint);
    return () => { window.removeEventListener('rb:save', onSave); window.removeEventListener('rb:print', onPrint); };
  }, []);

  if (!page) {
    return (
      <Empty title="This page is not available" icon={<FileText size={28} />} actions={<button type="button" className="btn" onClick={() => nav.close(tabKey)}>Close tab</button>}>
        It may have been deleted: your own pages can be restored at the end of the wiki’s start page{snap.workspaces.some((w) => w.kind === 'group') ? ', shared ones from Sync and storage › Deleted items. Or your access to its project ended.' : '.'}
      </Empty>
    );
  }

  const shared = page.audience.kind === 'project';
  const saveState = dirty ? keys('Unsaved changes · Ctrl+S') : !shared ? 'Saved locally · this computer' : page._pending ? (snap.sync.online ? 'Sending…' : 'Queued to send (offline)') : 'Synced';
  const broken = page.parentId !== null && !above.some((p) => p.id === page.parentId);
  const links = (query: string): LinkTo[] => {
    const q = query.trim().toLowerCase();
    const of = titles.filter((t) => t.toLowerCase().includes(q)).slice(0, 6).map((t) => ({ key: `page:${t}`, label: t, detail: 'Page', write: `[[${t}]]` }));
    // A shared page names papers of one's own library to nobody: only private pages are offered them.
    const papers = shared ? [] : snap.works.filter((w) => `${w.work.title} ${w.work.citationKey} ${authorsShort(namesOf(w.work))}`.toLowerCase().includes(q)).slice(0, of.length < 3 ? 8 - of.length : 5)
      .map((w) => ({ key: w.work.id, label: w.work.title || 'Untitled', detail: `Paper · ${authorsShort(namesOf(w.work))} · ${yearLabel(w.work.year)}`, write: `[[paper:${w.work.id}|${inLink(w.work.title) || 'Untitled'}]]` }));
    return [...of, ...papers];
  };
  const acList = ac ? links(ac.query) : [];

  /** The field with other text and the caret put where the writing goes on. */
  const put = (next: string, caret: number, to = caret) => {
    caretAt.current = [caret, to];
    setBody(next);
  };
  /** *Link*: what is selected becomes the link; without a selection the list of pages and papers opens. */
  const startLink = () => {
    const el = ta.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const words = inLink(body.slice(a, b));
    if (words) return put(`${body.slice(0, a)}[[${words}]]${body.slice(b)}`, a + words.length + 4);
    put(`${body.slice(0, a)}[[${body.slice(a)}`, a + 2);
    setAc({ query: '', index: 0 });
  };
  /** *New page from selection*: the passage moves to a page called by its first words, and a link stays. */
  const pageOfSelection = async () => {
    const el = ta.current;
    if (!el) return;
    const { selectionStart: a, selectionEnd: b } = el;
    const words = body.slice(a, b).trim();
    if (!words) { setProblem('Select the passage first, then choose “New page from selection”.'); return; }
    const first = inLink(words.split('\n')[0]!.replace(/^[#>*\-\s]+/, '').replace(/[#`$*]/g, '').replace(/^paper:/i, '')).split(' ').slice(0, 8).join(' ').slice(0, 80).trim() || 'New page';
    let t = first;
    for (let n = 2; titleProblem(pages, page, t) || findPageByTitle(pages, t, page.audience); n++) t = `${first} ${n}`;
    try {
      // The page is there before the passage leaves this one, so that nothing is lost between the two.
      await core.saveWikiPage({ title: t, body: `# ${t}\n\n${words}\n`, tags: [], parentId: shared ? null : page.id, audience: page.audience, workspaceId: page.workspaceId });
      setProblem(null);
      // What was typed meanwhile stays: the passage is looked for in the text as it is now.
      const now = ta.current?.value ?? body;
      const at = now.slice(a, b) === body.slice(a, b) ? a : now.indexOf(body.slice(a, b));
      if (at < 0) { setProblem(`The page “${t}” was made. The passage here was changed meanwhile, so it stays too.`); return; }
      put(`${now.slice(0, at)}[[${t}]]${now.slice(at + b - a)}`, at + t.length + 4);
      setTold(`The passage is now the page “${t}”, and a link stands in its place.`);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'The page could not be made. Your text is unchanged.'); }
  };

  const insertLink = (l: LinkTo) => {
    const el = ta.current;
    if (!el) return;
    const caret = el.selectionStart;
    const before = body.slice(0, caret);
    const open = before.lastIndexOf('[[');
    put(`${body.slice(0, open)}${l.write}${body.slice(caret)}`, open + l.write.length);
    setAc(null);
  };

  const onEditorKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (ac && acList.length) {
      if (e.key === 'ArrowDown') setAc({ ...ac, index: (ac.index + 1) % acList.length });
      else if (e.key === 'ArrowUp') setAc({ ...ac, index: (ac.index - 1 + acList.length) % acList.length });
      else if (e.key === 'Enter') insertLink(acList[ac.index] ?? acList[0]!);
      else if (e.key === 'Escape') setAc(null);
      else {
        // Tab leads on, as everywhere.
        if (e.key === 'Tab') setAc(null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onShortcut = (e: ReactKeyboardEvent) => {
    if (command(e) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      setTold('');
      void flush().then((ok) => setTold(ok ? 'Saved.' : ''));
    } else if (command(e) && e.key.toLowerCase() === 'e') {
      e.preventDefault();
      setMode((m) => (m === 'source' ? 'preview' : m === 'preview' ? 'split' : 'source'));
    }
  };

  const caretPos = () => {
    const el = ta.current;
    if (!el) return { top: 40, left: 20 };
    const before = body.slice(0, el.selectionStart);
    const lines = before.split('\n');
    const lh = 20.8;
    return { top: el.offsetTop + Math.min(el.clientHeight - 40, 14 + lines.length * lh - el.scrollTop + 4), left: Math.min(el.clientWidth - 250, 18 + (lines[lines.length - 1]!.length % 90) * 7.8) };
  };

  const commitTitle = () => {
    const t = title.trim();
    if (!t || t === page.title) {
      setTitle(page.title);
      return;
    }
    const wrong = titleProblem(pages, page, t);
    if (wrong) {
      setTitle(page.title);
      setProblem(`“${t}” was not taken. ${wrong}`);
      return;
    }
    setProblem(null);
    // What was typed is saved first: the rename also changes links in this page's own text.
    void (async () => {
      if (!(await flush())) return setTitle(page.title);
      const own = page.title;
      await core.renameWikiPage(page.id, t);
      // A page can link to itself: what was typed meanwhile has the old title in its links.
      draft.also((text) => renameLinks(pages.map((p) => (p.id === page.id ? { ...p, title: own, body: text } : p)), page.id, t).find((p) => p.id === page.id)?.body ?? text);
    })().catch((e: unknown) => { setTitle(page.title); setProblem(e instanceof Error ? e.message : 'The page could not be renamed.'); });
  };

  const exportMd = () => {
    // Alone, the other pages are not beside it: their titles stay as words.
    const text = portablePage(body, { page: () => null, paper: (id) => paperHere(snap, id)?.work ?? null });
    // The application takes out what a file name cannot hold; letters of every script stay.
    saveTextFile(`${page.title}.md`, text, 'text/markdown');
  };

  const addTag = () => {
    const t = tagInput.trim().replace(/^#/, '');
    if (!t || page.tags.includes(t)) return setTagInput('');
    void change({ addTag: t });
    setTagInput('');
  };

  const linkFrom = (other: WikiPage) => {
    const nextBody = linkMention(other.body, page.title);
    if (nextBody === null) return;
    void core.changeWikiPage(other.id, { body: nextBody, was: other.body }).catch((e: unknown) => setProblem(e instanceof Error ? e.message : 'The link could not be put there.'));
  };

  const openPaper = (id: Id, at?: PaperPart) => nav.openPaper(id, undefined, at);
  // One level deep: an embed inside an embedded page is a card, so no circle arises.
  const embedded = (t: string) => {
    const p = findPageByTitle(pages, t, page.audience);
    if (!p || p.id === page.id) return null;
    return (
      <section className="embedded-page" aria-label={`Page ${p.title}`}>
        <button type="button" className="wikilink small" onClick={() => nav.open({ kind: 'wiki', pageId: p.id })}>{p.title}</button>
        <Markdown source={p.body} onOpenPage={(x) => onOpenTitle(x, p.audience)} onOpenPaper={openPaper} isMissing={(x) => !findPageByTitle(pages, x, p.audience)} />
      </section>
    );
  };
  const preview = (
    <div className="wiki-preview">
      <Markdown source={shown} onOpenPage={(t) => onOpenTitle(t, page.audience)} onOpenPaper={openPaper} isMissing={(t) => !findPageByTitle(pages, t, page.audience)} embedPage={embedded} />
    </div>
  );

  return (
    <div className="wiki-layout" onKeyDown={onShortcut}>
      <div className="wiki-center">
        <div className="reader-header">
          <input
            className="wiki-title-input"
            aria-label="Page title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              if (e.key === 'Escape') setTitle(page.title);
            }}
          />
          {shared ? (
            <Pill tone="accent" icon={<Users size={11} aria-hidden />}>
              {audienceLabel(snap.projects, page.audience)}
            </Pill>
          ) : (
            <Pill icon={<Lock size={11} aria-hidden />} title="Private pages are never synchronized">
              Private · this computer
            </Pill>
          )}
          <span className="save-state" data-testid="save-state">
            {saveState}
          </span>
          {/* Said only when it was asked for: the state itself changes at every pause in typing. */}
          <span className="sr-only" role="status">{told}</span>
          <span className="spacer" />
          <Segmented<ViewMode>
            label="Editor view"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'source', label: 'Source' },
              { value: 'preview', label: 'Preview' },
              { value: 'split', label: 'Side by side', title: keys('Ctrl+E cycles views') },
            ]}
          />
          {!shared && snap.workspaces.some((w) => w.kind === 'group') && (
            <button type="button" className="btn btn-sm" onClick={() => setShareOpen(true)}>
              <Share2 size={13} aria-hidden /> Share with project…
            </button>
          )}
          <button type="button" className="icon-btn" onClick={() => setLight((l) => !l)} aria-pressed={light} aria-label={light ? 'Exit light view' : 'Light view'} title="Light view: hide the rest of the platform">
            {light ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          <button type="button" className="icon-btn" onClick={exportMd} aria-label="Export as Markdown" title="Export as Markdown">
            <Download size={15} />
          </button>
          <button type="button" className="icon-btn" onClick={() => setConfirmDelete(true)} aria-label="Delete page" title="Delete page">
            <Trash2 size={15} />
          </button>
        </div>
        <div className="row-wrap" style={{ padding: '4px 12px', borderBottom: '1px solid var(--border)' }}>
          <span className="muted small">Tags</span>
          {page.tags.map((t) => (
            <span key={t} className="tag-chip">
              #{t}
              <button type="button" aria-label={`Remove tag ${t}`} onClick={() => void change({ removeTag: t })}>
                ×
              </button>
            </span>
          ))}
          <input className="input" style={{ height: 22, width: 120 }} placeholder="Add tag" aria-label="Add tag" value={tagInput} onChange={(e) => setTagInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addTag()} />
          {!shared && (
            <label className="muted small row">
              Under
              <select className="select select-sm" value={broken ? '' : (page.parentId ?? '')} onChange={(e) => void change({ parentId: e.target.value || null })}>
                <option value="">no other page</option>
                {places}
              </select>
            </label>
          )}
          <span className="spacer" />
          <span className="muted small">
            Edited {relTime(page.updatedAt)} by {memberName(snap, page.updatedBy)}
          </span>
        </div>
        {page.about && (
          <p className="callout small" role="note">
            Your own notes on the page of {page.about.kind === 'paper' ? 'a paper' : 'a project'}. They are shown there under what is made from your library.{' '}
            <button type="button" className="btn btn-sm" onClick={() => nav.open({ kind: 'wiki', pageId: generatedPageId(page.about!) })}>Back to its page</button>
          </p>
        )}
        {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
        {draft.problem && dirty && (
          <div className="callout callout-warn small" role="alert">
            {draft.problem} What you wrote is kept in this editor.{' '}
            {draft.clash(page.body) && <button type="button" className="btn btn-sm" onClick={() => { over.current = true; void draft.overwrite(page.body); }}>Save what I wrote; the other text stays in the history</button>}
          </div>
        )}
        <div className="wiki-panes">
          {mode !== 'preview' && (
            <div className="wiki-source">
              <div className="wiki-tools" role="toolbar" aria-label="Links">
                {/* The field keeps its selection while a button is pressed. */}
                <button type="button" className="btn btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={startLink}><Link2 size={13} aria-hidden /> Link</button>
                <button type="button" className="btn btn-sm" onMouseDown={(e) => e.preventDefault()} onClick={() => void pageOfSelection()}><FilePlus2 size={13} aria-hidden /> New page from selection</button>
                <span className="muted small">Type <code>[[</code> to link a page{shared ? '' : ' or a paper'}.</span>
              </div>
              <textarea
                ref={ta}
                className="md-editor"
                aria-label="Markdown source"
                aria-autocomplete="list"
                aria-controls={acList.length ? 'wiki-titles' : undefined}
                aria-activedescendant={acList.length ? `wiki-title-${Math.min(ac!.index, acList.length - 1)}` : undefined}
                spellCheck
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  const q = caretQuery(e.target.value, e.target.selectionStart);
                  setAc(q === null ? null : { query: q, index: 0 });
                }}
                onKeyDown={onEditorKey}
                onBlur={() => {
                  setTimeout(() => setAc(null), 150);
                  void flush();
                }}
              />
              <span className="sr-only" role="status">{acList.length ? `${acList.length} place${acList.length === 1 ? '' : 's'} to link: arrow keys choose, Enter takes it.` : ''}</span>
              {ac && acList.length > 0 && (
                <div className="autocomplete" id="wiki-titles" role="listbox" aria-label="Link to a page or paper" style={caretPos()}>
                  {acList.map((l, i) => (
                    <button key={l.key} id={`wiki-title-${i}`} tabIndex={-1} type="button" role="option" aria-selected={i === ac.index} className={i === ac.index ? 'is-active' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => insertLink(l)}>
                      <span className="truncate">{l.label}</span> <span className="muted small">{l.detail}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {mode !== 'source' && preview}
        </div>
      </div>
      <SidePanel id="wiki-right" side="right" initial={270} label="Links and history" className="wiki-side">
        <div className="panel-section">
          <SectionTitle>Backlinks ({back.length})</SectionTitle>
          {back.length === 0 && <p className="muted small">No page links here yet.</p>}
          {back.map((p) => (
            <button key={p.id} type="button" className="list-item" onClick={() => nav.open({ kind: 'wiki', pageId: p.id })}>
              <FileText size={12} aria-hidden />
              <span className="truncate">{p.title}</span>
            </button>
          ))}
        </div>
        <div className="panel-section">
          <SectionTitle>Unlinked mentions ({unlinked.length})</SectionTitle>
          {unlinked.length === 0 && <p className="muted small">None.</p>}
          {unlinked.map((p) => (
            <div key={p.id} className="row">
              <button type="button" className="list-item grow" onClick={() => nav.open({ kind: 'wiki', pageId: p.id })}>
                <span className="truncate">{p.title}</span>
              </button>
              <button type="button" className="btn btn-sm" aria-label={`Link in “${p.title}”`} onClick={() => linkFrom(p)}>
                Link
              </button>
            </div>
          ))}
        </div>
        <div className="panel-section">
          <SectionTitle>History ({page.history.length})</SectionTitle>
          {page.history.length === 0 && <p className="muted small">No earlier versions.</p>}
          {[...page.history].reverse().map((h, i) => {
            const n = page.history.length - i;
            return (
              <div key={i} className="row small" style={{ marginBottom: 4 }}>
                <span className="grow truncate">
                  Version {n} · {memberName(snap, h.authorId)}
                </span>
                <button type="button" className="btn btn-sm btn-ghost" aria-label={`View version ${n}`} onClick={() => void core.readWikiRevision(page.id, n - 1).then((body) => setHistoryView({ body, label: `Version ${n}` }), () => undefined)}>
                  <Eye size={12} aria-hidden /> View
                </button>
              </div>
            );
          })}
        </div>
        {shared && <PageComments page={page} />}
      </SidePanel>
      {light && (
        <button type="button" className="btn light-exit" onClick={() => setLight(false)}>
          <Minimize2 size={13} aria-hidden /> Exit light view (Esc)
        </button>
      )}
      {historyView && (
        <Dialog
          title={`${page.title}: ${historyView.label}`}
          wide
          onClose={() => setHistoryView(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setHistoryView(null)}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void change({ body: historyView.body });
                  setHistoryView(null);
                }}
              >
                Restore as a new edit
              </button>
            </>
          }
        >
          <Markdown source={historyView.body} />
        </Dialog>
      )}
      {confirmDelete && (
        <Dialog
          title={`Delete “${page.title}”?`}
          size="sm"
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  setConfirmDelete(false);
                  // What was typed last goes with the page, and is there when it comes back.
                  void (async () => {
                    if (!(await flush())) return setProblem('The page was not deleted: what you typed last could not be saved.');
                    await core.deleteWikiPage(page.id);
                    nav.close(tabKey);
                  })().catch((e: unknown) => setProblem(e instanceof Error ? e.message : 'The page could not be deleted.'));
                }}
              >
                Delete
              </button>
            </>
          }
        >
          {shared ? (
            <p>The page is hidden for everyone in the project. Its content is kept: any member can restore it from Sync and storage › Deleted items. Pages linking to it will show a dashed link.</p>
          ) : (
            <p>The page goes to the deleted pages, at the end of the wiki’s start page. There you can restore it or remove it for good. Pages below it move up.</p>
          )}
        </Dialog>
      )}
      {shareOpen && <SharePageDialog page={page} body={body} onClose={() => setShareOpen(false)} />}
    </div>
  );
}

function SharePageDialog({ page, body, onClose }: { page: WikiPage; body: string; onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const groupProjects = snap.projects.filter((p) => snap.workspaces.find((w) => w.id === p.workspaceId)?.kind === 'group');
  const [projectId, setProjectId] = useState(groupProjects[0]?.id ?? '');
  const share = async () => {
    const proj = groupProjects.find((p) => p.id === projectId);
    if (!proj) return;
    const id = await core.saveWikiPage({ title: pageIn(snap.wikiPages, page.title, { kind: 'project', projectId }) ? `${page.title} (shared)` : page.title, body, tags: page.tags, parentId: null, audience: { kind: 'project', projectId }, workspaceId: proj.workspaceId });
    onClose();
    nav.open({ kind: 'wiki', pageId: id });
  };
  return (
    <Dialog
      title="Share a copy with a project"
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!projectId} id="why-wiki-877">{'Choose the project to share it with first.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!projectId) ? 'why-wiki-877' : undefined} disabled={!projectId} onClick={() => void share()}>
            Share copy
          </button>
        </>
      }
    >
      {groupProjects.length === 0 ? (
        <p>You are not a member of any project of this group.</p>
      ) : (
        <>
          <p className="small">A shared copy is created in the project. Your private page stays private and unchanged; later edits to it are not shared.</p>
          <Field label="Project" htmlFor="sp-proj">
            <select id="sp-proj" className="select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {groupProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
    </Dialog>
  );
}

function PageComments({ page }: { page: WikiPage }) {
  const snap = useSnap();
  const core = useCore();
  const [text, setText] = useState('');
  if (page.audience.kind !== 'project') return null;
  const projectId = page.audience.projectId;
  const thread = snap.discussions.find((d) => d.projectId === projectId && d.workId === null && d.title === `Page: ${page.title}`);
  const post = async () => {
    if (!text.trim()) return;
    if (thread) await core.replyDiscussion(thread.id, text.trim());
    else await core.postDiscussion({ projectId, workId: null, title: `Page: ${page.title}`, body: text.trim() });
    setText('');
  };
  return (
    <div className="panel-section">
      <SectionTitle>Comments ({thread?.messages.length ?? 0})</SectionTitle>
      {thread?.messages.map((m) => (
        <div key={m.id} className="small" style={{ marginBottom: 6 }}>
          <strong>{memberName(snap, m.authorId)}</strong> <span className="muted">{relTime(m.createdAt)}</span>
          <div>{m.body}</div>
        </div>
      ))}
      <textarea className="textarea" rows={2} placeholder="Comment for project members" aria-label="Comment" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" className="btn btn-sm" style={{ marginTop: 4 }} disabled={!text.trim()} onClick={() => void post()}>
        Comment
      </button>
    </div>
  );
}
