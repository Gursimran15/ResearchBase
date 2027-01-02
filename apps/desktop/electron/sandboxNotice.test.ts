import { relaunchArgs, SANDBOX_BUTTONS, SANDBOX_FLAG_BUTTONS, SANDBOX_FLAG_TITLE, SANDBOX_TITLE, sandboxOff, sandboxQuestion } from './sandboxNotice';

describe('Chromium\'s sandbox is never turned off in silence (ADR 0065 §6.3, D-242)', () => {
  const at = (o: Partial<Parameters<typeof sandboxOff>[0]>) => sandboxOff({ platform: 'linux', packaged: true, argv: ['/tmp/.mount_x/researchbase'], hasSwitch: () => false, appImage: true, userNamespaces: () => false, ...o });

  it('finds the sandbox off when the AppImage\'s AppRun added --no-sandbox, or anyone passed it', () => {
    expect(at({ argv: ['/tmp/.mount_x/researchbase', '--no-sandbox'] })).toBe('appimage');
    expect(at({ hasSwitch: (s) => s === 'no-sandbox' })).toBe('appimage');
    expect(at({ argv: ['/opt/ResearchBase/researchbase', '--no-sandbox'], appImage: false })).toBe('flag');
  });

  it('knows --no-sandbox in each form Chromium takes, and nothing that only begins like it (review R7-4-07)', () => {
    for (const a of ['--no-sandbox', '--no-sandbox=1', '--no-sandbox=']) expect(at({ argv: ['x', a], appImage: false })).toBe('flag');
    for (const a of ['--no-sandboxes', '--disable-gpu-sandbox', '-no-sandbox']) expect(at({ argv: ['x', a], appImage: false })).toBeNull();
  });

  it('tells AppRun\'s flag from one the person gave an AppImage, by AppRun\'s own test (review R7-4-07)', () => {
    let asked = 0;
    const userNamespaces = () => { asked++; return true; };
    expect(at({ argv: ['x', '--no-sandbox'], userNamespaces })).toBe('flag');
    expect(asked).toBe(1);
    // The test is not made when nothing needs it.
    expect(at({ userNamespaces })).toBeNull();
    expect(at({ argv: ['x', '--no-sandbox'], appImage: false, userNamespaces })).toBe('flag');
    expect(asked).toBe(1);
  });

  it('asks nothing when the sandbox is on, on other systems, or in a development run', () => {
    expect(at({})).toBeNull();
    expect(at({ platform: 'win32', argv: ['x', '--no-sandbox'] })).toBeNull();
    expect(at({ packaged: false, argv: ['x', '--no-sandbox'] })).toBeNull();
  });

  it('explains why, recommends the .deb first, and lets the person choose; closing it quits', () => {
    const q = sandboxQuestion('appimage');
    expect(q.title).toBe(SANDBOX_TITLE);
    expect(q.detail).toMatch(/user namespaces/);
    expect(q.detail).toMatch(/Recommended: install the \.deb package/);
    expect(q.detail).toMatch(/asked again at the next start/);
    expect(q.buttons).toEqual(SANDBOX_BUTTONS);
    expect(SANDBOX_BUTTONS).toEqual(['Get the .deb package (recommended)', 'Start without the sandbox', 'Quit']);
  });

  it('offers a restart with the sandbox, not the .deb, when the flag was given where the sandbox works (review R7-4-07)', () => {
    const q = sandboxQuestion('flag');
    expect(q.title).toBe(SANDBOX_FLAG_TITLE);
    expect(q.buttons).toEqual(SANDBOX_FLAG_BUTTONS);
    expect(SANDBOX_FLAG_BUTTONS[0]).toBe('Restart with the sandbox (recommended)');
    expect(q.detail).toMatch(/Remove --no-sandbox/);
    expect(q.detail).not.toMatch(/\.deb/);
  });
});

describe('a relaunch gives the program again only what a person gave it (reviews R7-4-04, R7-4-07)', () => {
  it('leaves out a test driver\'s debugging switches, which a release build refuses, and --no-sandbox', () => {
    expect(relaunchArgs(['--inspect=0', '--remote-debugging-port=0', '--remote-debugging-pipe', '--inspect-brk=9229', '--no-sandbox', '--no-sandbox=1', 'paper.pdf', '--lang=de'])).toEqual(['paper.pdf', '--lang=de']);
  });

  it('keeps everything else as it was, in order', () => {
    expect(relaunchArgs([])).toEqual([]);
    expect(relaunchArgs(['researchbase://open', '--enable-logging', '--inspector-of-papers'])).toEqual(['researchbase://open', '--enable-logging', '--inspector-of-papers']);
  });
});
