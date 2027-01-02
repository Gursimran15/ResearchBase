/// <reference types="node" />
/**
 * Every line the tutorials say that is written out in full, as the narrator is asked to say it, one JSON object a
 * line: {"video", "caption", "spoken"}. The narration is made and checked from this list before anything is recorded
 * (tools/tutorials/narrate.py prepare); a line built while recording (a version number) is made then.
 *   node tutorials/lines.ts > lines.jsonl        (from apps/desktop)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spoken } from './speech.ts';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const unescape = (s: string) => s.replace(/\\(.)/g, '$1');
const SAY = /\bsay(?:\(\s*|:\s*)(?:'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g;

export function linesOf(source: string): string[] {
  const constants = new Map([...source.matchAll(/const (\w+) = '([^']*)';/g)].map((m) => [m[1]!, m[2]!]));
  const out: string[] = [];
  for (const m of source.matchAll(SAY)) {
    let text = unescape(m[1] ?? m[2] ?? '');
    text = text.replace(/\$\{(\w+)\}/g, (all, name: string) => constants.get(name) ?? all);
    if (!text.includes('${')) out.push(text);
  }
  return out;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/').replace(/^\//, '')}`) {
  const seen = new Set<string>();
  const files = fs.readdirSync(path.join(here, 'scripts')).filter((f) => /^(\d\d-.*|intro)\.tutorial\.ts$/.test(f)).sort();
  const sources = [...files.map((f) => [f.slice(0, 2), path.join(here, 'scripts', f)]), ['tours', path.join(here, '..', 'src', 'tours', 'tours.ts')]];
  for (const [video, file] of sources) {
    for (const caption of linesOf(fs.readFileSync(file!, 'utf8'))) {
      const said = spoken(caption);
      if (seen.has(said)) continue;
      seen.add(said);
      process.stdout.write(JSON.stringify({ video, caption, spoken: said }) + '\n');
    }
  }
}
