import { useEffect, useState } from 'react';
import { ENTRY_LABEL } from '@researchbase/domain/biblio/fields';
import type { ReadField, ReadProposal } from '@researchbase/domain/library/readDetails';
import type { DetectedMetadata } from '@researchbase/domain/pdfmeta';
import type { Author, EntryType, Id } from '@researchbase/domain/types';
import { useCore } from '../core';
import { authorsFull } from '../format';

/** What the PDFs of these papers say of themselves, read one after the other. `null`: there is no text to read. */
export function usePdfDetails(workIds: readonly Id[], rev: unknown): Map<Id, DetectedMetadata | null> {
  const core = useCore();
  const [found, setFound] = useState<Map<Id, DetectedMetadata | null>>(new Map());
  const key = workIds.join(' ');
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const id of key ? key.split(' ') : []) {
        const m = await core.readDetails(id).catch(() => null);
        if (!live) return;
        setFound((f) => new Map(f).set(id, m));
      }
    })();
    return () => { live = false; };
  }, [core, key, rev]);
  return found;
}

export const FIELD_NAME: Record<ReadField, string> = { title: 'title', authors: 'authors', year: 'year', venue: 'journal or conference', volume: 'volume', number: 'number', pages: 'pages', doi: 'DOI', arxiv: 'arXiv identifier', entryType: 'type', publisher: 'publisher', series: 'series', editors: 'editors', url: 'link', abstract: 'abstract', openalex: 'identifier at OpenAlex' };
export const shownValue = (p: Pick<ReadProposal, 'field' | 'value'>): string => (p.field === 'authors' || p.field === 'editors' ? authorsFull(p.value as Author[]) : p.field === 'abstract' ? `${String(p.value).slice(0, 80)}…` : p.field === 'entryType' ? ENTRY_LABEL[p.value as EntryType] ?? String(p.value) : String(p.value));

/** What the PDF prints that a template put there, left out with its reason (Run 4 W1.1, review R4-1-07). */
export function PdfLeftOut({ found }: { found: DetectedMetadata['placeholders'] }) {
  if (!found?.length) return null;
  return (
    <ul className="pdf-says small" aria-label="Left out of the PDF's details">
      {found.map((p) => (
        <li key={`${p.field} ${p.value}`}>
          <span className="muted">Left out, the {FIELD_NAME[p.field as ReadField] ?? p.field} “{p.value.slice(0, 120)}”:</span> {p.reason}.
        </li>
      ))}
    </ul>
  );
}

/** Values of the PDF that the paper does not have, each with a button that takes it into the form. */
export function PdfSays({ proposals, onUse }: { proposals: ReadProposal[]; onUse: (p: ReadProposal) => void }) {
  if (!proposals.length) return null;
  return (
    <ul className="pdf-says small" aria-label="From the PDF">
      {proposals.map((p) => (
        <li key={p.field}>
          <span className="muted">{p.sure ? 'The PDF gives' : 'Perhaps'} the {FIELD_NAME[p.field]}:</span> {shownValue(p)}{' '}
          <button type="button" className="link-btn" aria-label={`Use the ${FIELD_NAME[p.field]} from the PDF: ${shownValue(p)}`} onClick={() => onUse(p)}>Use</button>
        </li>
      ))}
    </ul>
  );
}
