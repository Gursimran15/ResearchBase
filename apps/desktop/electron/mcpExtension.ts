import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { PipeClient, readConnection } from '@researchbase/core/mcp/client';
import { lineReader } from '@researchbase/core/mcp/frames';
import { NOT_SERVING } from '@researchbase/core/mcp/serve';
import { answerLine } from '@researchbase/core/mcp/stdio';
import type { ToolName } from '@researchbase/core/mcp/tools';
import { dataRoot } from './paths';

/**
 * The script of the desktop extension (ADR 0051 §6), run by an AI application on this computer such as Claude Desktop,
 * with its own Node.js. It holds no data and opens no file of the library: it reads the connection file that a running
 * ResearchBase wrote, joins that pipe only after ResearchBase has proved itself, and passes the four tools' calls on.
 * Its standard output carries protocol messages only; anything else goes to standard error.
 */
const root = process.env.RESEARCHBASE_FOLDER?.trim() ? path.resolve(process.env.RESEARCHBASE_FOLDER) : dataRoot();
let link: PipeClient | null = null;

function connect(): PipeClient {
  if (link) return link;
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'mcp-connection.json'), 'utf8'); } catch { throw new Error('not serving'); }
  const info = readConnection(text);
  if (!info) throw new Error('not serving');
  const socket = net.connect(info.pipe);
  const client = new PipeClient({ write: (l) => { socket.write(l); }, close: () => socket.destroy() }, info);
  socket.on('data', client.feed);
  socket.on('error', () => client.fail('pipe'));
  socket.on('close', () => { client.fail('closed'); if (link === client) link = null; });
  client.ready.catch(() => { if (link === client) link = null; });
  link = client;
  return client;
}

const core = {
  call: async (name: ToolName, args: unknown) => {
    // One try again on a fresh connection, for a ResearchBase that started again since the last call.
    // The connection given up is closed first, so that it holds no place of ResearchBase's four (review R4-M7-08).
    try { return await connect().call(name, args); } catch { link?.fail('again'); link = null; return connect().call(name, args); }
  },
};

let queue = Promise.resolve();
const read = lineReader((line) => {
  queue = queue.then(async () => {
    const answer = await answerLine(line, core, NOT_SERVING);
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  }).catch((e: unknown) => { process.stderr.write(`researchbase: ${e instanceof Error ? e.message : 'error'}\n`); });
}, () => { process.stderr.write('researchbase: a message was too long\n'); process.exit(1); });
process.stdin.on('data', read);
process.stdin.on('end', () => process.exit(0));
