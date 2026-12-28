// Review M2-11: the evidence behind the M1-08 dispute, kept as a test so that an Electron upgrade shows a change.
// A renderer MessagePort sends to a utility process (the path PDF bytes take): a message that transfers an
// ArrayBuffer arrives with null data (Electron 45.8.2, observed 2026-12-18); a message with the bytes copied
// arrives whole. RemoteCore therefore copies (remoteCore.ts). The earlier wording "dropped" was imprecise: the
// message is delivered, its content is not.
import { expect, test } from '@playwright/test';
import { launch, packagedExe, removeDir, tempData } from './launch';

test('a renderer port message that transfers an ArrayBuffer reaches a utility process without its data; a copied one arrives whole', async () => {
  test.skip(packagedExe() !== null, 'Writes a throwaway child script, which the packaged build need not run.');
  const dataDir = tempData();
  const { app } = await launch(dataDir);
  try {
    const received = await app.evaluate(async ({ BrowserWindow, MessageChannelMain, utilityProcess }) => {
      const gb = (process as unknown as { getBuiltinModule: (m: string) => unknown }).getBuiltinModule;
      const fs = gb('node:fs') as typeof import('node:fs');
      const os = gb('node:os') as typeof import('node:os');
      const path = gb('node:path') as typeof import('node:path');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-transfer-'));
      const child = path.join(dir, 'child.js');
      fs.writeFileSync(child, `
        process.parentPort.once('message', (e) => {
          const port = e.ports[0];
          const got = [];
          port.on('message', (m) => {
            const d = m.data;
            if (d && d.end) { process.parentPort.postMessage(got); return; }
            got.push(d && typeof d === 'object' ? Object.keys(d).map((k) => k + ':' + (d[k] && d[k].byteLength)).join(',') : 'data ' + (d === null ? 'null' : typeof d));
          });
          port.start();
        });`);
      const preload = path.join(dir, 'preload.js');
      fs.writeFileSync(preload, `
        const { ipcRenderer } = require('electron');
        ipcRenderer.on('port', (e) => {
          const p = e.ports[0];
          const b = new Uint8Array([1, 2, 3]).buffer;
          p.postMessage({ transferred: b }, [b]);
          p.postMessage({ copied: new Uint8Array([4, 5]) });
          p.postMessage({ end: true });
        });`);
      const proc = utilityProcess.fork(child);
      const { port1, port2 } = new MessageChannelMain();
      // A message posted before the child has spawned is lost.
      await new Promise<void>((res) => proc.once('spawn', () => res()));
      proc.postMessage(null, [port2]);
      const win = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true } });
      try {
        await win.loadURL('about:blank');
        const got = new Promise((res) => proc.once('message', res));
        win.webContents.postMessage('port', null, [port1]);
        return await Promise.race([got, new Promise((res) => setTimeout(() => res('timeout'), 10_000))]);
      } finally {
        win.destroy();
        proc.kill();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
    expect(received).toEqual(['data null', 'copied:2']);
  } finally {
    await app.close().catch(() => {});
    removeDir(dataDir);
  }
});
