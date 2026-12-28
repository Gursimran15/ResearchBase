import { useEffect, useRef, useState } from 'react';
import { cleanForPrint, textPrintHtml } from '../reader/print';
import { desktopBridge } from '../../remote/bridge';
import { BookOpen, FolderOpen, PenLine, RefreshCw } from 'lucide-react';
import type { GeneratedPage, PageOf } from '@researchbase/domain/wiki/generated';
import { findPageByTitle } from '@researchbase/domain/wiki/links';
import { useCore, useSnap } from '../core';
import { useNav } from '../nav';
import { Pill } from '../components/bits';
import { Markdown } from './Markdown';

/** The tab target of the page of a paper or project (Run 4 W9). */
export const generatedPageId = (of: PageOf) => `${of.kind}:${of.id}`;
export function pageOfId(pageId: string | undefined): PageOf | null {
  const m = /^(paper|project):(.+)$/.exec(pageId ?? '');
  return m ? { kind: m[1] as PageOf['kind'], id: m[2]! } : null;
}

/**
 * The page of a paper or a project (Run 4 W9): made from the library each time it is shown, so a new mark or citation is
 * there at once, and nothing of it is stored. What the person writes is a page of their own, shown under it and never
 * touched when the rest is made again.
 */
export function GeneratedPageView({ of }: { of: PageOf }) {
  const snap = useSnap();
  const core = useCore();
  const nav = useNav();
  const [page, setPage] = useState<GeneratedPage | null | undefined>(undefined);
  const [problem, setProblem] = useState('');
  const [writing, setWriting] = useState(false);
  const [told, setTold] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const titleNow = useRef('');
  titleNow.current = page?.title ?? '';
  // Ctrl+P prints the page as shown, as for any wiki page (review R4-2-10).
  useEffect(() => {
    const onPrint = (e: Event) => {
      e.preventDefault();
      const bridge = desktopBridge();
      if (!bridge?.printHtml) { setTold('Printing needs the desktop application.'); return; }
      if (!body.current) return;
      const t = titleNow.current.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);
      void bridge.printHtml(textPrintHtml(titleNow.current || 'Page', `<h1>${t}</h1>${cleanForPrint(body.current)}`)).then((ok) => setTold(ok ? 'Sent to the printer.' : 'Not printed.'));
    };
    window.addEventListener('rb:print', onPrint);
    return () => window.removeEventListener('rb:print', onPrint);
  }, []);
  // Made again whenever the library changes: the snapshot is a new object after every change.
  useEffect(() => {
    let live = true;
    core.generatedPage(of).then((p) => { if (live) { setPage(p); setProblem(''); } }, (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [core, of.kind, of.id, snap]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = page?.own ? snap.wikiPages.find((p) => p.id === page.own) : undefined;
  const alsoOwn = (page?.alsoOwn ?? []).flatMap((id) => snap.wikiPages.filter((p) => p.id === id));
  const pages = snap.wikiPages;
  const openTitle = (t: string) => { const p = findPageByTitle(pages, t); if (p) nav.open({ kind: 'wiki', pageId: p.id }); };
  const openPaper = (id: string, at?: Parameters<typeof nav.openPaper>[2]) => nav.openPaper(id, undefined, at);
  const write = async () => {
    if (!page) return;
    setWriting(true);
    setProblem('');
    const personal = snap.workspaces.find((w) => w.kind === 'personal')!.id;
    // Its title says whose page it is; a second try with a number if another page has that title already.
    const base = `${of.kind === 'paper' ? 'On' : 'Project'}: ${page.title}`.slice(0, 280);
    const title = [base, `${base} (2)`, `${base} (3)`].find((t) => !findPageByTitle(pages, t)) ?? `${base} (${Date.now()})`;
    try {
      const id = await core.saveWikiPage({ title, body: '', tags: [], parentId: null, audience: { kind: 'private' }, workspaceId: personal, about: page?.of ?? of });
      nav.open({ kind: 'wiki', pageId: id });
    } catch (e) {
      setProblem(`${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setWriting(false);
    }
  };

  if (page === null) {
    return (
      <div className="page"><div className="page-body"><p className="callout" role="status">This {of.kind} is not in your library any more, so it has no page. Its own notes, if you wrote any, are still among your pages.</p></div></div>
    );
  }
  return (
    <div className="page" data-testid="generated-page">
      <div className="page-header">
        <div>
          <h1>{page?.title ?? '…'}</h1>
          <div className="subtitle">
            <Pill icon={<RefreshCw size={11} aria-hidden />}>Made from your library</Pill>{' '}
            It is made again each time it is shown. What you write under <em>Your own notes</em> is kept as you wrote it. Nothing is sent.
          </div>
        </div>
        <span className="spacer" />
        {of.kind === 'paper' ? (
          <button type="button" className="btn" onClick={() => nav.openPaper((page?.of ?? of).id)}><BookOpen size={14} aria-hidden /> Open the paper</button>
        ) : (
          <button type="button" className="btn" onClick={() => nav.open({ kind: 'project', projectId: of.id })}><FolderOpen size={14} aria-hidden /> Open the project</button>
        )}
      </div>
      {told && <p className="small muted" role="status" style={{ margin: '0 24px' }}>{told}</p>}
      <div className="page-body wiki-generated" ref={body}>
        {problem && <p className="callout callout-warn small" role="alert">{problem}</p>}
        {page === undefined && !problem && <p className="muted" role="status">Making the page…</p>}
        {page?.sections.map((s) => (
          <section key={s.id} aria-labelledby={`gen-${s.id}`} data-section={s.id} className="wiki-gen-section">
            <h2 id={`gen-${s.id}`}>{s.heading}</h2>
            <Markdown source={s.markdown} onOpenPage={openTitle} onOpenPaper={openPaper} isMissing={(t) => !findPageByTitle(pages, t)} />
          </section>
        ))}
        {page && (
          <section aria-labelledby="gen-own" data-section="own" className="wiki-gen-section wiki-own">
            <h2 id="gen-own">Your own notes</h2>
            {own ? (
              <>
                {own.body.trim() ? <Markdown source={own.body} onOpenPage={openTitle} onOpenPaper={openPaper} isMissing={(t) => !findPageByTitle(pages, t)} /> : <p className="muted">Nothing written yet.</p>}
                <button type="button" className="btn btn-sm" onClick={() => nav.open({ kind: 'wiki', pageId: own.id })}><PenLine size={13} aria-hidden /> Edit your notes</button>
                {alsoOwn.map((p) => (
                  <div key={p.id} className="wiki-own-more" data-own-page={p.id}>
                    <h3>Also yours: {p.title}</h3>
                    {p.body.trim() ? <Markdown source={p.body} onOpenPage={openTitle} onOpenPaper={openPaper} isMissing={(t) => !findPageByTitle(pages, t)} /> : <p className="muted">Nothing written yet.</p>}
                    <button type="button" className="btn btn-sm" aria-label={`Edit “${p.title}”`} onClick={() => nav.open({ kind: 'wiki', pageId: p.id })}><PenLine size={13} aria-hidden /> Edit</button>
                  </div>
                ))}
              </>
            ) : (
              <>
                <p className="muted">Write what you think of this {of.kind}: it stays here, and is a page of yours like any other, with its history.</p>
                <button type="button" className="btn btn-sm" disabled={writing} onClick={() => void write()}><PenLine size={13} aria-hidden /> Write on this page</button>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
