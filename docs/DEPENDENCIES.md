# Dependencies and their licences

Made by `node tools/notices.mjs` from the source maps of the builds and from the lock file. Do not edit it by hand: `npm run check:notices` fails when it is out of date.

## What ships

| Package | Version | Licence | In |
|---|---|---|---|
| electron | 45.8.2 | MIT | application |
| @hono/node-server | 2.1.13 | MIT | group server |
| accepts | 1.3.9 | MIT | group server |
| content-disposition | 1.0.1 | MIT | group server |
| content-type | 1.0.5 | MIT | group server |
| cookies | 0.9.2 | MIT | group server |
| debug | 4.4.3 | MIT | group server |
| deep-equal | 1.0.1 | MIT | group server |
| delegates | 1.0.0 | MIT | group server |
| depd | 2.0.0 | MIT | group server |
| destroy | 1.2.0 | MIT | group server |
| ee-first | 1.1.1 | MIT | group server |
| encodeurl | 2.0.3 | MIT | group server |
| escape-html | 1.0.3 | MIT | group server |
| fresh | 0.5.2 | MIT | group server |
| hono | 5.0.3 | MIT | group server |
| http-assert | 1.5.0 | MIT | group server |
| http-errors | 2.0.1 | MIT | group server |
| inherits | 2.0.4 | ISC | group server |
| jose | 6.3.1 | MIT | group server |
| katex | 0.19.1 | MIT | application |
| keygrip | 1.1.0 | MIT | group server |
| koa | 3.3.1 | MIT | group server |
| koa-compose | 4.1.0 | MIT | group server |
| lucide-react | 1.94.0 | ISC | application |
| media-typer | 1.1.1 | MIT | group server |
| mime-db | 1.54.0 | MIT | group server |
| mime-types | 3.0.2 | MIT | group server |
| ms | 2.1.3 | MIT | group server |
| negotiator | 0.6.5 | MIT | group server |
| oauth4webapi | 3.8.9 | MIT | application, group server |
| oidc-provider | 9.16.1 | MIT | group server |
| on-finished | 2.4.2 | MIT | group server |
| parseurl | 1.3.3 | MIT | group server |
| pdfjs-dist | 6.5.438 | Apache-2.0 | application |
| react | 19.3.1 | MIT | application |
| react-dom | 19.3.1 | MIT | application |
| scheduler | 0.28.0 | MIT | application |
| setprototypeof | 1.2.0 | ISC | group server |
| statuses | 2.0.2 | MIT | group server |
| supports-color | 10.2.2 | MIT | group server |
| toidentifier | 1.0.1 | MIT | group server |
| tsscmp | 1.0.6 | MIT | group server |
| type-is | 2.1.0 | MIT | group server |
| vary | 1.1.2 | MIT | group server |

- Electron contains Chromium, Node.js and SQLite. Their licences lie beside the application in `LICENSES.chromium.html`; on macOS, inside it, in `ResearchBase.app/Contents/Resources`. FFmpeg, one of them, is under the LGPL 2.1 and is a library file of its own (`ffmpeg.dll` on Windows, `libffmpeg.so` on Linux, `libffmpeg.dylib` inside the bundle's Electron framework on macOS), as that licence asks.
- The fonts of KaTeX are under the SIL Open Font License 1.1.
- PDF.js needs character maps, fonts and decoders, which have licences of their own. Its Liberation Sans 1, under the GPL 2, does not ship: version 2.1.5 under the SIL Open Font License takes its place.
- All texts are in the application under **Settings › About › Licences**, beside it in `THIRD_PARTY_NOTICES.txt` (on macOS in `Contents/Resources`), and beside the built server.
- No code of Paperbraid or Scholaris is in ResearchBase.

ResearchBase itself is under the Apache License 2.0 (`LICENSE`, `NOTICE`; Q-11). As far as the implementer can judge, none of these licences stands against it. This is not legal advice.

## What is used only to build and test

- **Tutorial videos (ADR 0055), on the computer that makes them, never shipped:**
  - FFmpeg 9.1, the essentials build of gyan.dev, under GPL-3.0;
  - Kokoro-82M v1.0, under Apache-2.0, through kokoro-onnx 0.6.1 (MIT) and the packages of `tools/tutorials/tts-requirements.txt`, which include phonemizer and espeak-ng (GPL-3.0) for pronunciation.
  
  `tools/tutorials/setup_tools.py` fetches them into `.tools/`, ignored by Git, and checks each file by SHA-256. The videos made with them carry none of their code.

518 packages that are in no build. Those under a licence that may ask for more than its text are named.

| Licence | Packages | Names |
|---|---|---|
| (MIT OR CC0-1.0) | 1 | type-fest |
| (WTFPL OR MIT) | 1 | utf8-byte-length |
| 0BSD | 1 |  |
| Apache-2.0 | 54 |  |
| Apache-2.0 AND LGPL-3.0-or-later | 3 | @img/sharp-win32-arm64, @img/sharp-win32-ia32, @img/sharp-win32-x64 |
| Apache-2.0 AND LGPL-3.0-or-later AND MIT | 1 | @img/sharp-wasm32 |
| BSD-2-Clause | 8 |  |
| BSD-3-Clause | 11 |  |
| BlueOak-1.0.0 | 12 |  |
| CC0-1.0 | 1 |  |
| ISC | 26 |  |
| LGPL-3.0-or-later | 10 | @img/sharp-libvips-darwin-arm64, @img/sharp-libvips-darwin-x64, @img/sharp-libvips-linux-arm, @img/sharp-libvips-linux-arm64, @img/sharp-libvips-linux-ppc64, @img/sharp-libvips-linux-riscv64, @img/sharp-libvips-linux-s390x, @img/sharp-libvips-linux-x64, @img/sharp-libvips-linuxmusl-arm64, @img/sharp-libvips-linuxmusl-x64 |
| MIT | 301 |  |
| MIT OR Apache-2.0 | 1 | @cloudflare/workers-types |
| MPL-2.0 | 14 | @axe-core/playwright, axe-core, lightningcss, lightningcss-android-arm64, lightningcss-darwin-arm64, lightningcss-darwin-x64, lightningcss-freebsd-x64, lightningcss-linux-arm-gnueabihf, lightningcss-linux-arm64-gnu, lightningcss-linux-arm64-musl, lightningcss-linux-x64-gnu, lightningcss-linux-x64-musl, lightningcss-win32-arm64-msvc, lightningcss-win32-x64-msvc |
| Python-2.0 | 1 | argparse |
| WTFPL | 1 | truncate-utf8-bytes |
| WTFPL OR ISC | 1 | sanitize-filename |
