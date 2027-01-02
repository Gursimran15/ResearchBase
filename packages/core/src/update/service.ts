import { defaultChannel, parseVersion, type UpdateTarget } from '@researchbase/domain/update/version';
import type { UpdateSettings, UpdateView } from '@researchbase/domain/update/view';
import { RefusedError } from '../service/errors';
import type { UpdateOffer, Updater } from './updater';

/**
 * The updater as the window uses it (ADR 0064 §6 and §9, REQ-UPD-01 to 06): a check by hand, or automatic once a day
 * when the person turned that on; the download of the offered file; and installing it, which backs up every database
 * first and then hands the checked file to the main process. What each step ended with is said in words.
 */
export interface InstallRequest {
  path: string;
  target: UpdateTarget;
  sha256: string;
  size: number;
  version: string;
}

export type InstallAnswer = { guide: string } | void;

export interface UpdateServiceOptions {
  updater: Updater;
  running: string;
  target: UpdateTarget | null;
  keys: boolean;
  settings: () => UpdateSettings;
  /** The last check's time, kept across starts. */
  lastCheck: () => string | null;
  setLastCheck: (at: string) => void;
  now: () => string;
  /** Backs up every database before the installer starts (§9.5); returns where. */
  /** The backup before an update: its folder, and each group's database left out of it (review R7-3b-05). */
  backup: (version: string) => Promise<{ dir: string; notCopied: readonly string[] }>;
  /**
   * The main process, which alone starts an installer (§9.4); absent where there is none (tests of the core alone).
   * Returns a guide where the person finishes it (macOS, the ZIP); nothing where the installer runs and the program ends.
   */
  install?: (r: InstallRequest) => Promise<InstallAnswer>;
  /** How the update before this start ended, as main found it (§9.7); shown until the next step. */
  previous?: UpdateView['said'];
  /** The version an automatic check last told of, kept across starts; `tell` tells of a newer one once. */
  told?: () => string | null;
  tell?: (version: string) => void;
  changed: () => void;
  log: (e: unknown) => void;
}

/** A few minutes after the start, then at most once a day (ADR 0064 §1). */
export const FIRST_AUTO_CHECK_MS = 3 * 60_000;
export const DAY_MS = 24 * 3600_000;

