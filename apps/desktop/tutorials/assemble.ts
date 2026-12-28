/// <reference types="node" />
/**
 * Makes a tutorial video from a recorder's timeline (ADR 0055): the frames of the window on camera, with the time spent
 * making narration cut out; the narration mixed at its times; captions (WebVTT, and a subtitle track in the MP4);
 * chapters (in the MP4, as WebVTT and as a description); zoom towards a control where the script asked for it; and a
 * manifest with the pace, the build recorded and checksums. FFmpeg from tools/tutorials/setup_tools.py.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Director, outRoot, repoRoot, toolsDir, workRoot, type Timeline, type TimelineEvent } from './director.ts';
import { words } from './speech.ts';

type Say = Extract<TimelineEvent, { kind: 'say' }>;
type Cue = { from: number; to: number; text: string };

function tool(name: 'ffmpeg' | 'ffprobe'): string {
  const fromEnv = process.env[name === 'ffmpeg' ? 'RB_FFMPEG' : 'RB_FFPROBE'];
  if (fromEnv) return fromEnv;
  const manifest = path.join(toolsDir, 'tools.json');
  if (fs.existsSync(manifest)) {
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8')) as Record<string, string>;
    if (m[name]) return m[name];
  }
  throw new Error(`No ${name}: run python tools/tutorials/setup_tools.py first.`);
}

function run(cmd: string, args: string[], what: string): string {
  const res = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`${what} failed (exit ${res.status ?? res.signal}):\n${(res.stderr || '').split('\n').slice(-25).join('\n')}`);
  return `${res.stdout}${res.stderr}`;
}

/** Recording time to video time, with the cut intervals removed. */
export function cutter(dead: { from: number; to: number }[]): { out: (t: number) => number; cuts: { from: number; to: number }[] } {
  const sorted = [...dead].sort((a, b) => a.from - b.from);
  const cuts: { from: number; to: number }[] = [];
  for (const d of sorted) {
    const last = cuts.at(-1);
    if (last && d.from <= last.to) last.to = Math.max(last.to, d.to);
    else cuts.push({ ...d });
  }
  const out = (t: number) => {
    let removed = 0;
    for (const c of cuts) {
      if (t >= c.to) removed += c.to - c.from;
      else if (t > c.from) removed += t - c.from;
    }
    return t - removed;
  };
  return { out, cuts };
}

/** Splits a line into caption cues of at most two lines of 42 characters, timed by their share of the characters. */
export function cues(text: string, from: number, seconds: number, max = 84): Cue[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let cut = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '));
    if (cut < max * 0.4) cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '), window.lastIndexOf(': '));
    if (cut < max * 0.4) cut = window.lastIndexOf(' ');
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) parts.push(rest);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out: Cue[] = [];
  let t = from;
  for (const p of parts) {
    const span = (seconds * p.length) / total;
    out.push({ from: t, to: t + span, text: twoLines(p) });
    t += span;
  }
  return out;
}

