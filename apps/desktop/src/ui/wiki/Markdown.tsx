import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';
import { namesOf } from '@researchbase/domain/biblio/fields';
import type { Id } from '@researchbase/domain/types';
import { partOf, type PaperPart } from '@researchbase/domain/wiki/portable';
import { useSnap } from '../core';
import { authorsShort, paperHere, yearLabel } from '../format';
import { PartOfPaper } from './PartOfPaper';
import { Tex } from './Tex';
import './wiki.css';

/**
 * Safe Markdown renderer written by hand. It never passes raw HTML through and
 * never uses dangerouslySetInnerHTML: every construct becomes a React element,
 * so text such as <script> stays text. Formulas are built by KaTeX, as elements too.
 */

export interface MarkdownProps {
  source: string;
  onOpenPage?: (title: string) => void;
  /** `at` is the page or the part of one the link names. */
  onOpenPaper?: (workId: Id, at?: PaperPart) => void;
  isMissing?: (title: string) => boolean;
  /** What an embedded page shows; without it, or for null, a card that leads there. */
  embedPage?: (title: string) => ReactNode;
  /** Whether a part of a paper is drawn; otherwise a card names it. */
  parts?: boolean;
  /** Where a link that is no web address leads; null where it leads nowhere, and only its words are shown. */
  link?: (url: string) => (() => void) | null;
}

type Blk =
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; text: string }
  | { t: 'code'; text: string }
  | { t: 'math'; text: string }
  | { t: 'ul' | 'ol'; items: string[] }
  | { t: 'quote'; text: string }
  | { t: 'hr' }
  | { t: 'embed'; target: string; fragment: string | null; label: string | null }
  | { t: 'table'; header: string[]; rows: string[][] };

export function parseBlocks(src: string): Blk[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out: Blk[] = [];
  let i = 0;
  const isSpecial = (l: string) => /^(#{1,6}\s|```|\$\$|>\s?|[-*+]\s|\d+[.)]\s|---+\s*$|\*\*\*+\s*$|!\[\[[^\]]+\]\]\s*$|\|)/.test(l.trim());
  while (i < lines.length) {
    const line = lines[i]!;
    const tr = line.trim();
    if (tr === '') {
      i++;
      continue;
    }
    let m: RegExpMatchArray | null;
    if ((m = tr.match(/^(#{1,6})\s+(.*)$/))) {
      out.push({ t: 'h', level: m[1]!.length, text: m[2]! });
      i++;
    } else if (tr.startsWith('```')) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) body.push(lines[i++]!);
      i++;
      out.push({ t: 'code', text: body.join('\n') });
    } else if (tr.startsWith('$$')) {
      const rest = tr.slice(2);
      if (rest.endsWith('$$') && rest.length >= 2) {
        out.push({ t: 'math', text: rest.slice(0, -2).trim() });
        i++;
      } else {
        const body: string[] = [rest];
        i++;
        while (i < lines.length && !lines[i]!.includes('$$')) body.push(lines[i++]!);
        if (i < lines.length) body.push(lines[i]!.replace('$$', ''));
        i++;
        out.push({ t: 'math', text: body.join('\n').trim() });
      }
    } else if (/^(---+|\*\*\*+)$/.test(tr)) {
      out.push({ t: 'hr' });
      i++;
    } else if ((m = tr.match(/^!\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]*))?\]\]$/))) {
      out.push({ t: 'embed', target: m[1]!.trim(), fragment: m[2] ?? null, label: m[3]?.trim() || null });
      i++;
    } else if (tr.startsWith('>')) {
      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) body.push(lines[i++]!.trim().replace(/^>\s?/, ''));
      out.push({ t: 'quote', text: body.join(' ') });
    } else if (/^[-*+]\s/.test(tr)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s/.test(lines[i]!.trim())) items.push(lines[i++]!.trim().replace(/^[-*+]\s+/, ''));
      out.push({ t: 'ul', items });
    } else if (/^\d+[.)]\s/.test(tr)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s/.test(lines[i]!.trim())) items.push(lines[i++]!.trim().replace(/^\d+[.)]\s+/, ''));
      out.push({ t: 'ol', items });
    } else if (tr.startsWith('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1]!.trim())) {
      const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
      const header = cells(tr);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('|')) rows.push(cells(lines[i++]!));
      out.push({ t: 'table', header, rows });
    } else {
      const body: string[] = [tr];
      i++;
      while (i < lines.length && lines[i]!.trim() !== '' && !isSpecial(lines[i]!)) body.push(lines[i++]!.trim());
      out.push({ t: 'p', text: body.join(' ') });
    }
  }
  return out;
}

