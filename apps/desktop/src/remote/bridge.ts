/** The frozen object the preload exposes as `window.rb` in the desktop application (ADR 0008). */
export interface RbBridge {
  call(method: string, args: unknown[]): Promise<{ t: 'result'; id: number; ok: boolean; value?: unknown; error?: { code: string; message: string; about?: string; reason?: string } }>;
  onEvent(cb: (e: unknown) => void): void;
  openExternal(url: string): Promise<boolean>;
  info(): Promise<unknown>;
  /** Prints a self-contained HTML report to PDF (D-63); null if it could not. */
  printPdf(html: string): Promise<Uint8Array | null>;
  /** Shows the system's print dialog for a self-contained HTML document (Run 4 W7); false if it could not. */
  printHtml?(html: string): Promise<boolean>;
  /** Zooms the whole window: in (1), out (-1) or back to 100 % (0). */
  zoomWindow?(dir: 1 | -1 | 0): Promise<void>;
}

export function desktopBridge(): RbBridge | null {
  const rb = (globalThis as { rb?: RbBridge }).rb;
  return rb && typeof rb.call === 'function' && typeof rb.onEvent === 'function' ? rb : null;
}