export class UpdateService {
  private busy: UpdateView['busy'] = null;
  private offer: UpdateOffer | null = null;
  private ready: string | null = null;
  private said: UpdateView['said'];
  /** Whether the last check did not reach GitHub (review R7-3b-04). */
  private checkMissed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly o: UpdateServiceOptions) {
    this.said = o.previous ?? null;
  }

  get view(): UpdateView {
    const s = this.o.settings();
    const running = parseVersion(this.o.running);
    return {
      running: this.o.running,
      target: this.o.target,
      channel: s.channel ?? (running ? defaultChannel(running) : 'stable'),
      chosen: s.channel,
      auto: s.auto,
      lastCheck: this.o.lastCheck(),
      lastCheckMissed: this.checkMissed,
      busy: this.busy,
      offer: this.offer ? { version: this.offer.version, notes: this.offer.notes, fileName: this.offer.file.name, size: this.offer.file.size, ready: this.ready !== null } : null,
      said: this.said,
      page: this.o.updater.page,
      keys: this.o.keys,
    };
  }

  private async step<T>(busy: NonNullable<UpdateView['busy']>, run: () => Promise<T>): Promise<T> {
    if (this.busy) throw new RefusedError(`ResearchBase is already ${this.busy === 'checking' ? 'checking for updates' : this.busy === 'downloading' ? 'downloading an update' : 'installing an update'}. Wait for it to finish.`);
    this.busy = busy;
    this.o.changed();
    try {
      return await run();
    } finally {
      this.busy = null;
      this.o.changed();
    }
  }

  /** A check, by hand or automatic. */
  async check(): Promise<UpdateView> {
    return this.step('checking', async () => {
      const r = await this.o.updater.check(this.view.channel);
      this.o.setLastCheck(this.o.now());
      this.checkMissed = r.kind === 'later';
      if (r.kind === 'offer') {
        if (this.offer?.version !== r.offer.version) this.ready = null;
        this.offer = r.offer;
        this.said = null;
      } else {
        this.offer = null;
        this.ready = null;
        this.said = r.kind === 'current'
          ? { kind: 'current', text: `ResearchBase ${r.running} is the newest version in the ${r.channel === 'stable' ? 'stable' : 'prerelease'} channel.` }
          : { kind: r.kind, text: r.why };
      }
      return this.view;
    });
  }

  async download(): Promise<UpdateView> {
    const offer = this.offer;
    if (!offer) throw new RefusedError('There is no update to download. Check for updates first.');
    return this.step('downloading', async () => {
      const r = await this.o.updater.download(offer);
      if (r.kind === 'ready') {
        this.ready = r.path;
        this.said = null;
      } else this.said = { kind: r.kind, text: r.why };
      return this.view;
    });
  }

  /**
   * Installs the downloaded file: every database is backed up first, then the main process is asked to start the
   * installer and quit. A failure before the handoff changes nothing of the library and is said.
   */
  async install(): Promise<UpdateView> {
    const offer = this.offer;
    const path = this.ready;
    if (!offer || !path) throw new RefusedError('There is no downloaded update to install. Download it first.');
    if (!this.o.target || !this.o.install) throw new RefusedError('This copy of ResearchBase does not install updates itself. Download the new version from the releases page.');
    const target = this.o.target;
    const install = this.o.install;
    return this.step('installing', async () => {
      let backup: string;
      try {
        const made = await this.o.backup(offer.version);
        // A group's copy that could not be read is left out, and said: its group holds it (review R7-3b-05).
        backup = `${made.dir}${made.notCopied.length ? ` (without ${made.notCopied.length === 1 ? 'a group’s copy' : `${made.notCopied.length} groups’ copies`} on this computer, which could not be read: ${made.notCopied.join(', ')}; ${made.notCopied.length === 1 ? 'its group holds it' : 'their groups hold them'})` : ''}`;
      } catch (e) {
        this.o.log(e);
        this.said = { kind: 'failed', text: 'The backup before the update could not be made, so nothing was installed. Make room on the disk, or back up by hand in Settings, then try again.' };
        return this.view;
      }
      let answer: InstallAnswer;
      try {
        answer = await install({ path, target, sha256: offer.file.sha256, size: offer.file.size, version: offer.version });
      } catch (e) {
        // What happened is the main process's to say: after a package system's failure, whether anything was installed is
        // not known here (review R7-4-09).
        this.said = { kind: 'failed', text: `${e instanceof Error && e.message ? e.message : 'The update could not be started. Nothing was installed.'} The backup made before it is at ${backup}.` };
        return this.view;
      }
      this.said = answer?.guide
        ? { kind: 'guided', text: `${answer.guide} A backup made before it is at ${backup}.` }
        : { kind: 'started', text: `Installing ResearchBase ${offer.version}. ResearchBase closes and starts again when it is done. A backup made before it is at ${backup}.` };
      return this.view;
    });
  }

  /** Starts automatic checks where the person turned them on; the first a few minutes after the start. */
  start(): void {
    this.stop();
    if (!this.o.settings().auto || !this.o.keys) return;
    const last = Date.parse(this.o.lastCheck() ?? '');
    const due = Number.isFinite(last) ? Math.max(FIRST_AUTO_CHECK_MS, last + DAY_MS - Date.parse(this.o.now())) : FIRST_AUTO_CHECK_MS;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.o.settings().auto) return;
      this.check()
        .then((v) => {
          if (v.offer && v.offer.version !== this.o.told?.()) this.o.tell?.(v.offer.version);
        })
        .catch((e: unknown) => this.o.log(e))
        .finally(() => this.start());
    }, Math.min(due, DAY_MS));
    this.timer.unref?.();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
