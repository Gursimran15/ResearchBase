import { startTrial } from './trial';

/** `node trial.mjs <folder>`: a group server to try on this computer (trial.ts). */
startTrial(process.argv[2] ?? '').then((t) => {
  process.stdout.write(`ResearchBase trial server, for this computer only.

  Address of the server:  ${t.origin}
  Sign-in code:           ${t.code}

In ResearchBase, create the group with this address; the browser asks for the code.
Anyone who uses this computer could reach the server, so keep the code to yourself.
Keep this window open while you use the group. Ctrl+C stops the server; the group stays in the folder.
`);
}).catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
