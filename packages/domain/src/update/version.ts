/**
 * Versions and channels of the updater (D-236, ADR 0064 §2 and §9.1, REQ-UPD-01). A version is a semantic version
 * without build metadata, written with or without a leading `v`; a prerelease is below its release:
 * 1.0.0-rc.6 < 1.0.0-rc.7 < 1.0.0. Whether a release is a prerelease is read from its version string only, never from
 * what a release page says of it.
 */

export interface Version {
  major: number;
  minor: number;
  patch: number;
  /** Prerelease identifiers, numbers where they are numeric: `rc.7` is ['rc', 7]. Empty for a release. */
  pre: (string | number)[];
}

const NUMBER = /^(0|[1-9]\d{0,8})$/;
const IDENT = /^[0-9A-Za-z-]+$/;

/** A version, or null where the text is not one exactly. */
export function parseVersion(text: string): Version | null {
  if (typeof text !== 'string' || text.length > 64) return null;
  const s = text.startsWith('v') ? text.slice(1) : text;
  const dash = s.indexOf('-');
  const core = dash < 0 ? s : s.slice(0, dash);
  const rest = dash < 0 ? null : s.slice(dash + 1);
  const parts = core.split('.');
  if (parts.length !== 3 || !parts.every((p) => NUMBER.test(p))) return null;
  const pre: (string | number)[] = [];
  if (rest !== null) {
    const ids = rest.split('.');
    for (const id of ids) {
      if (!IDENT.test(id)) return null;
      if (/^\d+$/.test(id)) {
        if (!NUMBER.test(id)) return null;
        pre.push(Number(id));
      } else pre.push(id);
    }
  }
  return { major: Number(parts[0]), minor: Number(parts[1]), patch: Number(parts[2]), pre };
}

/** The version written as text, without `v`. */
export function formatVersion(v: Version): string {
  return `${v.major}.${v.minor}.${v.patch}${v.pre.length ? `-${v.pre.join('.')}` : ''}`;
}

/** Semantic-version precedence: negative when a is below b, zero when equal, positive when above. */
export function compareVersions(a: Version, b: Version): number {
  for (const k of ['major', 'minor', 'patch'] as const) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    if (i >= a.pre.length) return -1;
    if (i >= b.pre.length) return 1;
    const x = a.pre[i]!;
    const y = b.pre[i]!;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1;
    if (typeof x === 'number') return -1;
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export const isPrerelease = (v: Version): boolean => v.pre.length > 0;

/** *Stable* considers releases only; *Prerelease* every version. */
export type UpdateChannel = 'stable' | 'prerelease';

/** The channel when the person has not chosen one: *Prerelease* while the running version is itself one (ADR 0064 §2). */
export function defaultChannel(running: Version): UpdateChannel {
  return isPrerelease(running) ? 'prerelease' : 'stable';
}

export function inChannel(v: Version, channel: UpdateChannel): boolean {
  return channel === 'prerelease' || !isPrerelease(v);
}

/**
 * The file each kind of installation updates from, as the release names it (`tools/release_draft.py`):
 * `ResearchBase-<version>-<suffix>`.
 */
export type UpdateTarget = 'windows-installer' | 'windows-zip' | 'mac-arm64' | 'mac-x64' | 'linux-appimage' | 'linux-deb';

export const TARGET_SUFFIX: Record<UpdateTarget, string> = {
  'windows-installer': 'windows-x64-setup.exe',
  'windows-zip': 'windows-x64.zip',
  'mac-arm64': 'mac-arm64.dmg',
  'mac-x64': 'mac-x64.dmg',
  'linux-appimage': 'linux-x86_64.AppImage',
  'linux-deb': 'linux-amd64.deb',
};

/** The release file's exact name for a version and an installation. */
export const releaseFileName = (version: string, target: UpdateTarget): string => `ResearchBase-${version}-${TARGET_SUFFIX[target]}`;

/** The signed manifest's name and its signature's (ADR 0064 §9.1). */
export const manifestFileName = (version: string): string => `ResearchBase-${version}-release.json`;
export const signatureFileName = (version: string): string => `${manifestFileName(version)}.sig`;
