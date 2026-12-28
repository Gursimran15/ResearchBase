// Bundles the main process, the preload and the core host into dist-electron/ (CommonJS, as Electron loads them).
import { build } from 'rolldown';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'dist-electron');
const entries = { main: 'main.ts', preload: 'preload.ts', core: 'coreHost.ts', extractor: 'extractorHost.ts', 'researchbase-mcp': 'mcpExtension.ts' };
for (const [name, file] of Object.entries(entries)) {
  await build({
    input: path.join(here, file),
    platform: 'node',
    external: ['electron', /^node:/],
    logLevel: 'warn',
    output: { file: path.join(out, `${name}.cjs`), format: 'cjs', sourcemap: true },
  });
}
// PDF.js's character maps, standard fonts and decoders, read by the extractor from disk (never fetched).
const pdfjs = path.dirname(path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist'))));
// PDF.js's QuickJS (document scripts) is never enabled, so it is not shipped in the served folder (review M8-08). The
// folder is generated output: rebuilt whole, so a file dropped here does not linger from an earlier build.
fs.rmSync(path.join(out, 'pdfjs'), { recursive: true, force: true });
for (const sub of ['cmaps', 'standard_fonts', 'wasm']) {
  fs.cpSync(path.join(pdfjs, sub), path.join(out, 'pdfjs', sub), { recursive: true, filter: (src) => !/quickjs|liberation/i.test(path.basename(src)) });
}
// PDF.js brings Liberation Sans 1, under the GPL 2. Version 2 has the same widths and is under the Open Font License
// (docs/adr/0039-installer-and-licences.md): https://github.com/liberationfonts/liberation-fonts, release 2.1.5, unchanged.
fs.cpSync(path.join(here, 'fonts'), path.join(out, 'pdfjs', 'standard_fonts'), { recursive: true });
console.log(`built ${Object.keys(entries).length} bundles in ${path.relative(process.cwd(), out) || out}`);

// The desktop extension for an AI application on this computer (ADR 0051 §6): a zip of its manifest and the one script,
// stored without compression, made here with no dependency. Settings saves a copy where the person chooses.
const { crc32 } = await import('node:zlib');
const version = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8')).version;
const manifest = {
  manifest_version: '0.3',
  name: 'researchbase',
  display_name: 'ResearchBase library',
  version: version.replace(/-.*$/, ''),
  description: 'Reads the papers of your ResearchBase library that you shared with AI applications and its privacy rules allow, while ResearchBase runs and sharing is on. Read-only.',
  author: { name: 'ResearchBase contributors' },
  server: {
    type: 'node',
    entry_point: 'server/researchbase-mcp.cjs',
    mcp_config: { command: 'node', args: ['${__dirname}/server/researchbase-mcp.cjs'], env: { RESEARCHBASE_FOLDER: '${user_config.folder}' } },
  },
  tools: [
    { name: 'search_papers', description: 'Search the papers that may be read' },
    { name: 'get_paper', description: 'Details and abstract of a paper' },
    { name: 'read_passage', description: 'Up to 4,000 characters of one page' },
    { name: 'list_projects', description: 'Projects whose papers may be read' },
    { name: 'get_notes', description: 'Your shared notes and marked passages of a paper' },
  ],
  user_config: {
    folder: { type: 'directory', title: 'ResearchBase folder', description: 'Only if ResearchBase keeps its data somewhere other than usual. Leave empty otherwise.', required: false, default: '' },
  },
  // Only where serving was tried; macOS and Linux sockets are built but not tried (K-98, review R4-M7-10).
  compatibility: { platforms: ['win32'], runtimes: { node: '>=18.0.0' } },
};
function zip(files) {
  const parts = [];
  const central = [];
  let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0x00210000, 10); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26); local.writeUInt16LE(0, 28);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(0x0800, 8); head.writeUInt16LE(0, 10);
    head.writeUInt32LE(0x00210000, 12); head.writeUInt32LE(crc, 16); head.writeUInt32LE(data.length, 20); head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(n.length, 28); head.writeUInt32LE(at, 42);
    parts.push(local, n, data);
    central.push(head, n);
    at += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}
fs.writeFileSync(path.join(out, 'researchbase.mcpb'), zip([
  ['manifest.json', Buffer.from(JSON.stringify(manifest, null, 2))],
  ['server/researchbase-mcp.cjs', fs.readFileSync(path.join(out, 'researchbase-mcp.cjs'))],
]));
console.log('built the desktop extension researchbase.mcpb');
