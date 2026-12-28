// Makes the videos again from recordings already made: node tutorials/assemble-cli.ts <id>... [--webm] [--walkthrough]
// With --walkthrough-only, the videos already made are only joined into the walkthrough.
import { assemble, walkthrough } from './assemble.ts';
const args = process.argv.slice(2);
const ids = args.filter((a) => !a.startsWith('--'));
for (const id of args.includes('--walkthrough-only') ? [] : ids) {
  const made = assemble(id, { webm: args.includes('--webm') });
  console.log(`${id}: ${made.mp4}, ${made.seconds.toFixed(1)} s, ${made.chapters.length} chapters, ${made.cues.length} captions, ${made.wordsPerMinute} words a minute`);
}
if (args.includes('--walkthrough') || args.includes('--walkthrough-only')) console.log(walkthrough(ids));