function twoLines(s: string, width = 42): string {
  if (s.length <= width) return s;
  const mid = s.length / 2;
  let best = -1;
  for (let i = 0; i < s.length; i++) if (s[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best < 0 ? s : `${s.slice(0, best)}\n${s.slice(best + 1)}`;
}

const stamp = (t: number, sep: '.' | ',') => {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3_600_000), m = Math.floor(ms / 60_000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(ms % 1000).padStart(3, '0')}`;
};
const short = (t: number) => { const s = Math.round(t); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export function vtt(list: Cue[]): string {
  return `WEBVTT\n\n${list.map((c, i) => `${i + 1}\n${stamp(c.from, '.')} --> ${stamp(c.to, '.')}\n${c.text}\n`).join('\n')}`;
}
export function srt(list: Cue[]): string {
  return list.map((c, i) => `${i + 1}\n${stamp(c.from, ',')} --> ${stamp(c.to, ',')}\n${c.text}\n`).join('\n');
}

const ffEscape = (s: string) => s.replace(/[=;#\\\n]/g, (c) => (c === '\n' ? ' ' : `\\${c}`));

/** Smooth zoom as FFmpeg expressions over time `T` (seconds) for a frame of `w` × `h`. */
export function zoomExpr(zooms: { from: number; to: number; cx: number; cy: number; factor: number }[], w: number, h: number, ramp = 0.6): { z: string; x: string; y: string } | null {
  if (!zooms.length) return null;
  const weight = (z: { from: number; to: number }) => {
    const up = `clip((T-${z.from.toFixed(3)})/${ramp},0,1)`;
    const down = `clip((${z.to.toFixed(3)}-T)/${ramp},0,1)`;
    const r = `(${up}*${down})`;
    return `(${r}*${r}*(3-2*${r}))`;
  };
  const z = `1${zooms.map((q) => `+${(q.factor - 1).toFixed(3)}*${weight(q)}`).join('')}`;
  const cx = `${w / 2}${zooms.map((q) => `+${(q.cx - w / 2).toFixed(1)}*${weight(q)}`).join('')}`;
  const cy = `${h / 2}${zooms.map((q) => `+${(q.cy - h / 2).toFixed(1)}*${weight(q)}`).join('')}`;
  return { z, x: `clip((${cx})-iw/zoom/2,0,iw-iw/zoom)`, y: `clip((${cy})-ih/zoom/2,0,ih-ih/zoom)` };
}

export interface Made {
  id: string;
  title: string;
  mp4: string;
  seconds: number;
  chapters: { at: number; title: string }[];
  cues: Cue[];
  wordsPerMinute: number;
}

export function assemble(id: string, opts: { webm?: boolean } = {}): Made {
  const work = path.join(workRoot, id);
  const t = JSON.parse(fs.readFileSync(path.join(work, 'timeline.json'), 'utf8')) as Timeline;
  const ffmpeg = tool('ffmpeg');
  const fps = 30;
  const { out, cuts } = cutter(t.events.filter((e): e is Extract<TimelineEvent, { kind: 'dead' }> => e.kind === 'dead'));
  const duration = out(t.seconds);

  // 1. The picture: which window is on camera when, its frames listed with their durations in video time.
  const cameras = t.events.filter((e): e is Extract<TimelineEvent, { kind: 'camera' }> => e.kind === 'camera');
  const frames = Object.fromEntries(Object.entries(t.actors).map(([name, a]) => [name, (JSON.parse(fs.readFileSync(a.frames, 'utf8')) as { ts: number; file: string }[]).map((f) => ({ at: f.ts - t.startedAt, file: f.file }))]));
  const entries: { file: string; seconds: number }[] = [];
  for (const [i, cam] of cameras.entries()) {
    const from = cam.t, to = cameras[i + 1]?.t ?? t.seconds;
    const list = frames[cam.actor];
    if (!list?.length) throw new Error(`${id}: no frames recorded for ${cam.actor}`);
    let k = 0;
    while (k + 1 < list.length && list[k + 1]!.at <= from) k++;
    for (let at = from; at < to && k < list.length; k++) {
      const until = Math.min(list[k + 1]?.at ?? to, to);
      const secs = out(until) - out(at);
      if (secs > 0.0005) entries.push({ file: list[k]!.file, seconds: secs });
      at = until;
    }
  }
  const concat = ['ffconcat version 1.0'];
  for (const e of entries) concat.push(`file '${e.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`, `duration ${e.seconds.toFixed(4)}`);
  concat.push(`file '${entries.at(-1)!.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
  fs.writeFileSync(path.join(work, 'frames.ffconcat'), concat.join('\n'));

  // 2. Zoom.
  const zoomEvents: { from: number; to: number; cx: number; cy: number; factor: number }[] = [];
  let open: Extract<TimelineEvent, { kind: 'zoom' }> | null = null;
  for (const e of [...t.events.filter((x) => x.kind === 'zoom' || x.kind === 'unzoom'), { kind: 'unzoom', t: t.seconds } as TimelineEvent]) {
    if (open) zoomEvents.push({ from: out(open.t), to: out((e as { t: number }).t), cx: open.box.x + open.box.width / 2, cy: open.box.y + open.box.height / 2, factor: open.factor });
    open = e.kind === 'zoom' ? e : null;
  }
  const SS = zoomEvents.length ? 2 : 1;
  const zx = zoomExpr(zoomEvents.map((z) => ({ ...z, cx: z.cx * SS, cy: z.cy * SS })), t.frame.width * SS, t.frame.height * SS);
  const scaleFirst = `scale=${t.frame.width * SS}:${t.frame.height * SS}:flags=lanczos,setsar=1`;
  const vf = zx
    ? `fps=${fps},${scaleFirst},zoompan=z='${zx.z.replace(/T/g, 'in/' + fps)}':x='${zx.x.replace(/T/g, 'in/' + fps)}':y='${zx.y.replace(/T/g, 'in/' + fps)}':d=1:s=${t.frame.width}x${t.frame.height}:fps=${fps},format=yuv420p`
    : `fps=${fps},${scaleFirst},format=yuv420p`;
  fs.writeFileSync(path.join(work, 'video.filter'), vf);

  // 3. Narration track.
  const says = t.events.filter((e): e is Say => e.kind === 'say');
  const mixFile = path.join(work, 'narration.json');
  fs.writeFileSync(mixFile, JSON.stringify({ seconds: duration, clips: says.map((s) => ({ file: s.file, at: out(s.t) })) }));
  const python = process.env.RB_TUTORIAL_PYTHON ?? path.join(toolsDir, 'tts-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const wav = path.join(work, 'narration.wav');
  run(python, ['-I', path.join(repoRoot, 'tools', 'tutorials', 'narrate.py'), 'mix', '--timeline', mixFile, '--out', wav], `${id}: mixing the narration`);

  // 4. Captions and chapters.
  const cueList = says.flatMap((s) => cues(s.caption, out(s.t), s.seconds));
  const chapterEvents = t.events.filter((e): e is Extract<TimelineEvent, { kind: 'chapter' }> => e.kind === 'chapter');
  const chapters = chapterEvents.map((c, i) => ({ at: i === 0 ? 0 : out(c.t), title: c.title }));
  if (!chapters.length) chapters.push({ at: 0, title: t.title });
  fs.mkdirSync(outRoot, { recursive: true });
  const base = path.join(outRoot, id);
  fs.writeFileSync(`${base}.en.vtt`, vtt(cueList));
  fs.writeFileSync(path.join(work, 'captions.srt'), srt(cueList));
  const chapterCues = chapters.map((c, i) => ({ from: c.at, to: chapters[i + 1]?.at ?? duration, text: c.title }));
  fs.writeFileSync(`${base}.chapters.vtt`, vtt(chapterCues));
  const meta = [';FFMETADATA1', `title=${ffEscape(`ResearchBase: ${t.title}`)}`, 'language=eng',
    ...chapterCues.flatMap((c) => ['[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.from * 1000)}`, `END=${Math.round(c.to * 1000)}`, `title=${ffEscape(c.text)}`])];
  fs.writeFileSync(path.join(work, 'chapters.ffmeta'), meta.join('\n') + '\n');
  fs.writeFileSync(`${base}.description.txt`, `${t.title}\n\n${t.summary}\n\n${chapters.map((c) => `${short(c.at)} ${c.title}`).join('\n')}\n\nRecorded from the ${t.build} build of ResearchBase with invented example data. Narration: an offline synthetic voice (Kokoro, ${t.voice.voice}).\n`);
  const transcript = [`# ${t.title}`, '', t.summary, ''];
  let chapterIndex = 0;
  for (const e of t.events) {
    if (e.kind === 'chapter') transcript.push(`## ${short(chapters[chapterIndex++]?.at ?? 0)} ${e.title}`, '');
    if (e.kind === 'say') transcript.push(e.caption, '');
  }
  fs.writeFileSync(`${base}.transcript.md`, transcript.join('\n'));

  // 5. Encode.
  const mp4 = `${base}.mp4`;
  run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'concat', '-safe', '0', '-i', path.join(work, 'frames.ffconcat'),
    '-i', wav, '-i', path.join(work, 'captions.srt'), '-i', path.join(work, 'chapters.ffmeta'),
    '-/filter:v', path.join(work, 'video.filter'), '-map', '0:v', '-map', '1:a', '-map', '2:s', '-map_metadata', '3', '-map_chapters', '3',
    // RB_TUTORIAL_THREADS limits the encoder's threads, and with them its memory, on a computer that is busy otherwise.
    ...(process.env.RB_TUTORIAL_THREADS ? ['-threads', String(Number(process.env.RB_TUTORIAL_THREADS) || 1)] : []),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-r', String(fps), '-g', String(fps * 4),
    '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
    '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng', '-metadata:s:a:0', 'language=eng',
    '-t', duration.toFixed(3), '-movflags', '+faststart', mp4], `${id}: encoding the MP4`);
  if (opts.webm) {
    run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', mp4, '-i', `${base}.en.vtt`, '-map', '0:v', '-map', '0:a', '-map', '1:s', '-map_chapters', '0',
      '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '33', '-row-mt', '1', '-c:a', 'libopus', '-b:a', '96k', '-c:s', 'webvtt', `${base}.webm`], `${id}: encoding the WebM`);
  }

  // 6. Check what was made, and write the manifest.
  const probe = JSON.parse(run(tool('ffprobe'), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', '-show_chapters', mp4], `${id}: probing`).trim()) as
    { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string }; chapters: unknown[] };
  // MP4 chapters come with a chapter-text track of their own ("data"); the rest must be exactly one of each.
  const kinds = probe.streams.map((s) => s.codec_type).filter((k) => k !== 'data').sort().join(',');
  if (kinds !== 'audio,subtitle,video') throw new Error(`${id}: the MP4 has streams ${kinds}`);
  const v = probe.streams.find((s) => s.codec_type === 'video')!;
  if (v.width !== t.frame.width || v.height !== t.frame.height) throw new Error(`${id}: the picture is ${v.width}×${v.height}`);
  const got = Number(probe.format.duration);
  if (Math.abs(got - duration) > 1) throw new Error(`${id}: ${got.toFixed(1)} s made, ${duration.toFixed(1)} s expected`);
  if (probe.chapters.length !== chapters.length) throw new Error(`${id}: ${probe.chapters.length} chapters in the MP4, ${chapters.length} expected`);
  const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const files = [mp4, `${base}.en.vtt`, `${base}.chapters.vtt`, `${base}.description.txt`, `${base}.transcript.md`, ...(opts.webm ? [`${base}.webm`] : [])];
  const pace = Director.pace(t);
  fs.writeFileSync(`${base}.json`, JSON.stringify({
    id, title: t.title, summary: t.summary, covers: t.covers, shown: t.shown ?? [], build: t.build, recordedAt: new Date(t.startedAt * 1000).toISOString(),
    seconds: Math.round(got * 10) / 10, cutSeconds: Math.round(cuts.reduce((s, c) => s + c.to - c.from, 0) * 10) / 10,
    chapters: chapters.map((c) => ({ at: Math.round(c.at * 10) / 10, title: c.title })),
    lines: says.length, words: says.reduce((n, s) => n + words(s.caption), 0), wordsPerMinute: pace,
    voice: t.voice, declaredNetwork: t.declaredNetwork, declaredRoutes: t.declaredRoutes ?? [], usedNetwork: t.usedNetwork ?? [], redacted: t.redacted ?? {}, zooms: zoomEvents.length,
    files: Object.fromEntries(files.map((f) => [path.basename(f), sha(f)])),
  }, null, 1));
  return { id, title: t.title, mp4, seconds: got, chapters, cues: cueList, wordsPerMinute: pace };
}

