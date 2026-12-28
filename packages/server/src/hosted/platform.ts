/**
 * What the hosted server uses of Cloudflare, written down as far as it is used (Cloudflare's documentation, read
 * 2026-12-19). Structural, so nothing of the platform's own types reaches the rest of the server.
 */
export interface D1Statement {
  bind(...params: unknown[]): D1Statement;
  all<T>(): Promise<D1Result<T>>;
}
export interface D1Result<T> { results: T[]; meta: { changes?: number } }
export interface D1Database {
  prepare(sql: string): D1Statement;
  /** In order, in one transaction; none of it stays when one fails. */
  batch(statements: D1Statement[]): Promise<D1Result<unknown>[]>;
}

export interface R2Object { key: string; size: number; etag: string; uploaded: Date; checksums: { sha256?: ArrayBuffer } }
export interface R2ObjectBody extends R2Object { body: ReadableStream<Uint8Array>; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }
export interface R2Bucket {
  /** Null when `onlyIf` does not hold; nothing is stored then, nor when the digest differs (it throws). */
  put(key: string, value: Uint8Array | ReadableStream<Uint8Array> | string, o?: { sha256?: string; onlyIf?: { etagDoesNotMatch: string } | { etagMatches: string } }): Promise<R2Object | null>;
  get(key: string): Promise<R2ObjectBody | null>;
  head(key: string): Promise<R2Object | null>;
  delete(key: string): Promise<void>;
  list(o: { prefix?: string; cursor?: string; startAfter?: string }): Promise<{ objects: R2Object[]; truncated: boolean; cursor?: string }>;
}
