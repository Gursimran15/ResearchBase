import { adminCommand } from './admin';
import { startServer } from './start';

/** The group server on this computer (start.ts); with a command (`backup`, `restore`, …; admin.ts) it does that instead. */
const args = process.argv.slice(2);
(args.length
  ? adminCommand(args, process.env).then((said) => { process.stdout.write(said); })
  : startServer(process.env).then(({ listening }) => { process.stdout.write(`ResearchBase server listening on ${listening}\n`); })
).catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
