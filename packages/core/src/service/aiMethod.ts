import fs from 'node:fs';
import path from 'node:path';
import { METHOD, methodWith, type Method } from '@researchbase/domain/ai/method';

const MAX_BYTES = 200_000;

interface Current {
  method: Method;
  /** Whether the person's file is in use, wholly or in part. */
  own: boolean;
  problems: string[];
}
const BUILT_IN: Current = { method: METHOD, own: false, problems: [] };

/**
 * The instructions to a model as the person changed them (READ-PRIN-05): `ai/method.json` in the data folder. It is
 * read again when it has changed, so an edit counts at the next request. Parts that cannot be used are named, and the
 * built-in ones stand in their place.
 */
export class OwnMethod {
  private seen: { stamp: string; current: Current } | null = null;

  constructor(private readonly dataDir: () => string) {}

  get where(): string {
    return path.join(this.dataDir(), 'ai', 'method.json');
  }

  current(): Current {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(this.where);
    } catch {
      return BUILT_IN;
    }
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (this.seen?.stamp !== stamp) this.seen = { stamp, current: this.read(stat) };
    return this.seen.current;
  }

  private read(stat: fs.Stats): Current {
    const not = (why: string): Current => ({ ...BUILT_IN, problems: [why] });
    if (!stat.isFile()) return not('It is not a file.');
    if (stat.size > MAX_BYTES) return not(`It is larger than ${MAX_BYTES / 1_000} KB.`);
    let given: unknown;
    try {
      given = JSON.parse(fs.readFileSync(this.where, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return not('It cannot be read or is not valid JSON.');
    }
    return { own: true, ...methodWith(given) };
  }

  /** The person's file as it is, for a backup; null without one. */
  text(): string | null {
    try {
      return fs.statSync(this.where).size <= MAX_BYTES ? fs.readFileSync(this.where, 'utf8') : null;
    } catch {
      return null;
    }
  }

  /** Puts the file of a backup in place. One that says something else is kept beside it under a name with `stamp`. */
  put(text: string, stamp: string): void {
    const now = this.text();
    if (now === text) return;
    fs.mkdirSync(path.dirname(this.where), { recursive: true });
    if (fs.existsSync(this.where)) fs.copyFileSync(this.where, path.join(path.dirname(this.where), `method-before-${stamp}.json`));
    fs.writeFileSync(`${this.where}.tmp`, text);
    fs.renameSync(`${this.where}.tmp`, this.where);
  }

  /** The built-in instructions as a file to change. One that is there already is left as it is. */
  copy(): void {
    fs.mkdirSync(path.dirname(this.where), { recursive: true });
    try {
      fs.writeFileSync(this.where, `${JSON.stringify(METHOD, null, 2)}\n`, { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}
