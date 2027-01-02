import fs from 'node:fs';
import path from 'node:path';
import { compareVersions, formatVersion, inChannel, manifestFileName, parseVersion, signatureFileName, type UpdateChannel, type UpdateTarget } from '@researchbase/domain/update/version';
import { GatewayFailedError } from '../net/gateway';
import { checkFile, checkOffered, MAX_MANIFEST_BYTES, MAX_SIGNATURE_BYTES, verifyManifest, type ManifestFile } from './manifest';
import { SMALL_READ_MS, type ListedRelease, type ReleaseAsset, type ReleaseSource } from './releases';
import type { UpdateKey } from './updateKeys';

/**
 * Checking for an update and downloading it (ADR 0064 §2, §3 and §9.1 to §9.4; REQ-UPD-01 to 03). Only the newest
 * release above the running version in the chosen channel is considered; it is offered only when its signed manifest
 * verifies under an accepted key and names its own version, above the running one, with a file for this installation.
 * A download is read no further than the signed size and kept only when its size and SHA-256 are the signed ones.
 */
export interface UpdateOffer {
  version: string;
  tag: string;
  notes: string;
  /** Which accepted key signed it. */
  keyId: string;
  file: ManifestFile;
  asset: ReleaseAsset;
}

export type CheckResult =
  | { kind: 'current'; running: string; channel: UpdateChannel }
  | { kind: 'offer'; offer: UpdateOffer }
  | { kind: 'later'; why: string; page: string }
  | { kind: 'refused'; version: string; why: string; page: string };

export type DownloadResult = { kind: 'ready'; path: string; offer: UpdateOffer } | { kind: 'refused' | 'later'; why: string; page: string };

export interface UpdaterOptions {
  source: ReleaseSource;
  keys: readonly UpdateKey[];
  /** The running version. */
  running: string;
  /** How this copy was installed, or null where it was not installed from a release file (a development run). */
  target: UpdateTarget | null;
  /** The folder downloads go to: `<data>/updates`. */
  dir: string;
}

export class Updater {
  private etag: string | undefined;
  private last: ListedRelease[] | undefined;

  constructor(private readonly o: UpdaterOptions) {}

  get page(): string {
    return this.o.source.page;
  }

  async check(channel: UpdateChannel): Promise<CheckResult> {
    const page = this.o.source.page;
    const running = parseVersion(this.o.running);
    if (!running) return { kind: 'refused', version: this.o.running, why: 'This version’s own number cannot be read, so no update is looked for.', page };
    let listing = await this.o.source.list(this.etag);
    if (listing.kind === 'unchanged' && !this.last) listing = await this.o.source.list();
    if (listing.kind === 'later') return { kind: 'later', why: listing.why, page };
    if (listing.kind === 'releases') {
      this.last = listing.releases;
      this.etag = listing.etag;
    }
    const releases = this.last ?? [];
    const newer = releases
      .filter((r) => !r.draft)
      .map((r) => ({ r, v: parseVersion(r.tag) }))
      .filter((x): x is { r: ListedRelease; v: NonNullable<typeof x.v> } => x.v !== null && x.r.tag === `v${formatVersion(x.v)}` && inChannel(x.v, channel) && compareVersions(x.v, running) > 0)
      .sort((a, b) => compareVersions(b.v, a.v));
    const top = newer[0];
    if (!top) return { kind: 'current', running: this.o.running, channel };
    const version = formatVersion(top.v);
    const refused = (why: string): CheckResult => ({ kind: 'refused', version, why, page });
    if (!this.o.target) return refused('This copy of ResearchBase was not installed from a release file, so it does not update itself. Download the new version from the releases page.');
    const asset = (name: string) => top.r.assets.find((a) => a.name === name);
    const m = asset(manifestFileName(version));
    const s = asset(signatureFileName(version));
    if (!m || !s) return refused(`The release ${top.r.tag} has no signed manifest, so it is not installed from here. It may be a version made before the updater.`);
    let manifestBytes: Uint8Array;
    let signatureBytes: Uint8Array;
    try {
      [manifestBytes, signatureBytes] = await Promise.all([this.o.source.read(m, MAX_MANIFEST_BYTES, SMALL_READ_MS), this.o.source.read(s, MAX_SIGNATURE_BYTES, SMALL_READ_MS)]);
    } catch (e) {
      return { kind: 'later', why: e instanceof Error ? e.message : 'The release could not be read. Try again later.', page };
    }
    const verified = verifyManifest(manifestBytes, signatureBytes, this.o.keys);
    if (!verified.ok) return refused(verified.why);
    const offered = checkOffered(verified.manifest, { tag: top.r.tag, version }, this.o.running, this.o.target);
    if (!offered.ok) return refused(offered.why);
    const a = asset(offered.file.name);
    if (!a) return refused(`The release ${top.r.tag} signs ${offered.file.name}, but does not carry it.`);
    return { kind: 'offer', offer: { version, tag: top.r.tag, notes: top.r.notes, keyId: verified.keyId, file: offered.file, asset: a } };
  }

  /**
   * The offered file, in `dir` under its signed name, only once its size and digest are the signed ones. What did not
   * pass is deleted; so is an earlier partial download of it. A file already there that passes is used again without
   * a download: an installer that did not finish is tried again with it (ADR 0064 §9.7).
   */
  /**
   * Removes the downloads of this version and older ones, which a finished update leaves (review R7-3-08): only files
   * under a release file's name, of a version parsed from it; a newer one is kept for an installer tried again.
   */
  tidy(): string[] {
    const running = parseVersion(this.o.running);
    let names: string[];
    try {
      names = fs.readdirSync(this.o.dir);
    } catch {
      return [];
    }
    const removed: string[] = [];
    for (const n of names) {
      const m = /^ResearchBase-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)-(?:windows|mac|linux)-[A-Za-z0-9_.-]+?(?:\.part)?$/.exec(n);
      const v = m && parseVersion(m[1]!);
      if (!running || !v || compareVersions(v, running) > 0) continue;
      try {
        fs.rmSync(path.join(this.o.dir, n), { force: true });
        removed.push(n);
      } catch {
        // Held by another program: tried again at the next start.
      }
    }
    return removed;
  }

  async download(offer: UpdateOffer, signal?: AbortSignal): Promise<DownloadResult> {
    const page = this.o.source.page;
    fs.mkdirSync(this.o.dir, { recursive: true });
    const final = path.join(this.o.dir, offer.file.name);
    const partial = `${final}.part`;
    fs.rmSync(partial, { force: true });
    try {
      if (fs.statSync(final).size === offer.file.size && checkFile(fs.readFileSync(final), offer.file).ok) return { kind: 'ready', path: final, offer };
    } catch {
      // Not there: downloaded below.
    }
    fs.rmSync(final, { force: true });
    let bytes: Uint8Array;
    try {
      if (signal?.aborted) throw new GatewayFailedError('Cancelled.', 'failed');
      bytes = await this.o.source.read(offer.asset, offer.file.size);
    } catch (e) {
      if (e instanceof GatewayFailedError && e.outcome === 'too-large') return { kind: 'refused', why: `The download was longer than the signed ${offer.file.size} bytes. It was stopped and deleted, and nothing was installed.`, page };
      return { kind: 'later', why: e instanceof Error ? e.message : 'The download did not finish. Try again later.', page };
    }
    const ok = checkFile(bytes, offer.file);
    if (!ok.ok) return { kind: 'refused', why: ok.why, page };
    fs.writeFileSync(partial, bytes);
    fs.renameSync(partial, final);
    return { kind: 'ready', path: final, offer };
  }
}