/**
 * Backslash escapes as in CommonMark (review R4-2-01): a backslash before a sign of punctuation shows the sign itself,
 * and an escaped sign neither opens nor closes emphasis or a link. Pages made from the library escape the text of
 * titles, quotes and notes so, so that none of it becomes markup.
 */
const INLINE = /(\[\[([^\]|#]+)(#[^\]|]+)?(?:\|([^\]]+))?\]\]|`([^`]+)`|(?<!\\)\$(?!\s)([^$\n]*[^\s$\\])\$(?!\d)|\*\*((?:\\.|[^*\\])+)\*\*|\*((?:\\.|[^*\s\\])(?:\\.|[^*\\])*)\*|_((?:\\.|[^_\s\\])(?:\\.|[^_\\])*)_|\[((?:\\.|[^\]\\])+)\]\(([^)\s]+)\)|\\([!-/:-@[-`{-~]))/g;

export function Markdown({ source, onOpenPage, onOpenPaper, isMissing, embedPage, parts = true, link }: MarkdownProps) {
  const snap = useSnap();
  const openPaper = (id: Id, at: PaperPart | null) => (at ? onOpenPaper?.(id, at) : onOpenPaper?.(id));

  const inline = (text: string, keyBase: string): ReactNode[] => {
    const nodes: ReactNode[] = [];
    let last = 0;
    let k = 0;
    for (const m of text.matchAll(INLINE)) {
      const idx = m.index ?? 0;
      if (idx > last) nodes.push(text.slice(last, idx));
      const key = `${keyBase}-${k++}`;
      if (m[2] !== undefined) {
        const target = m[2].trim();
        if (target.startsWith('paper:')) {
          const w = paperHere(snap, target.slice(6))?.work;
          const id = w?.id ?? target.slice(6);
          nodes.push(
            onOpenPaper ? (
              <button key={key} type="button" className="wikilink" onClick={() => openPaper(id, partOf(m[3]?.slice(1) ?? null))}>
                {m[4] ?? w?.title ?? 'Unavailable paper'}
              </button>
            ) : (
              <em key={key}>{m[4] ?? w?.title ?? 'a paper'}</em>
            ),
          );
        } else {
          if (!onOpenPage) {
            nodes.push(<em key={key}>{m[4] ?? target}</em>);
            last = idx + m[0].length;
            continue;
          }
          const missing = isMissing?.(target) ?? false;
          nodes.push(
            <button key={key} type="button" className={`wikilink ${missing ? 'is-missing' : ''}`} onClick={() => onOpenPage(target)} title={missing ? `“${target}” does not exist yet. Click to create it.` : `Open “${target}”`}>
              {m[4] ?? target}
              {m[3] ? <span className="muted">{m[3]}</span> : null}
            </button>,
          );
        }
      } else if (m[5] !== undefined) nodes.push(<code key={key}>{m[5]}</code>);
      else if (m[6] !== undefined) nodes.push(<Tex key={key} tex={m[6]} />);
      else if (m[7] !== undefined) nodes.push(<strong key={key}>{inline(m[7], key)}</strong>);
      else if (m[8] !== undefined) nodes.push(<em key={key}>{inline(m[8], key)}</em>);
      else if (m[9] !== undefined) nodes.push(<em key={key}>{inline(m[9], key)}</em>);
      else if (m[12] !== undefined) nodes.push(m[12]);
      else if (m[10] !== undefined && m[11] !== undefined) {
        const url = m[11];
        const to = link?.(url);
        nodes.push(
          link && !/^https:\/\//i.test(url) ? (
            to ? <button key={key} type="button" className="wikilink" onClick={to}>{inline(m[10], key)}</button> : <em key={key}>{inline(m[10], key)}</em>
          ) :
          /^https:\/\//i.test(url) ? (
            <a key={key} href={url} target="_blank" rel="noreferrer noopener">
              {inline(m[10], key)}
            </a>
          ) : (
            <span key={key} title={url}>
              {inline(m[10], key)} <span className="muted small">({url})</span>
            </span>
          ),
        );
      }
      last = idx + m[0].length;
    }
    if (last < text.length) nodes.push(text.slice(last));
    return nodes;
  };

  const blocks = parseBlocks(source);
  return (
    <div className="md-preview">
      {blocks.map((b, i) => {
        const key = `b${i}`;
        switch (b.t) {
          case 'h': {
            const H = (['h1', 'h2', 'h3', 'h4', 'h4', 'h4'] as const)[b.level - 1]!;
            return <H key={key}>{inline(b.text, key)}</H>;
          }
          case 'p':
            return <p key={key}>{inline(b.text, key)}</p>;
          case 'code':
            return (
              <pre key={key} className="code">
                <code>{b.text}</code>
              </pre>
            );
          case 'math':
            return <Tex key={key} tex={b.text} display />;
          case 'ul':
            return (
              <ul key={key}>
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it, `${key}-${j}`)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={key}>
                {b.items.map((it, j) => (
                  <li key={j}>{inline(it, `${key}-${j}`)}</li>
                ))}
              </ol>
            );
          case 'quote':
            return <blockquote key={key}>{inline(b.text, key)}</blockquote>;
          case 'hr':
            return <hr key={key} className="hr" />;
          case 'table':
            return (
              <table key={key} className="doc-table md-table">
                <thead>
                  <tr>
                    {b.header.map((h, j) => (
                      <th key={j}>{inline(h, `${key}-h${j}`)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((r, j) => (
                    <tr key={j}>
                      {r.map((c, n) => (
                        <td key={n}>{inline(c, `${key}-${j}-${n}`)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            );
          case 'embed': {
            if (b.target.startsWith('paper:')) {
              const wv = paperHere(snap, b.target.slice(6));
              const id = wv?.work.id ?? b.target.slice(6);
              const part = partOf(b.fragment);
              if (parts && part?.rect) return <PartOfPaper key={key} workId={id} part={{ ...part, rect: part.rect }} caption={b.label} {...(onOpenPaper ? { onOpen: () => onOpenPaper(id, part) } : {})} />;
              return (
                <button key={key} type="button" className="embed-card" onClick={() => wv && openPaper(id, part)} disabled={!wv || !onOpenPaper}>
                  <FileText size={18} aria-hidden />
                  <span className="grow">
                    <strong>{wv ? wv.work.title : 'Paper not available to you'}</strong>
                    {wv && (
                      <span className="muted small" style={{ display: 'block' }}>
                        {authorsShort(namesOf(wv.work))} · {yearLabel(wv.work.year)} · {wv.work.venue}
                        {part ? ` · page ${part.page}` : b.fragment ? ` · ${b.fragment}` : ''}
                      </span>
                    )}
                  </span>
                  <span className="pill">Paper</span>
                </button>
              );
            }
            const inside = embedPage?.(b.target);
            if (inside) return <div key={key}>{inside}</div>;
            const missing = isMissing?.(b.target) ?? false;
            return (
              <button key={key} type="button" className="embed-card" onClick={() => onOpenPage?.(b.target)}>
                <FileText size={18} aria-hidden />
                <span className="grow">
                  <strong>{b.target}</strong>
                  <span className="muted small" style={{ display: 'block' }}>
                    {missing ? 'Page does not exist yet' : 'Page'}
                  </span>
                </span>
              </button>
            );
          }
        }
      })}
    </div>
  );
}
