/// <reference types="node" />
/**
 * The tutorial recorder (docs/TUTORIAL_PRODUCTION_PLAN.md, ADR 0055). A script drives the real application the way the
 * window tests do; the director records what the window shows, says each line with the offline voice, and writes a
 * timeline from which `assemble.ts` makes the video, its captions and chapters.
 *
 * - Recording: the Chrome DevTools screencast of each window (Playwright's own recordVideo stalls the Electron window;
 *   see ADR 0055). Every frame carries its time, so narration, captions and actions line up to the frame.
 * - The cursor, a click's ring, the keys pressed and a highlight are drawn by a layer this script adds to the page from
 *   outside (aria-hidden, no pointer events). The application has no recording code; a packaged build is recorded as is.
 * - Privacy (privacy.ts, ADR 0055 §5): this computer's user name, home folder and name, and anything that looks like a
 *   key, are blurred before they are painted; before every line said and after every action, the window is checked
 *   for any of them in clear, and a hit fails the recording, naming the script, chapter and line.
 * - Several windows (actors) can be recorded at once, each with its own data folder, for a group's two computers.
 */
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page, type CDPSession } from '@playwright/test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { appDir, packagedExe } from '../tests/electron/launch.ts';
import { spoken, words } from './speech.ts';
import { installRedaction, KEYLIKE_SOURCE, privateMarkers, shownInClear } from './privacy.ts';
import { networkProblems, rowKey, routesUsed, type NetRow } from './network.ts';

export const repoRoot = path.resolve(appDir, '..', '..');
export const toolsDir = process.env.RB_TUTORIAL_TOOLS ?? path.join(repoRoot, '.tools');
export const workRoot = process.env.RB_TUTORIAL_WORK ?? path.join(appDir, 'test-results', 'tutorials-work');
export const outRoot = process.env.RB_TUTORIAL_OUT ?? path.join(appDir, 'release', 'tutorials');

/** The window's size in CSS pixels and the scale it is drawn at: 1536 × 864 at 125 % is 1920 × 1080. */
export const VIEW = { width: 1536, height: 864, scale: 1.25 };
export const FRAME = { width: 1920, height: 1080 };
/**
 * Narration (D-256): Chatterbox's own voice, about 6 % slower than it speaks, each line checked before it is used
 * (tools/tutorials/chatterbox_voice.py), with a little more room between lines than before, for the viewer to find
 * what the next line names. RB_TUTORIAL_ENGINE=kokoro gives the owner's fallback, Kokoro's af_heart (ADR 0055).
 */
const ENGINE = process.env.RB_TUTORIAL_ENGINE === 'kokoro' ? 'kokoro' : 'chatterbox';
export const VOICE = ENGINE === 'kokoro'
  ? { engine: ENGINE, voice: process.env.RB_TUTORIAL_VOICE ?? 'af_heart', speed: Number(process.env.RB_TUTORIAL_SPEED ?? 1.0), gap: 0.55 }
  : { engine: ENGINE, voice: 'chatterbox-tts 0.1.7, its own voice', speed: 0.94, gap: 0.55 };

export type TimelineEvent =
  | { kind: 'chapter'; t: number; title: string }
  | { kind: 'say'; t: number; caption: string; spoken: string; file: string; seconds: number; actor: string }
  | { kind: 'dead'; from: number; to: number; why: string }
  | { kind: 'camera'; t: number; actor: string }
  | { kind: 'zoom'; t: number; actor: string; box: { x: number; y: number; width: number; height: number }; factor: number }
  | { kind: 'unzoom'; t: number }
  | { kind: 'note'; t: number; text: string };

export interface Timeline {
  id: string;
  title: string;
  summary: string;
  covers: string[];
  build: 'development' | 'packaged';
  voice: typeof VOICE;
  frame: typeof FRAME;
  startedAt: number;
  seconds: number;
  actors: Record<string, { frames: string }>;
  events: TimelineEvent[];
  declaredNetwork: string[];
  /** The gateway routes the script declared, and those the application's request log shows it used (review R4-4-02). */
  declaredRoutes: string[];
  usedNetwork: { route: string; host: string; outcomes: string[] }[];
  /** How many elements the redaction blurred in each window's last document, by why (review R4-4b): over-blurring shows here. */
  redacted: Record<string, { marker: number; key: number } | null>;
  /** What the recording actually opened, found from the clicks themselves (area, Settings section, Help guide, tour). */
  shown: string[];
}

