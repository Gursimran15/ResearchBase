import { describe, expect, it } from 'vitest';
import { keyProtection, protectionAnew } from './systemWords';
import { deviceKeyProblem } from './keySignIn';

describe('the words for what protects keys (D-130)', () => {
  it('name the system the person has, and no other', () => {
    const others: Record<string, RegExp> = { win32: /macOS|keyring/i, darwin: /Windows|keyring/i, linux: /Windows|macOS/ };
    const own: Record<string, RegExp> = { win32: /Windows/, darwin: /macOS/, linux: /keyring/ };
    for (const p of ['win32', 'darwin', 'linux'] as const) {
      for (const said of [keyProtection(p), protectionAnew(p)]) {
        expect(said).toMatch(own[p]!);
        expect(said).not.toMatch(others[p]!);
      }
    }
  });

  it('name no system where it is not known', () => {
    for (const said of [keyProtection('freebsd'), protectionAnew('freebsd')]) expect(said).not.toMatch(/Windows|macOS|GNOME|KDE/);
  });

  it('are what the refusal of a key without protection says, on this computer', () => {
    expect(deviceKeyProblem({ code: 'no-protection' })!.message).toContain(`${keyProtection()} is not available here`);
    expect(deviceKeyProblem({ code: 'unreadable' })!.message).not.toMatch(/Windows|macOS/);
  });
});
