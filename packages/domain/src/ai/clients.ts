/**
 * How AI applications on this computer start ResearchBase's script (ADR 0057, the owner's instruction of 2026-12-27:
 * both Claude Desktop and ChatGPT desktop). Claude Desktop installs the `.mcpb` extension, which carries the script and
 * runs it with its own Node.js. ChatGPT desktop and Codex start a local server over standard input and output from a
 * command, its arguments and its environment; the person pastes those. Pure: the core says where things are.
 */
export interface AiClientSetup {
  /** The script, written by ResearchBase to a fixed place outside the library. */
  script: string;
  /** The folder of ResearchBase's data, which the script reads the connection file from. */
  folder: string;
  command: 'node';
  args: string[];
  env: { RESEARCHBASE_FOLDER: string };
  /** The Node.js the script needs, when an application runs it with the computer's own. */
  node: string;
}

export const SERVER_NAME = 'researchbase';
/** As in the `.mcpb` manifest's `runtimes`. */
export const NODE_NEEDED = '18 or later';

export function setupFor(script: string, folder: string): AiClientSetup {
  return { script, folder, command: 'node', args: [script], env: { RESEARCHBASE_FOLDER: folder }, node: NODE_NEEDED };
}

/** A TOML basic string: JSON's escapes are TOML's for every character a path can hold. */
const tomlString = (s: string): string => JSON.stringify(s);

/** For Codex, and ChatGPT desktop where it reads Codex's `config.toml`: one `[mcp_servers.researchbase]` table. */
export function codexToml(s: AiClientSetup): string {
  return [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${tomlString(s.command)}`,
    `args = [${s.args.map(tomlString).join(', ')}]`,
    `env = { RESEARCHBASE_FOLDER = ${tomlString(s.env.RESEARCHBASE_FOLDER)} }`,
  ].join('\n');
}

/** For an application whose settings take JSON in the common `mcpServers` form (Claude Desktop without the extension among them). */
export function mcpServersJson(s: AiClientSetup): string {
  return JSON.stringify({ mcpServers: { [SERVER_NAME]: { command: s.command, args: s.args, env: s.env } } }, null, 2);
}

/** For a form with one field each, as ChatGPT desktop's *Add server* asks: the values to type in. */
export function formFields(s: AiClientSetup): { label: string; value: string }[] {
  return [
    { label: 'Name', value: SERVER_NAME },
    { label: 'Type', value: 'STDIO' },
    { label: 'Command', value: s.command },
    { label: 'Arguments', value: s.args.join(' ') },
    { label: 'Environment variable', value: `RESEARCHBASE_FOLDER=${s.env.RESEARCHBASE_FOLDER}` },
  ];
}
