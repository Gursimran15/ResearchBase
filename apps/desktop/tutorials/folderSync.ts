import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * A stand-in for a provider's application in the videos of groups in a shared folder: it keeps each computer's copy of
 * the group's folder in step with the others, every half second, as Google Drive for desktop or OneDrive would once
 * they have copied a change. A computer can be taken offline: its copy is then left alone until it comes back. It is a
 * simulation, and the videos say so: nothing here reaches Google, Microsoft or any network. (The tests use the fuller
 * stand-in of `packages/core/src/folder/testing/standIn.ts`, with its faults.)
 */
export class FolderSync {
  private readonly roots: Readonly<Record<string, string>>;
  private readonly cloud = new Map<string, { hash: string; bytes: Buffer }>();
  private readonly known = new Map<string, Map<string, string>>();
  private readonly offline = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(roots: Readonly<Record<string, string>>) {
    this.roots = roots;
    for (const [name, root] of Object.entries(roots)) {
      fs.mkdirSync(root, { recursive: true });
      this.known.set(name, new Map());
    }
  }

  /** Copies every half second until `stop`. */
  start(ms = 500): void {
    this.timer ??= setInterval(() => { try { this.step(); } catch { /* a file being written: the next step takes it */ } }, ms);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setOffline(name: string, offline: boolean): void {
    if (offline) this.offline.add(name);
    else this.offline.delete(name);
  }

  /** One round: what each computer online changed goes up, then down to every computer online. */
  step(): void {
    const online = Object.keys(this.roots).filter((n) => !this.offline.has(n));
    for (const name of online) {
      const known = this.known.get(name)!;
      const here = this.files(this.roots[name]!);
      for (const [rel, bytes] of here) {
        const hash = createHash('sha256').update(bytes).digest('hex');
        if (known.get(rel) !== hash) {
          this.cloud.set(rel, { hash, bytes });
          known.set(rel, hash);
        }
      }
      for (const rel of [...known.keys()]) {
        if (!here.has(rel)) {
          this.cloud.delete(rel);
          known.delete(rel);
        }
      }
    }
    for (const name of online) {
      const known = this.known.get(name)!;
      const root = this.roots[name]!;
      for (const [rel, { hash, bytes }] of this.cloud) {
        if (known.get(rel) === hash) continue;
        const to = path.join(root, rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        const temp = path.join(path.dirname(to), `.sync-${process.pid}-${path.basename(to)}`);
        fs.writeFileSync(temp, bytes);
        fs.renameSync(temp, to);
        known.set(rel, hash);
      }
      for (const rel of [...known.keys()]) {
        if (!this.cloud.has(rel)) {
          fs.rmSync(path.join(root, rel), { force: true });
          known.delete(rel);
        }
      }
    }
  }

  /** The files of a copy, by their path inside it; files being written (ResearchBase's and this stand-in's) are left. */
  private files(root: string): Map<string, Buffer> {
    const out = new Map<string, Buffer>();
    if (!fs.existsSync(root)) return out;
    for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || e.name.startsWith('~rb-') || e.name.startsWith('.sync-')) continue;
      const full = path.join(e.parentPath, e.name);
      out.set(path.relative(root, full).split(path.sep).join('/'), fs.readFileSync(full));
    }
    return out;
  }
}
