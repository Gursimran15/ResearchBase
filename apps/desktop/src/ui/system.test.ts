import { describe, expect, it } from 'vitest';
import { sh, systemOf, TERMINAL } from './system';
import { deployCommand } from './groups/ServerWizard';

describe('the person’s system, for what they do outside the application (ADR 0056)', () => {
  it('is known from the browser’s platform, and Windows where it does not say', () => {
    expect(systemOf('MacIntel')).toBe('mac');
    expect(systemOf('Linux x86_64')).toBe('linux');
    expect(systemOf('Win32')).toBe('windows');
    expect(systemOf('')).toBe('windows');
  });

  it('quotes a folder for a POSIX shell literally, also with a quote, a space and a dollar sign in it', () => {
    expect(sh("/home/ann/Servers/Ann's $HOME")).toBe(`'/home/ann/Servers/Ann'\\''s $HOME'`);
  });

  it('gives the deploy script in the shell of each system, and names that shell', () => {
    expect(deployCommand("D:\\Servers\\Ann's\\reading-group", 'windows')).toBe("Set-Location -LiteralPath 'D:\\Servers\\Ann''s\\reading-group'\nnode deploy.mjs");
    expect(deployCommand("/Users/ann/Ann's/reading-group", 'mac')).toBe(`cd '/Users/ann/Ann'\\''s/reading-group'\nnode deploy.mjs`);
    expect(deployCommand('/home/ann/reading-group', 'linux')).toBe(`cd '/home/ann/reading-group'\nnode deploy.mjs`);
    expect(TERMINAL.windows.openIn).toContain('File Explorer');
    expect(TERMINAL.mac.openIn).toContain('Finder');
    expect(TERMINAL.linux.openIn).not.toMatch(/File Explorer|Finder|PowerShell/);
  });
});
