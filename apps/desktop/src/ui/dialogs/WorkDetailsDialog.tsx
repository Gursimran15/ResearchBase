import { useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import { ARXIV_PATTERN, DOI_PATTERN, formatAuthorLines, parseAuthorLines } from '@researchbase/domain/biblio/authors';
import { ALL_MORE_FIELDS, ENTRY_LABEL, ENTRY_TYPES, isEntryType, knownType, MORE_FIELDS, VENUE_LABEL, type OptionalDetails } from '@researchbase/domain/biblio/fields';
import type { WorkPatch } from '@researchbase/domain/client';
import { isConfirmed } from '@researchbase/domain/ai/privacy';
import { proposalsFor, type ReadProposal } from '@researchbase/domain/library/readDetails';
import { changedDetails } from '@researchbase/domain/library/workPatch';
import type { Author, EntryType, PublicationStatus, Work } from '@researchbase/domain/types';
import { Dialog } from '../components/Dialog';
import { useCore } from '../core';
import { PdfLeftOut, PdfSays, usePdfDetails } from './pdfSays';

export const TYPE_OPTIONS: { value: EntryType; label: string }[] = ENTRY_TYPES.map((value) => ({ value, label: ENTRY_LABEL[value] }));

export const STATUS_OPTIONS: { value: PublicationStatus; label: string }[] = [
  { value: 'unknown', label: 'Not known' },
  { value: 'published', label: 'Published' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'preprint', label: 'Preprint' },
  { value: 'under-review', label: 'Under review' },
  { value: 'unpublished', label: 'Unpublished' },
];

const cleanDoi = (s: string) => s.trim().replace(/^(https?:\/\/(dx\.)?doi\.org\/|doi:)/i, '');
const cleanArxiv = (s: string) => s.trim().replace(/^arxiv:/i, '').replace(/v\d+$/, '');

const LABEL = { editors: 'Editors, one per line', publisher: 'Publisher', series: 'Series', volume: 'Volume', number: 'Number', pages: 'Pages' } as const;
const ONE_LINE = ['publisher', 'series', 'volume', 'number', 'pages', 'url'] as const;

type Details = Pick<Work, 'id' | 'title' | 'authors' | 'year' | 'entryType' | 'venue' | 'status' | 'statusConfirmed' | 'citationKey'> & OptionalDetails;

/**
 * Edit the bibliographic details of one paper. Saving marks the details as checked. `save` is given for a paper that is
 * not in the personal library, which others may be changing too: it gets only what the person changed, with what they
 * saw of it when this opened. `note` then says what saving does.
 */
export function WorkDetailsDialog({ work, onClose, save: saveTo, note }: { work: Details; onClose: () => void; save?: (patch: WorkPatch, seen: WorkPatch) => Promise<void>; note?: string }) {
  const core = useCore();
  // The paper may be exchanged while this is open: what was shown is what counts.
  const [opened] = useState(work);
  const [title, setTitle] = useState(work.title);
  const [authors, setAuthors] = useState(formatAuthorLines(work.authors));
  const [year, setYear] = useState(work.year === null ? '' : String(work.year));
  const [entryType, setEntryType] = useState<EntryType>(work.entryType);
  const [venue, setVenue] = useState(work.venue);
  const [lines, setLines] = useState(() => Object.fromEntries(ONE_LINE.map((k) => [k, work[k] ?? ''])) as Record<(typeof ONE_LINE)[number], string>);
  const [editors, setEditors] = useState(formatAuthorLines(work.editors ?? []));
  const [all, setAll] = useState(false);
  const [doi, setDoi] = useState(work.doi ?? '');
  const [arxiv, setArxiv] = useState(work.arxiv ?? '');
  const [status, setStatus] = useState<PublicationStatus>(work.status);
  const [sure, setSure] = useState(false);
  /** A status a file, Zotero or a service gave: it stands, but nobody has said so (U-24). */
  const unsaid = status !== 'unknown' && status === opened.status && !isConfirmed(opened);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = parseAuthorLines(authors);
  const edited = parseAuthorLines(editors);
  const type = knownType(entryType);
  const fields = ALL_MORE_FIELDS.filter((f) => all || MORE_FIELDS[type].includes(f) || (f === 'editors' ? editors : lines[f]).trim());
  const venueLabel = VENUE_LABEL[type] ?? (venue.trim() || all ? 'Journal, conference or institution' : null);
  const yearNum = year.trim() === '' ? null : Number(year);
  const problems = [
    !title.trim() && 'The title is empty.',
    ...parsed.errors,
    ...edited.errors.map((e) => `Editors: ${e}`),
    yearNum !== null && (!Number.isInteger(yearNum) || yearNum < 1000 || yearNum > 2200) && 'The year must be a whole number such as 2024, or empty if it is not known.',
    cleanDoi(doi) && !DOI_PATTERN.test(cleanDoi(doi)) && 'A DOI starts with 10. followed by a registrant code and a slash.',
    cleanArxiv(arxiv) && !ARXIV_PATTERN.test(cleanArxiv(arxiv)) && 'An arXiv identifier looks like 2507.01234.',
    lines.url.trim() && !/^https?:\/\/\S+$/i.test(lines.url.trim()) && 'A link starts with http:// or https:// and has no spaces.',
  ].filter((x): x is string => typeof x === 'string' && x.length > 0); // `'' && …` is '', not false

  const read = usePdfDetails(saveTo ? [] : [opened.id], 0).get(opened.id);
  const offers = read ? proposalsFor({ title, authors: parsed.authors, year: yearNum, venue, entryType, doi: cleanDoi(doi), arxiv: cleanArxiv(arxiv), volume: lines.volume, number: lines.number, pages: lines.pages }, read) : [];
  const use = (p: ReadProposal) => {
    const v = p.value as string;
    if (p.field === 'title') setTitle(v);
    else if (p.field === 'authors') setAuthors(formatAuthorLines(p.value as Author[]));
    else if (p.field === 'year') setYear(String(v));
    else if (p.field === 'venue') setVenue(v);
    else if (p.field === 'entryType') setEntryType(v as EntryType);
    else if (p.field === 'doi') setDoi(v);
    else if (p.field === 'arxiv') setArxiv(v);
    else setLines({ ...lines, [p.field]: v });
  };

  const save = async () => {
    if (problems.length) return;
    setSaving(true);
    setError(null);
    try {
      const tidy = (w: OptionalDetails) => Object.fromEntries(ONE_LINE.map((k) => [k, (w[k] ?? '').trim()]));
      const patch: WorkPatch = { title: title.trim(), authors: parsed.authors, editors: edited.authors, year: yearNum, venue: venue.trim(), ...tidy(lines), doi: cleanDoi(doi), arxiv: cleanArxiv(arxiv), status, ...(entryType === opened.entryType ? {} : { entryType }) };
      if (saveTo) {
        // Compared as this form reads them: a name it would write in another way was not changed by the person.
        const before: WorkPatch = { ...opened, title: opened.title.trim(), authors: parseAuthorLines(formatAuthorLines(opened.authors)).authors, editors: parseAuthorLines(formatAuthorLines(opened.editors ?? [])).authors, ...tidy(opened), venue: opened.venue.trim(), doi: cleanDoi(opened.doi ?? ''), arxiv: cleanArxiv(opened.arxiv ?? '') };
        const changed = changedDetails(before, patch);
        if (unsaid && sure) changed.status = status;
        if (Object.keys(changed).length) await saveTo(changed, Object.fromEntries(Object.keys(changed).map((f) => [f, opened[f as keyof typeof opened] ?? (f === 'editors' ? [] : '')])) as WorkPatch);
      } else {
        const { status: said, ...details } = patch;
        await core.updateWork(work.id, said === opened.status && !(unsaid && sure) ? details : { ...details, status: said });
      }
      onClose();
    } catch (e) {
      setError((e as Error).message || 'The details could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Edit details"
      onClose={onClose}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!saving && problems.length > 0} id="why-workdetailsdialog-123">{'Correct what is marked above first.'}</WhyNot>
          <button type="button" className="btn btn-primary" aria-describedby={(!saving && problems.length > 0) ? 'why-workdetailsdialog-123' : undefined} disabled={saving || problems.length > 0} onClick={() => void save()}>
            Save details
          </button>
        </>
      }
    >
      <form
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <PdfSays proposals={offers} onUse={use} />
        <PdfLeftOut found={read?.placeholders} />
        <label className="field">
          <span>Title</span>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <span>Authors, one per line</span>
          <textarea className="input" rows={4} value={authors} onChange={(e) => setAuthors(e.target.value)} aria-describedby="authors-hint" />
          <span id="authors-hint" className="small muted">
            Family, Given (for example “Cruz, Ana de la”). Put an organisation in braces: {'{Example Lab}'}.
          </span>
        </label>
        <div className="grid-2" style={{ gap: 10 }}>
          <label className="field">
            <span>Year</span>
            <input className="input" inputMode="numeric" value={year} placeholder="Not known" onChange={(e) => setYear(e.target.value)} />
          </label>
          <label className="field">
            <span>Type</span>
            <select className="input" value={entryType} onChange={(e) => setEntryType(e.target.value as EntryType)}>
              {!isEntryType(entryType) && <option value={entryType}>Other ({entryType})</option>}
              {TYPE_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {venueLabel && (
          <label className="field">
            <span>{venueLabel}</span>
            <input className="input" value={venue} onChange={(e) => setVenue(e.target.value)} />
          </label>
        )}
        {fields.includes('editors') && (
          <label className="field">
            <span>{LABEL.editors}</span>
            <textarea className="input" rows={2} value={editors} onChange={(e) => setEditors(e.target.value)} />
          </label>
        )}
        <div className="grid-2" style={{ gap: 10 }}>
          {fields.map((f) => f !== 'editors' && (
            <label className="field" key={f}>
              <span>{f === 'number' && type === 'article' ? 'Issue' : LABEL[f]}</span>
              <input className="input" value={lines[f]} onChange={(e) => setLines({ ...lines, [f]: e.target.value })} />
            </label>
          ))}
        </div>
        {!all && fields.length < ALL_MORE_FIELDS.length && (
          <button type="button" className="link-btn small" style={{ justifySelf: 'start' }} onClick={() => setAll(true)}>More fields: {ALL_MORE_FIELDS.filter((f) => !fields.includes(f)).map((f) => (f === 'editors' ? 'editors' : LABEL[f].toLowerCase())).join(', ')}</button>
        )}
        <div className="grid-2" style={{ gap: 10 }}>
          <label className="field">
            <span>DOI</span>
            <input className="input mono" value={doi} placeholder="10.xxxx/…" onChange={(e) => setDoi(e.target.value)} />
          </label>
          <label className="field">
            <span>arXiv identifier</span>
            <input className="input mono" value={arxiv} placeholder="2507.01234" onChange={(e) => setArxiv(e.target.value)} />
          </label>
        </div>
        <label className="field">
          <span>Link</span>
          <input className="input" value={lines.url} placeholder="https://…" onChange={(e) => setLines({ ...lines, url: e.target.value })} />
        </label>
        <label className="field">
          <span>Publication status</span>
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value as PublicationStatus)}>
            {STATUS_OPTIONS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {unsaid && (
          <label className="check small">
            <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
            <span>I checked the status. Until someone does, the text of this paper goes only to a model on this computer.</span>
          </label>
        )}
        {problems.length > 0 && (
          <ul className="callout callout-warn small" role="alert">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {error && (
          <div className="callout callout-warn small" role="alert">
            {error}
          </div>
        )}
        <p className="small muted">{note ?? 'Saving marks these details as checked.'} {work.citationKey ? 'The citation key does not change.' : note ? '' : 'A citation key is proposed from them.'}</p>
      </form>
    </Dialog>
  );
}