/** Groups of controls whose clicks say what a video shows: the label of the group's region and the kind recorded. */
const SHOWN_GROUPS: Record<string, string> = { 'Main areas': 'area', 'Settings sections': 'settings', Guides: 'help' };

// ---------------------------------------------------------------------------------------------------------------
// Narration: one Python process for the whole run, answering one line at a time from its cache or the voice.

class Narrator {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private waiting: ((v: { file?: string; seconds?: number; error?: string; cached?: boolean }) => void)[] = [];
  /** The lines made before recording (narrate.py prepare) are read from here; a line made while recording is added. */
  readonly cache = process.env.RB_NARRATION_CACHE ?? path.join(toolsDir, `narration-${ENGINE}`);

  private start(): ChildProcessWithoutNullStreams {
    if (this.proc) return this.proc;
    const python = process.env.RB_TUTORIAL_PYTHON
      ?? path.join(toolsDir, ENGINE === 'kokoro' ? 'tts-venv' : 'chatterbox-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    if (!fs.existsSync(python)) throw new Error(`No narration tools at ${python}: run python tools/tutorials/setup_tools.py first.`);
    const script = path.join(repoRoot, 'tools', 'tutorials', 'narrate.py');
    const proc = spawn(python, ['-I', script, 'serve', '--cache', this.cache, '--engine', ENGINE, ...(ENGINE === 'kokoro' ? ['--voice', VOICE.voice, '--speed', String(VOICE.speed)] : [])],
      { env: { ...process.env, RB_TUTORIAL_TOOLS: toolsDir, PYTHONIOENCODING: 'utf-8' } });
    const lines = readline.createInterface({ input: proc.stdout });
    lines.on('line', (l) => this.waiting.shift()?.(JSON.parse(l)));
    proc.stderr.on('data', (d: Buffer) => { const s = d.toString(); if (!/Warning|warn/i.test(s)) process.stderr.write(`[narrator] ${s}`); });
    proc.on('exit', (code) => { for (const w of this.waiting.splice(0)) w({ error: `narrator exited (${code})` }); this.proc = null; });
    this.proc = proc;
    return proc;
  }

  say(text: string): Promise<{ file: string; seconds: number; cached: boolean }> {
    const proc = this.start();
    return new Promise((resolve, reject) => {
      this.waiting.push((v) => (v.error || !v.file ? reject(new Error(`narration failed for “${text}”: ${v.error}`)) : resolve({ file: v.file, seconds: v.seconds!, cached: !!v.cached })));
      proc.stdin.write(JSON.stringify({ text }) + '\n');
    });
  }

  stop(): void {
    this.proc?.stdin.end();
    this.proc = null;
  }
}

export const narrator = new Narrator();

// ---------------------------------------------------------------------------------------------------------------
// The layer drawn over the page: cursor, click ring, keys, highlight. Added from outside, invisible to the
// accessibility tree and to the pointer.

const LAYER = `(() => {
  if (document.getElementById('rb-tutorial-layer')) return;
  const host = document.createElement('div');
  host.id = 'rb-tutorial-layer';
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = \`<style>
    .cursor{position:fixed;left:0;top:0;width:28px;height:28px;transform:translate(-3px,-2px);transition:none;filter:drop-shadow(0 1px 2px rgba(0,0,0,.45))}
    .ring{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:3px solid #f59e0b;opacity:0;transform:scale(.4)}
    .ring.on{animation:ring .55s ease-out}
    @keyframes ring{0%{opacity:.95;transform:scale(.4)}100%{opacity:0;transform:scale(1.35)}}
    .keys{position:fixed;left:50%;bottom:56px;transform:translateX(-50%);background:rgba(17,24,39,.88);color:#fff;font:600 22px/1.2 'Segoe UI',system-ui,sans-serif;padding:10px 18px;border-radius:10px;opacity:0;transition:opacity .2s}
    .keys.on{opacity:1}
    .keys kbd{display:inline-block;background:#374151;border:1px solid #6b7280;border-bottom-width:3px;border-radius:6px;padding:2px 10px;margin:0 3px;font:inherit}
    .hl{position:fixed;border:3px solid #f59e0b;border-radius:8px;box-shadow:0 0 0 4000px rgba(17,24,39,.18);opacity:0;transition:opacity .25s,left .3s,top .3s,width .3s,height .3s}
    .hl.on{opacity:1}
    .veil{position:fixed;inset:0;background:#0f172a;opacity:0;transition:opacity .3s ease}
    .veil.on{opacity:1}
    .card{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;color:#f8fafc;font:400 26px/1.4 'Segoe UI',system-ui,sans-serif;text-align:center;opacity:0;transition:opacity .5s ease}
    .card.on{opacity:1}
    .card h1{font:600 64px/1.1 'Segoe UI',system-ui,sans-serif;margin:0;letter-spacing:-.01em}
    .card p{margin:0;max-width:900px}
    .card .where{font-size:24px;color:#cbd5e1}
  </style>
  <div class="hl"></div><div class="ring"></div><div class="keys"></div><div class="veil"></div><div class="card"></div>
  <svg class="cursor" viewBox="0 0 28 28"><path d="M3 2 L3 22 L8.5 17 L12.5 26 L16 24.5 L12 15.5 L19.5 15.5 Z" fill="#111827" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>\`;
  document.documentElement.appendChild(host);
  const cursor = root.querySelector('.cursor'), ring = root.querySelector('.ring'), keys = root.querySelector('.keys'), hl = root.querySelector('.hl');
  const veil = root.querySelector('.veil'), card = root.querySelector('.card');
  const move = (e) => { cursor.style.left = e.clientX + 'px'; cursor.style.top = e.clientY + 'px'; };
  addEventListener('mousemove', move, true);
  addEventListener('pointermove', move, true);
  addEventListener('mousedown', (e) => { ring.style.left = e.clientX + 'px'; ring.style.top = e.clientY + 'px'; ring.classList.remove('on'); void ring.offsetWidth; ring.classList.add('on'); }, true);
  window.__rbTutorial = {
    keys(html) { keys.innerHTML = html; keys.classList.toggle('on', !!html); },
    highlight(b) { if (!b) { hl.classList.remove('on'); return; } Object.assign(hl.style, { left: (b.x - 6) + 'px', top: (b.y - 6) + 'px', width: (b.width + 12) + 'px', height: (b.height + 12) + 'px' }); hl.classList.add('on'); },
    cursorAt(x, y) { cursor.style.left = x + 'px'; cursor.style.top = y + 'px'; },
    veil(on) { veil.classList.toggle('on', !!on); cursor.style.visibility = on ? 'hidden' : ''; },
    card(c) {
      card.replaceChildren();
      if (c) for (const [tag, cls, text] of [['h1', '', c.title], ['p', '', c.text], ['p', 'where', c.where]]) {
        if (!text) continue;
        const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text; card.appendChild(e);
      }
      card.classList.toggle('on', !!c);
    },
  };
})()`;

// ---------------------------------------------------------------------------------------------------------------

/** Electron's clipboard, as far as the recorder uses it (the tutorials are typed without Electron's own types). */
type ElectronClipboard = { clipboard: { readText(): string; readHTML(): string; write(d: { text: string; html: string }): void } };

/**
 * The tutorial's data folder: under the system's temporary folder, or `RB_TUTORIAL_DATA`. On Windows that folder lies in
 * the home folder, so where the application shows the path it is blurred; on Linux it is `/tmp` and on macOS a folder
 * under `/var/folders`, neither in the home folder, so shown as it is (review R4-4-01).
 */
export function tutorialDataDir(name: string): string {
  const base = process.env.RB_TUTORIAL_DATA ?? path.join(os.tmpdir(), 'rb-tutorial');
  const dir = path.join(base, `${name}-${Date.now().toString(36)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export class Actor {
  readonly frames: { ts: number; file: string }[] = [];
  private cdp: CDPSession | null = null;
  private framesDir = '';
  private mouse = { x: VIEW.width / 2, y: VIEW.height / 2 };
  private blurred: string[] = [];
  /** Exact values to keep out of the picture as well: a key the script types, a token it reads. */
  private secrets: string[] = [];
  /** The application's request log, gathered while it is recorded (a restart of its core empties its own). */
  readonly net = new Map<string, NetRow>();

  readonly director: Director;
  readonly name: string;
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly dataDir: string;

  constructor(director: Director, name: string, app: ElectronApplication, page: Page, dataDir: string) {
    this.director = director;
    this.name = name;
    this.app = app;
    this.page = page;
    this.dataDir = dataDir;
  }

  /** The core's own calls, for preparing data outside the recording (never shown as a step of the tutorial). */
  call<T = unknown>(method: string, args: unknown[] = []): Promise<T> {
    type Rb = { rb: { call: (m: string, a: unknown[]) => Promise<{ value: unknown }> } };
    return this.page.evaluate(async ([m, a]) => (await (globalThis as unknown as Rb).rb.call(m as string, a as unknown[])).value, [method, args] as const) as Promise<T>;
  }

  /** The cursor, the keys and the highlight drawn over the window; the redaction is not part of it (`redaction()`). */
  private async installLayer(): Promise<void> {
    await this.page.evaluate(LAYER);
    await this.page.evaluate(([x, y]) => (window as unknown as { __rbTutorial: { cursorAt(x: number, y: number): void } }).__rbTutorial.cursorAt(x, y), [this.mouse.x, this.mouse.y] as const);
  }

  /**
   * The redaction (privacy.ts), with the secrets and hand-blurred selectors known now: in this document at once, and as
   * an init script for every document the window loads later, which runs before that document's own scripts (review
   * R4-4b-01). A later call adds to both.
   */
  private async redaction(): Promise<void> {
    const arg = { markers: privateMarkers(), keySource: KEYLIKE_SOURCE, extra: this.secrets, blurred: this.blurred };
    await this.page.addInitScript(installRedaction, arg);
    await this.page.evaluate(installRedaction, arg);
  }

  async startRecording(dir: string): Promise<void> {
    this.framesDir = dir;
    fs.mkdirSync(dir, { recursive: true });
    await this.redaction();
    await this.installLayer();
    // The application reloads its window when its core restarts (after a restore). The redaction is already in the new
    // document (an init script); the layer and the cursor are drawn again as soon as it has its document. A layer that
    // could not be drawn shows no cursor, which the pictures show; the privacy check does not depend on it.
    this.page.on('domcontentloaded', () => { void this.installLayer().catch((e: Error) => console.log(`[tutorial] the layer was not drawn again: ${e.message}`)); });
    const cdp = await this.page.context().newCDPSession(this.page);
    this.cdp = cdp;
    cdp.on('Page.screencastFrame', (f) => {
      const file = path.join(dir, `${String(this.frames.length).padStart(6, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
      this.frames.push({ ts: f.metadata.timestamp ?? Date.now() / 1000, file });
      cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: FRAME.width, maxHeight: FRAME.height, everyNthFrame: 1 });
    // A first frame now, so the video has a picture from the start even if nothing moves.
    await this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  }

  async stopRecording(): Promise<string> {
    if (this.cdp) await this.cdp.send('Page.stopScreencast').catch(() => {});
    const list = path.join(this.framesDir, 'frames.json');
    fs.writeFileSync(list, JSON.stringify(this.frames));
    return list;
  }

  /** Fails if the window shows in clear this computer's user name, home folder or name, or a key-like text (privacy.ts). */
  async checkPrivacy(where: string): Promise<void> {
    const why = await this.page.evaluate(shownInClear, { blurred: this.blurred, markers: privateMarkers(), keySource: KEYLIKE_SOURCE, extra: this.secrets, requireRedaction: true });
    if (why) throw new Error(`${where}: ${why}; hide it (actor.blur) or change the scene`);
  }

  /** Values the picture must never show in clear, such as a key the script types: blurred, and checked like a key. */
  async secret(...values: string[]): Promise<void> {
    for (const v of values) if (v.length >= 8 && !this.secrets.includes(v)) this.secrets.push(v);
    await this.redaction();
  }

  /** After an action: the check again, so a private text shown and gone between two lines is still caught. */
  private async checked(): Promise<void> {
    if (!this.cdp) return;
    await this.checkPrivacy(`${this.director.where()}, after an action`);
    await this.gatherNet();
  }

  /**
   * Adds the application's request log so far to what this window sent. A reading that fails is tried again at the
   * next action; with `strict` (at the end of the recording) it fails the recording, since what was sent is then
   * unknown (review R4-4b).
   */
  async gatherNet(strict = false): Promise<void> {
    const rows = await this.call<NetRow[]>('networkLog').then((r) => r, (e: Error) => { if (strict) throw new Error(`${this.name}: the request log could not be read (${e.message}), so what was sent is unknown`); return null; });
    for (const r of rows ?? []) this.net.set(rowKey(r), r);
  }

  /** How many elements the redaction blurred in this window's present document, for the manifest. */
  async redacted(): Promise<{ marker: number; key: number } | null> {
    return this.page.evaluate(() => (window as unknown as { __rbRedaction?: { counts: { marker: number; key: number } } }).__rbRedaction?.counts ?? null).catch(() => null);
  }

  /**
   * Blurs what matches a CSS selector from now to the end of the recording, as a style rule, so an element drawn again
   * later is blurred too; the check verifies it is (review R4-4b). For a value that is this computer's own.
   */
  async blur(selector: string): Promise<void> {
    if (!this.blurred.includes(selector)) this.blurred.push(selector);
    await this.redaction();
  }

  private async glide(x: number, y: number): Promise<void> {
    const d = Math.hypot(x - this.mouse.x, y - this.mouse.y);
    const steps = Math.max(8, Math.min(40, Math.round(d / 18)));
    await this.page.mouse.move(x, y, { steps });
    this.mouse = { x, y };
  }

  private async centre(target: Locator): Promise<{ x: number; y: number; box: { x: number; y: number; width: number; height: number } }> {
    await expect(target, `${this.director.where()}: the target is visible`).toBeVisible();
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
  }

  async point(target: Locator): Promise<void> {
    const c = await this.centre(target);
    await this.glide(c.x, c.y);
  }

  async click(target: Locator, opts: { double?: boolean; settle?: number } = {}): Promise<void> {
    const c = await this.centre(target);
    await this.glide(c.x, c.y);
    await this.page.waitForTimeout(160);
    const shown = await target.evaluate((el, groups) => {
      const name = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ');
      for (let e: Element | null = el.parentElement; e; e = e.parentElement) {
        const kind = groups[e.getAttribute('aria-label') ?? ''];
        if (kind) return `${kind}:${name}`;
      }
      const tour = /^Start the tour: (.+)$/.exec(name);
      return tour ? `tour:${tour[1]}` : null;
    }, SHOWN_GROUPS).catch(() => null);
    if (shown) this.director.shown.add(shown);
    if (opts.double) await target.dblclick();
    else await target.click();
    await this.page.waitForTimeout(opts.settle ?? 350);
    await this.checked();
  }

  /** Selects text with the mouse, as a person does: from the start of `from` to the end of `to`, slowly enough to see. */
  async select(from: Locator, to: Locator = from): Promise<void> {
    const a = await this.centre(from);
    const b = await this.centre(to);
    await this.glide(a.box.x + 2, a.y);
    await this.page.mouse.down();
    await this.page.mouse.move(b.box.x + b.box.width - 2, b.y, { steps: 30 });
    this.mouse = { x: b.box.x + b.box.width - 2, y: b.y };
    await this.page.mouse.up();
    await this.page.waitForTimeout(350);
    await this.checked();
  }

  /**
   * Types into a field. With `secret`, the value is declared a secret and the field blurred before the first character,
   * since a part of a key matches no pattern until it is whole (review R4-4b).
   */
  async type(target: Locator, text: string, opts: { clear?: boolean; secret?: boolean } = {}): Promise<void> {
    if (opts.secret) {
      await this.secret(text);
      await target.evaluate((el) => { (el as HTMLElement).style.setProperty('filter', 'blur(7px)', 'important'); el.setAttribute('data-rb-redacted', 'key'); });
    }
    await this.click(target, { settle: 120 });
    if (opts.clear) await target.fill('');
    await target.pressSequentially(text, { delay: 55 });
    await this.page.waitForTimeout(250);
    await this.checked();
  }

  /** Presses keys and shows them at the bottom of the picture, e.g. "Control+K". */
  async press(keys: string, opts: { show?: boolean } = {}): Promise<void> {
    const label = keys.split('+').map((k) => `<kbd>${({ Control: 'Ctrl', Meta: 'Win', ArrowDown: '↓', ArrowUp: '↑', ArrowLeft: '←', ArrowRight: '→' } as Record<string, string>)[k] ?? k}</kbd>`).join(' + ');
    if (opts.show !== false) await this.layer('keys', label);
    if (keys === 'Control+K') this.director.shown.add('command:palette');
    await this.page.waitForTimeout(450);
    await this.page.keyboard.press(keys);
    await this.page.waitForTimeout(900);
    if (opts.show !== false) await this.layer('keys', '');
    await this.checked();
  }

  /** Fades the window to a dark veil, or back (0.3 s), for a change of scene; the cursor is hidden under it. */
  async veil(on: boolean): Promise<void> {
    await this.layer('veil', on);
    await this.page.waitForTimeout(330);
  }

  /** Shows a card of text on the veil (the end of the introduction), or takes it away. */
  async card(c: { title: string; text?: string; where?: string } | null): Promise<void> {
    await this.layer('card', c);
    await this.page.waitForTimeout(550);
  }

  async highlight(target: Locator | null): Promise<void> {
    if (!target) return this.layer('highlight', null);
    const c = await this.centre(target);
    await this.layer('highlight', c.box);
  }

  private async layer(fn: 'keys' | 'highlight' | 'veil' | 'card', arg: unknown): Promise<void> {
    await this.page.evaluate(([f, a]) => (window as unknown as { __rbTutorial: Record<string, (x: unknown) => void> }).__rbTutorial[f as string]!(a), [fn, arg] as const);
  }

  /** Clicks a control that opens the page's file chooser and gives it these files; the system's picker is not shown. */
  async chooseFiles(trigger: Locator, files: string[]): Promise<void> {
    const chooser = this.page.waitForEvent('filechooser', { timeout: 15_000 });
    await this.click(trigger, { settle: 100 });
    await (await chooser).setFiles(files);
    await this.page.waitForTimeout(400);
    await this.checked();
  }

  /** The next folder or file picker of the main process answers with these paths, once; the system's picker is not shown. */
  async answerOpenDialog(paths: string[]): Promise<void> {
    await this.app.evaluate(({ dialog }, chosen) => {
      const own = dialog.showOpenDialog;
      (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => {
        (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = own;
        return { canceled: false, filePaths: chosen };
      };
    }, paths);
  }

  /** The next save picker of the main process answers with this file, once. */
  /**
   * Answers the next save dialog with `file`, once: the main process's own dialogs, and a file the interface saves as a
   * download (an export, the backup key), which main saves where its hook says (`__rbExternalHooks.savePath`).
   */
  async answerSaveDialog(file: string): Promise<void> {
    await this.app.evaluate(({ dialog }, chosen) => {
      const own = dialog.showSaveDialog;
      const g = globalThis as unknown as { __rbExternalHooks?: { savePath?: (name: string) => string | null } };
      const hooks = g.__rbExternalHooks ?? {};
      const before = hooks.savePath;
      const done = () => {
        (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = own;
        g.__rbExternalHooks = { ...(g.__rbExternalHooks ?? {}), savePath: before };
      };
      (dialog as unknown as { showSaveDialog: unknown }).showSaveDialog = async () => { done(); return { canceled: false, filePath: chosen }; };
      g.__rbExternalHooks = { ...hooks, savePath: () => { done(); return chosen; } };
    }, file);
  }

  async box(target: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
    return (await this.centre(target)).box;
  }
}

export interface RecordOptions {
  id: string;
  title: string;
  summary: string;
  /** What the video teaches beyond the areas, sections and tours its clicks record by themselves: `feature:…`, `failure:…`, `recovery:…`, `admin:…`. */
  covers: string[];
  /** Outside services the video talks to (none by default), in words for its description. */
  network?: string[];
  /** The application's gateway routes it uses for them (`discovery`, `identifier-lookup`, …); any other fails it. */
  routes?: string[];
}

export class Director {
  readonly events: TimelineEvent[] = [];
  readonly shown = new Set<string>();
  readonly actors = new Map<string, Actor>();
  private t0 = 0;
  private camera = '';
  private line = 0;
  private chapterTitle = '';
  readonly work: string;

  readonly opts: RecordOptions;

  constructor(opts: RecordOptions) {
    this.opts = opts;
    this.work = path.join(workRoot, opts.id);
    fs.rmSync(this.work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.mkdirSync(this.work, { recursive: true });
  }

  now(): number {
    return Date.now() / 1000 - this.t0;
  }

  where(): string {
    return `tutorial ${this.opts.id}, chapter “${this.chapterTitle}”, line ${this.line}`;
  }

  /** Starts a copy of the application with its own data folder, not yet recorded. */
  async actor(name: string, opts: { dataDir?: string; env?: Record<string, string> } = {}): Promise<Actor> {
    const dataDir = opts.dataDir ?? tutorialDataDir(name);
    const exe = packagedExe();
    const env = { ...process.env, RB_DATA_DIR: dataDir, RB_HIDDEN: '0', ...opts.env } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    const args = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', `--force-device-scale-factor=${VIEW.scale}`];
    const app = exe
      ? await electron.launch({ executablePath: exe, args, env, timeout: 60_000, chromiumSandbox: true })
      : await electron.launch({ args: [...args, path.join(appDir, 'dist-electron', 'main.cjs')], cwd: appDir, env, timeout: 60_000, chromiumSandbox: true });
    const page = await app.firstWindow({ timeout: 60_000 });
    await page.waitForLoadState('domcontentloaded');
    const index = this.actors.size;
    await app.evaluate(({ BrowserWindow }, [w, h, i]) => {
      const win = BrowserWindow.getAllWindows().find((b) => b.isVisible()) ?? BrowserWindow.getAllWindows()[0];
      if (!win) throw new Error('no window');
      win.setContentSize(w, h);
      win.setPosition(i * 40, i * 40);
    }, [VIEW.width, VIEW.height, index] as const);
    const actor = new Actor(this, name, app, page, dataDir);
    this.actors.set(name, actor);
    return actor;
  }

  /** Begins the recording of every actor started so far; the first actor is on camera. */
  async start(): Promise<void> {
    // The person's clipboard: a video that copies (05) writes the system's own, so its text is kept and put back at
    // the end, whether the recording succeeds or not (review R4-4-10). Only its text and HTML are kept.
    const first = [...this.actors.values()][0];
    this.clipboard = first ? await first.app.evaluate((e) => { const c = (e as unknown as ElectronClipboard).clipboard; return { text: c.readText(), html: c.readHTML() }; }).catch(() => null) : null;
    this.t0 = Date.now() / 1000;
    for (const a of this.actors.values()) await a.startRecording(path.join(this.work, 'frames', a.name));
    this.camera = [...this.actors.keys()][0] ?? '';
    this.events.push({ kind: 'camera', t: 0, actor: this.camera });
    await this.pause(600);
  }

  private clipboard: { text: string; html: string } | null = null;


  /** Puts the person's clipboard back as it was before the recording. */
  private async restoreClipboard(): Promise<void> {
    const first = [...this.actors.values()][0];
    const kept = this.clipboard;
    if (!first || !kept) return;
    await first.app.evaluate((e, k) => (e as unknown as ElectronClipboard).clipboard.write({ text: k.text, html: k.html }), kept).catch(() => {});
    this.clipboard = null;
  }

  get on(): Actor {
    return this.actors.get(this.camera)!;
  }

  /** Puts another actor's window on screen from now on. */
  async cut(to: string): Promise<Actor> {
    if (!this.actors.has(to)) throw new Error(`no actor ${to}`);
    this.camera = to;
    this.events.push({ kind: 'camera', t: this.now(), actor: to });
    await this.pause(300);
    return this.on;
  }

  /**
   * A change of scene with a fade: the window on camera fades out, `change` runs unseen (it may cut to another actor),
   * and the window then on camera fades in.
   */
  async scene(change: () => Promise<unknown>): Promise<void> {
    // Every window is veiled together, so a window the change cuts to is already dark when it comes on camera.
    await Promise.all([...this.actors.values()].map((a) => a.veil(true)));
    await change();
    await Promise.all([...this.actors.values()].map((a) => a.veil(false)));
  }

  chapter(title: string): void {
    this.chapterTitle = title;
    this.line = 0;
    this.events.push({ kind: 'chapter', t: this.now(), title });
  }

  /**
   * Says a line. With `during`, the action runs while the line is said and the next step waits for both; otherwise the
   * line is said first. Time spent making a new line of narration is cut from the video (the window is still then).
   */
  async say(caption: string, opts: { during?: () => Promise<unknown>; actor?: Actor; after?: number } = {}): Promise<void> {
    this.line++;
    const actor = opts.actor ?? this.on;
    await actor.checkPrivacy(this.where());
    await actor.gatherNet();
    const text = spoken(caption);
    const before = this.now();
    const clip = await narrator.say(text);
    const ready = this.now();
    if (ready - before > 0.25) this.events.push({ kind: 'dead', from: before, to: ready, why: 'narration made' });
    this.events.push({ kind: 'say', t: ready, caption, spoken: text, file: clip.file, seconds: clip.seconds, actor: actor.name });
    const speaking = actor.page.waitForTimeout(Math.round((clip.seconds + (opts.after ?? VOICE.gap)) * 1000));
    if (opts.during) await Promise.all([speaking, opts.during()]);
    else await speaking;
  }

  async pause(ms: number): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
  }

  /** Zooms the picture towards a control (done when the video is made, so the application is not touched). */
  async zoom(target: Locator, factor = 1.6, actor: Actor = this.on): Promise<void> {
    const b = await actor.box(target);
    const s = VIEW.scale;
    this.events.push({ kind: 'zoom', t: this.now(), actor: actor.name, box: { x: b.x * s, y: b.y * s, width: b.width * s, height: b.height * s }, factor });
    await this.pause(700);
  }

  async unzoom(): Promise<void> {
    this.events.push({ kind: 'unzoom', t: this.now() });
    await this.pause(700);
  }

  /** Ends the recording, closes the windows and writes the timeline. */
  async finish(): Promise<Timeline> {
    await this.pause(800);
    const seconds = this.now();
    const actors: Timeline['actors'] = {};
    for (const a of this.actors.values()) await a.gatherNet(true);
    const redacted: Record<string, { marker: number; key: number } | null> = {};
    for (const a of this.actors.values()) redacted[a.name] = await a.redacted();
    const rows = [...this.actors.values()].flatMap((a) => [...a.net.values()]);
    for (const a of this.actors.values()) actors[a.name] = { frames: await a.stopRecording() };
    await this.restoreClipboard();
    for (const a of this.actors.values()) await a.app.close().catch(() => {});
    const timeline: Timeline = {
      id: this.opts.id, title: this.opts.title, summary: this.opts.summary, covers: this.opts.covers,
      build: packagedExe() ? 'packaged' : 'development', voice: VOICE, frame: FRAME,
      startedAt: this.t0, seconds, actors, events: this.events, declaredNetwork: this.opts.network ?? [], shown: [...this.shown].sort(),
      declaredRoutes: this.opts.routes ?? [], usedNetwork: routesUsed(rows), redacted,
    };
    const wrong = networkProblems(rows, this.opts.routes ?? []);
    if (wrong.length) throw new Error(`tutorial ${this.opts.id}: ${wrong.join('; ')}. Declare the route in the script's routes, or change the scene.`);
    fs.writeFileSync(path.join(this.work, 'timeline.json'), JSON.stringify(timeline, null, 1));
    return timeline;
  }

  /** Closes every window without making a video (after a failure). */
  async abandon(): Promise<void> {
    await this.restoreClipboard();
    for (const a of this.actors.values()) await a.app.close().catch(() => {});
  }

  /** Spoken words a minute over the lines said, gaps included. */
  static pace(t: Timeline): number {
    const says = t.events.filter((e): e is Extract<TimelineEvent, { kind: 'say' }> => e.kind === 'say');
    const secs = says.reduce((s, e) => s + e.seconds + VOICE.gap, 0);
    return secs ? Math.round(says.reduce((n, e) => n + words(e.caption), 0) / secs * 60) : 0;
  }
}
