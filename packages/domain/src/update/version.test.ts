import { compareVersions, defaultChannel, formatVersion, inChannel, parseVersion, releaseFileName, manifestFileName, signatureFileName, type Version } from './version';

const v = (s: string): Version => {
  const x = parseVersion(s);
  if (!x) throw new Error(`not a version: ${s}`);
  return x;
};

describe('versions of the updater (ADR 0064 §2, REQ-UPD-01)', () => {
  it('reads semantic versions, with or without v, and nothing else', () => {
    expect(v('1.0.0-rc.7')).toEqual({ major: 1, minor: 0, patch: 0, pre: ['rc', 7] });
    expect(v('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, pre: [] });
    expect(formatVersion(v('v1.0.0-rc.7'))).toBe('1.0.0-rc.7');
    for (const bad of ['', '1.0', '1.0.0.0', '01.0.0', '1.0.0-', '1.0.0-rc..1', '1.0.0-rc.01', '1.0.0+build', 'V1.0.0', ' 1.0.0', '1.0.0-rc_1', 'x1.0.0', '1.0.0-ü', 'vv1.0.0', '9999999999.0.0', '1.0.0-' + 'a'.repeat(70)]) {
      expect([bad, parseVersion(bad)]).toEqual([bad, null]);
    }
    expect(parseVersion(undefined as unknown as string)).toBeNull();
  });

  it('orders a prerelease below its release, numbers below words, and numbers as numbers', () => {
    const order = ['0.9.9', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0-rc.6', '1.0.0-rc.7', '1.0.0-rc.10', '1.0.0', '1.0.1', '1.1.0', '2.0.0'];
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < order.length; j++) {
        expect([order[i], order[j], Math.sign(compareVersions(v(order[i]!), v(order[j]!)))]).toEqual([order[i], order[j], Math.sign(i - j)]);
      }
    }
  });

  it('chooses the channel from the running version, and keeps prereleases out of Stable by their version only', () => {
    expect(defaultChannel(v('1.0.0-rc.6'))).toBe('prerelease');
    expect(defaultChannel(v('1.0.0'))).toBe('stable');
    expect(inChannel(v('1.0.0-rc.7'), 'stable')).toBe(false);
    expect(inChannel(v('1.0.0-rc.7'), 'prerelease')).toBe(true);
    expect(inChannel(v('1.0.0'), 'stable')).toBe(true);
    expect(inChannel(v('1.0.0'), 'prerelease')).toBe(true);
  });

  it('names the files as the release does', () => {
    expect(releaseFileName('1.0.0-rc.7', 'windows-installer')).toBe('ResearchBase-1.0.0-rc.7-windows-x64-setup.exe');
    expect(releaseFileName('1.0.0-rc.7', 'linux-appimage')).toBe('ResearchBase-1.0.0-rc.7-linux-x86_64.AppImage');
    expect(releaseFileName('1.0.0-rc.7', 'linux-deb')).toBe('ResearchBase-1.0.0-rc.7-linux-amd64.deb');
    expect(releaseFileName('1.0.0-rc.7', 'mac-arm64')).toBe('ResearchBase-1.0.0-rc.7-mac-arm64.dmg');
    expect(manifestFileName('1.0.0-rc.7')).toBe('ResearchBase-1.0.0-rc.7-release.json');
    expect(signatureFileName('1.0.0-rc.7')).toBe('ResearchBase-1.0.0-rc.7-release.json.sig');
  });
});
