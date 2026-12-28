import type { KnownLinks } from './usePaperLinks';

/** What has to be said before links can be taken for all there are; nothing where they are. */
export function LinksState({ links }: { links: KnownLinks }) {
  if (links.state === 'failed') return <p className="callout callout-warn small" role="alert">The links could not be read, so none are shown: {links.why} Close this view and open it again to try once more.</p>;
  if (links.state === 'asking') return <p className="muted small" role="status">Reading the links…</p>;
  return links.looking ? <p className="muted small" role="status">Reference lists are still being looked through. There may be more links.</p> : null;
}
