import fs from 'node:fs';
import path from 'node:path';

/**
 * Which of these words are in the files of a folder while ResearchBase has them open, the journal of its database
 * included: closing a database empties its journal and would hide what was left in it. SQLite locks the index of it.
 */
export function whileOpen(folder: string, words: readonly string[]): [file: string, word: string][] {
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('-shm')).flatMap((e) => {
    const bytes = fs.readFileSync(path.join(e.parentPath, e.name));
    return words.filter((w) => bytes.includes(w)).map((w): [string, string] => [e.name, w]);
  });
}
