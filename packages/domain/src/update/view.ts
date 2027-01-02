import type { UpdateChannel, UpdateTarget } from './version';

/**
 * What the window shows of updates (ADR 0064 §6, REQ-UPD-01): the running version, the channel, whether checks are
 * automatic, the last check, the newest signed release found and what the last step ended with, in words.
 */
export interface UpdateView {
  running: string;
  /** How this copy was installed; null where it was not installed from a release file (a development run). */
  target: UpdateTarget | null;
  /** The channel in use: the one chosen, else the default for the running version. */
  channel: UpdateChannel;
  /** The channel the person chose; null: the default. */
  chosen: UpdateChannel | null;
  /** Automatic checks, at most once a day; off by default. */
  auto: boolean;
  lastCheck: string | null;
  /** Whether the last check in this run did not reach GitHub; a download's failure does not count (review R7-3b-04). */
  lastCheckMissed: boolean;
  busy: 'checking' | 'downloading' | 'installing' | null;
  /** The newest signed release above this one; `ready` once its file is downloaded and checked. */
  offer: { version: string; notes: string; fileName: string; size: number; ready: boolean } | null;
  /**
   * What the last step ended with. `started`: the installer runs and ResearchBase closes; `guided`: the person finishes
   * it, as `text` says (macOS, the ZIP). At a start, how the update before it ended.
   */
  said: { kind: 'current' | 'later' | 'refused' | 'failed' | 'started' | 'guided'; text: string } | null;
  /** The releases page, to download by hand. */
  page: string;
  /** Whether this build carries any key to check updates with. */
  keys: boolean;
}

/** The settings of updates; `channel` null: the default for the running version. */
export interface UpdateSettings {
  channel: UpdateChannel | null;
  auto: boolean;
}

export const DEFAULT_UPDATE_SETTINGS: UpdateSettings = { channel: null, auto: false };
