// The folder electron-builder downloads its tools into (ELECTRON_BUILDER_CACHE).
//
// Some of those tools are CommonJS scripts that Node runs from there, such as the icon tool that makes the macOS
// icon. The default folder lies inside apps/desktop, whose package.json says "type": "module", so Node took them for
// ES modules and stopped at `require` ("require is not defined in ES module scope"): the first macOS run on GitHub
// failed so (2026-12-28). A package.json of the folder's own, saying "commonjs", is the nearest one for every file in
// it, so they are read as what they are, whatever the application's own setting.
import fs from 'node:fs';
import path from 'node:path';

export function commonJsCache(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'package.json');
  if (fs.existsSync(file)) {
    let type;
    try {
      type = JSON.parse(fs.readFileSync(file, 'utf8')).type;
    } catch {
      type = undefined;
    }
    if (type !== 'commonjs') throw new Error(`${file} exists but does not say "type": "commonjs"; the tools in that folder need it`);
    return file;
  }
  fs.writeFileSync(file, `${JSON.stringify({ type: 'commonjs' })}\n`);
  return file;
}
