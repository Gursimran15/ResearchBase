// @vitest-environment node
/// <reference types="node" />
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOURS } from '../src/tours/tours';

// REQ-UX-08, ADR 0053 §4 (review R4-4-03): the tours and the videos are one source. Every tour is played, by its own
// steps, in at least one video (`tourScene`), so a renamed control or a changed sentence of a tour changes that video
// too; `tourScene` fails the recording where a step's control is not found.
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'scripts');
const scenes = fs.readdirSync(dir).filter((f) => f.endsWith('.tutorial.ts') && !f.startsWith('probe')).flatMap((f) => {
  const text = fs.readFileSync(path.join(dir, f), 'utf8');
  return [...text.matchAll(/tourScene\(d, '([a-z-]+)'(?:, \{ steps: \[([\d, ]+)\] \})?\)/g)].map((m) => ({ video: f, id: m[1]!, steps: m[2] ? m[2].split(',').map((x) => Number(x.trim())) : null }));
});

describe('the tours in the videos', () => {
  it('every tour is played in at least one video', () => {
    const played = new Set(scenes.map((s) => s.id));
    expect(TOURS.map((t) => t.id).filter((id) => !played.has(id))).toEqual([]);
  });

  it('each scene names a tour and steps that exist, and plays a step with a control', () => {
    for (const s of scenes) {
      const tour = TOURS.find((t) => t.id === s.id);
      expect(tour, `${s.video}: tour ${s.id}`).toBeDefined();
      for (const i of s.steps ?? []) expect(tour!.steps[i], `${s.video}: tour ${s.id}, step ${i + 1}`).toBeDefined();
      expect((s.steps ?? tour!.steps.map((_, n) => n)).some((i) => tour!.steps[i]!.target), `${s.video}: tour ${s.id}`).toBe(true);
    }
  });
});