export interface WalkthroughPart { id: string; title: string; seconds: number; build: string; words?: number; files: Record<string, string> }

/** The walkthrough's manifest (D-144): a chapter for each part at the time the part starts, and each part's MP4 by its
 *  SHA-256, so that the walkthrough is published only beside exactly those videos. */
export function walkthroughManifest(name: string, parts: WalkthroughPart[], starts: number[], seconds: number, files: Record<string, string>) {
  const builds = [...new Set(parts.map((p) => p.build))];
  const wordCount = parts.reduce((n, p) => n + (p.words ?? 0), 0);
  return {
    id: name, title: 'ResearchBase: the whole walkthrough', build: builds.length === 1 ? builds[0] : builds.join('+'),
    seconds: Math.round(seconds * 10) / 10, chapters: parts.map((p, i) => ({ at: Math.round((starts[i] ?? 0) * 10) / 10, title: p.title })),
    words: wordCount, wordsPerMinute: Math.round(wordCount / (seconds / 60)),
    parts: parts.map((p) => ({ id: p.id, mp4: p.files[`${p.id}.mp4`] })),
    files,
  };
}

/** Joins the videos, in order, into one walkthrough with a chapter for each video and their captions. */
export function walkthrough(ids: string[], name = 'walkthrough'): string {
  const ffmpeg = tool('ffmpeg');
  const work = path.join(workRoot, name);
  fs.mkdirSync(work, { recursive: true });
  const parts = ids.map((id) => JSON.parse(fs.readFileSync(path.join(outRoot, `${id}.json`), 'utf8')) as WalkthroughPart);
  // Each part starts where the one before ends by its own probed length, as the concat demuxer joins them, not by the
  // manifest's length rounded to 0.1 s, which drifts over nineteen parts (review R5-6d-08).
  const lengths = parts.map((p) => Number((JSON.parse(run(tool('ffprobe'), ['-v', 'fatal', '-print_format', 'json', '-show_format',
    path.join(outRoot, `${p.id}.mp4`)], `walkthrough: probing ${p.id}`).trim()) as { format: { duration: string } }).format.duration));
  const list = parts.map((p) => `file '${path.join(outRoot, `${p.id}.mp4`).replace(/\\/g, '/')}'`).join('\n');
  fs.writeFileSync(path.join(work, 'parts.txt'), list);
  let at = 0;
  const chapters: Cue[] = [];
  const allCues: Cue[] = [];
  for (const [i, p] of parts.entries()) {
    const own = fs.readFileSync(path.join(outRoot, `${p.id}.en.vtt`), 'utf8');
    for (const m of own.matchAll(/(\d\d):(\d\d):(\d\d)\.(\d{3}) --> (\d\d):(\d\d):(\d\d)\.(\d{3})\n([\s\S]*?)(?:\n\n|\n?$)/g)) {
      const sec = (h: string, mi: string, s: string, ms: string) => Number(h) * 3600 + Number(mi) * 60 + Number(s) + Number(ms) / 1000;
      const g = (i: number) => m[i] ?? '0';
      allCues.push({ from: at + sec(g(1), g(2), g(3), g(4)), to: at + sec(g(5), g(6), g(7), g(8)), text: (m[9] ?? '').trim() });
    }
    chapters.push({ from: at, to: at + lengths[i]!, text: p.title });
    at += lengths[i]!;
  }
  const base = path.join(outRoot, name);
  fs.writeFileSync(path.join(work, 'captions.srt'), srt(allCues));
  fs.writeFileSync(`${base}.en.vtt`, vtt(allCues));
  fs.writeFileSync(`${base}.chapters.vtt`, vtt(chapters));
  fs.writeFileSync(path.join(work, 'chapters.ffmeta'), [';FFMETADATA1', 'title=ResearchBase: the whole walkthrough', 'language=eng',
    ...chapters.flatMap((c) => ['[CHAPTER]', 'TIMEBASE=1/1000', `START=${Math.round(c.from * 1000)}`, `END=${Math.round(c.to * 1000)}`, `title=${ffEscape(c.text)}`])].join('\n') + '\n');
  run(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(work, 'parts.txt'),
    '-i', path.join(work, 'captions.srt'), '-i', path.join(work, 'chapters.ffmeta'),
    '-map', '0:v', '-map', '0:a', '-map', '1:s', '-map_metadata', '2', '-map_chapters', '2',
    // The MP4 writer times its chapter track by the least common multiple of the other tracks' time bases (seen with
    // FFmpeg 9.1, not read in its source). The copied video keeps 1/15360 and the captions come at 1/1000000, which
    // makes 48 MHz: a chapter longer than 44.7 s overflows its 32-bit duration, and the chapter track is left out while
    // the video still refers to it. The captions relabelled to 1/1000 keep their times and bring the multiple to
    // 384 kHz (a chapter may then last 93 minutes). A single video, whose video is encoded at 1/30, gets 6 MHz: up to
    // 357 s a chapter. check_videos.py counts the chapter track's samples, so an overflow is found either way.
    '-c:v', 'copy', '-c:a', 'copy', '-c:s', 'mov_text', '-bsf:s', 'setts=time_base=1/1000',
    '-metadata:s:s:0', 'language=eng', '-movflags', '+faststart', `${base}.mp4`], 'walkthrough');
  fs.writeFileSync(`${base}.description.txt`, `ResearchBase: the whole walkthrough\n\n${chapters.map((c) => `${short(c.from)} ${c.text}`).join('\n')}\n`);
  // Its transcript is the parts' own, one heading lower; its manifest names each part's MP4 by its SHA-256, so that a
  // walkthrough can be published only beside exactly the videos it is made of (D-144).
  fs.writeFileSync(`${base}.transcript.md`, ['# ResearchBase: the whole walkthrough', '',
    ...parts.map((p) => fs.readFileSync(path.join(outRoot, `${p.id}.transcript.md`), 'utf8').replace(/^#/gm, '##').trimEnd() + '\n')].join('\n'));
  const probe = JSON.parse(run(tool('ffprobe'), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_chapters', `${base}.mp4`], 'walkthrough: probing').trim()) as
    { format: { duration: string }; chapters: unknown[] };
  const got = Number(probe.format.duration);
  if (Math.abs(got - at) > 1) throw new Error(`walkthrough: ${got.toFixed(1)} s made, ${at.toFixed(1)} s expected`);
  if (probe.chapters.length !== parts.length) throw new Error(`walkthrough: ${probe.chapters.length} chapters in the MP4, ${parts.length} expected`);
  const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const files = Object.fromEntries(['.mp4', '.en.vtt', '.chapters.vtt', '.description.txt', '.transcript.md'].map((s) => [`${name}${s}`, sha(`${base}${s}`)]));
  fs.writeFileSync(`${base}.json`, JSON.stringify(walkthroughManifest(name, parts, chapters.map((c) => c.from), got, files), null, 1));
  return `${base}.mp4`;
}
