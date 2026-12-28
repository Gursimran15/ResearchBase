/** KaTeX with its style and fonts, from the application itself. Loaded when the first formula is shown. */
import katex from 'katex';
import 'katex/dist/katex.min.css';

/** A longer formula is shown as source: one could keep the window busy for a long time. */
export const LONGEST = 5_000;
/** A command defined in a formula can make a short one endless. Without one, how far it grows is bounded by its length. */
const DEFINES = /\\(?:[egx]?def|let|futurelet|(?:re)?newcommand|providecommand|global|long)(?![a-zA-Z])/;

/** Deeper than any derivation goes: hundreds of roots or fractions inside each other took two seconds to draw (review M38, scenario 7). */
export const DEEPEST = 60;
export function depthOf(tex: string): number {
  let deepest = 0;
  let now = 0;
  for (const [t] of tex.matchAll(/\\(?:left|begin|right|end)(?![a-zA-Z])|\\[^]|[{}]/g)) {
    if (t === '{' || t === '\\left' || t === '\\begin') deepest = Math.max(deepest, ++now);
    else if (t === '}' || t === '\\right' || t === '\\end') now--;
  }
  return deepest;
}

/**
 * Builds the formula inside an element. A page can come from somebody else, so nothing in a formula may open an
 * address, load a picture or set styles (`trust`), and how far it grows is limited. Throws what it cannot read.
 */
export function drawTex(tex: string, into: HTMLElement, display: boolean): void {
  if (tex.length > LONGEST) throw new Error('This formula is too long to be drawn.');
  if (DEFINES.test(tex)) throw new Error('A formula that defines commands of its own is not drawn.');
  if (depthOf(tex) > DEEPEST) throw new Error('This formula has too many parts inside each other to be drawn.');
  katex.render(tex, into, { displayMode: display, trust: false, strict: 'ignore', throwOnError: true, maxExpand: 20_000, maxSize: 20, output: 'htmlAndMathml' });
}
