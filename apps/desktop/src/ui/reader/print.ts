import type { PDFDocumentProxy } from 'pdfjs-dist';

/** The most pages printed at once, so that the document handed to the print window stays within its limit. */
export const MOST_PRINTED_PAGES = 300;
/** Pixels per PDF point: 2 gives 144 dots per inch, sharp enough for text on paper. */
const SCALE = 2;

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A self-contained page for the print window: no script, no outside address (the window allows neither). */
export function printDocument(title: string, body: string, css = ''): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(title)}</title><style>@page{margin:0}html,body{margin:0;padding:0}${css}</style></head><body>${body}</body></html>`;
}

/**
 * A PDF's pages as pictures drawn by PDF.js, one printed page each (Run 4 W7). What is drawn is what the reader shows;
 * the marks are not printed.
 */
export async function paperPrintHtml(pdf: PDFDocumentProxy, title: string, progress: (done: number, total: number) => void = () => {}): Promise<string> {
  const total = Math.min(pdf.numPages, MOST_PRINTED_PAGES);
  const pages: string[] = [];
  const canvas = document.createElement('canvas');
  for (let n = 1; n <= total; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: SCALE });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The pages could not be drawn for printing. Try again, or open the PDF in another program to print it.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas } as Parameters<typeof page.render>[0]).promise;
    const [w, h] = [viewport.width / SCALE, viewport.height / SCALE];
    pages.push(`<div class="p" style="width:${w}pt;height:${h}pt"><img alt="Page ${n}" src="${canvas.toDataURL('image/jpeg', 0.9)}"></div>`);
    page.cleanup();
    progress(n, total);
  }
  return printDocument(title, pages.join(''), '.p{page-break-after:always;break-after:page;overflow:hidden}.p:last-child{page-break-after:auto;break-after:auto}.p img{width:100%;height:100%;display:block}');
}

/** A page of text (a wiki page, a text document) as it is shown, without the application around it. */
export function textPrintHtml(title: string, html: string): string {
  return printDocument(title, `<main>${html}</main>`, '@page{margin:18mm}body{font:11pt/1.5 Georgia,serif;color:#000}main{max-width:none}h1,h2,h3{font-family:system-ui,sans-serif;break-after:avoid}img,svg{max-width:100%}a{color:inherit}pre,code{font-family:Consolas,monospace;font-size:9.5pt;white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #999;padding:2px 6px}button{display:none}');
}

/** Removes what must not reach the print window from a copy of shown HTML: scripts, handlers, outside addresses. */
export function cleanForPrint(root: Element): string {
  const copy = root.cloneNode(true) as Element;
  // A part of a page drawn from a file shared for internal reading alone is read in ResearchBase, not printed (R7-2-01).
  for (const el of copy.querySelectorAll('img[data-internal-reading]')) {
    const words = copy.ownerDocument.createElement('em');
    words.textContent = `[${el.getAttribute('alt') || 'A part of a page'}: from a file shared for internal reading only, not printed.]`;
    el.replaceWith(words);
  }
  // A link of a page is a button; its words are part of the text and are printed as such (found with review R4-2-10).
  for (const el of copy.querySelectorAll('button.wikilink')) {
    const words = copy.ownerDocument.createElement('span');
    words.textContent = el.textContent;
    el.replaceWith(words);
  }
  for (const el of copy.querySelectorAll('script, iframe, object, embed, link, style, input, textarea, select, button, [contenteditable]')) {
    if (el.matches('[contenteditable]')) { el.removeAttribute('contenteditable'); continue; }
    el.remove();
  }
  for (const el of copy.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name)) el.removeAttribute(a.name);
      else if ((a.name === 'src' || a.name === 'href' || a.name === 'srcset') && !/^(data:|#)/i.test(a.value)) el.removeAttribute(a.name);
    }
  }
  return copy.innerHTML;
}

/** Why a paper is not printed here, or null (R7-2-01). */
export function printRefused(wv: { group?: unknown } | undefined, pdf: { internalOnly: boolean } | null): string | null {
  if (!wv?.group) return null;
  if (!pdf) return 'A group’s paper is printed from its PDF, which is not open here.';
  return pdf.internalOnly ? 'This file is shared for internal reading in its project only. It is read in ResearchBase and not printed.' : null;
}
