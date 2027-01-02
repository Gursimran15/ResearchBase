/**
 * What the narrator says for words a speech synthesiser reads badly. The captions keep the written form; only the
 * spoken text changes. Whole words only, case-sensitive, applied in order.
 */
const SPOKEN: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(\d+)\.(\d+)\.(\d+)\.(\d+)\b/g, '$1 dot $2 dot $3 dot $4'],
  [/\b(\d+)\.(\d+)\.(\d+)-rc\.(\d+)\b/g, '$1 point $2 point $3, release candidate $4'],
  [/\b(\d+)\.(\d+)\.(\d+)\b/g, '$1 point $2 point $3'],
  [/\bResearchBase\b/g, 'Research Base'],
  [/\bBibLaTeX\b/g, 'bib lay tech'],
  [/\bBibTeX\b/g, 'bib tech'],
  [/\bLaTeX\b/g, 'lay tech'],
  [/\barXiv\b/g, 'archive'],
  [/\bDOIs\b/g, 'D O Eyes'],
  [/\bDOI\b/g, 'D O I'],
  [/\bRIS\b/g, 'R I S'],
  [/\bCSL-JSON\b/g, 'C S L Jason'],
  [/\bJSON\b/g, 'Jason'],
  [/\bPDFs\b/g, 'P D Fs'],
  [/\bOpenAlex\b/g, 'Open Alex'],
  [/\bCrossref\b/g, 'Cross ref'],
  [/\bOllama\b/g, 'Oh lama'],
  [/\bCtrl\b/g, 'Control'],
  [/\bAI\b/g, 'A I'],
  [/\bURL\b/g, 'U R L'],
  [/\bMCP\b/g, 'M C P'],
  [/\bWebDAV\b/g, 'web dav'],
  [/\bOneDrive\b/g, 'One Drive'],
  [/\bSharePoint\b/g, 'Share Point'],
  [/\be\.g\.\s/g, 'for example, '],
  [/\bi\.e\.\s/g, 'that is, '],
  [/\s*›\s*/g, ', then '],
  [/…/g, ''],
];

export function spoken(caption: string): string {
  let s = caption;
  for (const [re, said] of SPOKEN) s = s.replace(re, said);
  return s.replace(/\s+/g, ' ').trim();
}

/** Words of a caption, for the speaking rate. */
export function words(caption: string): number {
  return caption.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}
