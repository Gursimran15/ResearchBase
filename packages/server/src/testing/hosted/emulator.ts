import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import type { D1Database, R2Bucket } from '../../hosted/platform';

/**
 * Cloudflare's own emulator on this computer, without an account and without a network: the lookup of a visitor's place
 * and the statistics are switched off. One for each test file; each store asked for is a new, empty one.
 */
const MOST = 400;
const names = (p: string) => Array.from({ length: MOST }, (_, i) => `${p}${i}`);
let mf: Miniflare | null = null;
const taken = { d1: 0, r2: 0 };

const start = () => (mf ??= new Miniflare(convertV4MiniflareOptions({
  cf: false, telemetry: { enabled: false }, modules: true, script: 'export default { fetch() { return new Response(null, { status: 404 }); } }', compatibilityDate: '2026-12-01',
  d1Databases: names('DB'), r2Buckets: names('FILES'),
})));
const next = (what: 'd1' | 'r2') => { if (taken[what] >= MOST) throw new Error('more stores than the emulator was started with'); return taken[what]++; };
export async function newD1(): Promise<D1Database> { const m = start(); return (await m.getD1Database(`DB${next('d1')}`)) as unknown as D1Database; }
export async function newR2(): Promise<R2Bucket> { const m = start(); return (await m.getR2Bucket(`FILES${next('r2')}`)) as unknown as R2Bucket; }
export async function stopEmulator(): Promise<void> { await mf?.dispose(); mf = null; }
