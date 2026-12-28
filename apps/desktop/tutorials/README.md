# Tutorial videos

Recorded from the real application with invented data, narrated by an offline voice.

## Making them

```powershell
python tools/tutorials/setup_tools.py          # once: FFmpeg, the voice, into .tools/ (checked by SHA-256)
cd apps/desktop
npm run build; npm run build:electron           # the development build; or RB_PACKAGED=1 with a packaged test build
npm run tutorials                               # every script: records, narrates, makes release/tutorials/<id>.mp4
npm run tutorials -- 00-overview                # one video
npm run tutorials:assemble -- 00-overview 02-import --walkthrough   # remake from recordings already made
npm run tutorials:assemble -- --walkthrough-only 00-overview 01-first-start …   # only join the videos made, in order
```

The walkthrough is written with a manifest, `walkthrough.json`, that names each part's MP4 by its SHA-256 and has a transcript of its own. `tools/tutorials/check_videos.py` checks that the parts are the videos of the same folder, in order, and `tools/public/publish.py videos` publishes it only beside exactly those videos (D-144). `RB_TUTORIAL_OUT` writes to another folder: a release writes to `release/<version>/tutorials`.

`RB_TUTORIAL_ASSEMBLE=0` records only. `RB_TUTORIAL_WEBM=1` also makes WebM files. `RB_TUTORIAL_THREADS=4` limits the encoder to four threads, and so its memory, on a busy computer: record with `RB_TUTORIAL_ASSEMBLE=0` first, then encode on its own.

After making them, `node tutorials/coverage.ts` writes [COVERAGE.md](COVERAGE.md): every area of the rail and every Settings section, with the videos that open them on screen, and what each video covers. It exits 1 while an area or a section is in no video.

Each video is written to `apps/desktop/release/tutorials/`, which Git ignores. Its files are:

- `<id>.mp4`: H.264/AAC, 1920 × 1080, with a subtitle track and chapters;
- `<id>.en.vtt`: the captions;
- `<id>.chapters.vtt`: the chapters;
- `<id>.description.txt`: the description, with chapter times;
- `<id>.transcript.md`: the transcript;
- `<id>.json`: the manifest, with length, words a minute, the build recorded, what was shown and checksums.

The recordings themselves (frames and narration) are kept in `test-results/tutorials-work/` until they are made again.

## Writing a script

A script is `scripts/<nn>-<name>.tutorial.ts`:

```ts
tutorial({ id, title, summary, covers: ['feature:…', 'failure:…', 'recovery:…'], setup? }, async (d) => {
  const me = d.on;                      // the window on camera
  d.chapter('Import a PDF');
  await me.click(locator);              // glides the cursor there, rings the click
  await d.say('Choose Import.', { during: () => me.point(locator) });   // narration while something happens
  await me.press('Control+K');          // shows the keys
  await d.zoom(locator); await d.unzoom();
});
```

- **Targets** are found by role and name, as a screen reader hears them. To see the names of every area, run `RB_PROBE=1 npm run tutorials -- probe`, which writes `test-results/tutorials-probe/*.yml`.
- **Data:** only the invented example (`standardSetup`) and synthetic files, prepared in `setup`, before the recording starts. Never use real papers or keys.
- **Privacy** (`privacy.ts`): this computer's user name, home folder and name, and key-like text, are blurred as they appear, before they are painted. Before each line and after each action the window is checked for any of them in clear; one fails the recording. Declare a value the script reads as secret with `actor.secret(value)`; type one with `actor.type(field, value, { secret: true })`, which blurs the field before the first character. Blur anything else of this computer's with `actor.blur(selector)`, a rule for the rest of the recording that the check verifies, and say so in the narration only where the picture shows it blurred: the data folder lies in the home folder on Windows, not on macOS or Linux. The redaction is in every document of a window, also after it reloads, and a window without it fails the recording. The manifest's `redacted` counts what was blurred.
- **Several computers:** `d.actor('member')` starts a second window with its own data folder, and `d.cut('member')` puts it on screen.
- **Honesty:** a video never shows a stand-in as a working outside service. A scene against a local server says that it is local.
