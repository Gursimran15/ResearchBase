import type { Gateway, Route, RouteSpec } from '../net/gateway';
import type { SecretStore } from './serverSession';

/**
 * A place outside this computer for copies of a person's backups (REQ-MS-01, REQ-MS-03). The core knows only this; who
 * answers is an adapter that the application hands in (`packages/adapters-microsoft`), and without one nothing changes.
 * What goes there is encrypted before it is given to the place (`cloudBackups.ts`).
 */
export interface Registration { clientId: string; tenant: string }

/** Why a place did not do it, in words for the person. `code` is the same for every place. */
export class PlaceError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface PlacedFile { id: string; name: string; size: number }
export interface BackupPlace {
  /** What is wrong with a registration, or null. */
  problem(r: Registration): string | null;
  /** Through the person's browser; the name of the account that signed in. */
  signIn(signal: AbortSignal): Promise<{ account: string | null }>;
  signOut(): Promise<void>;
  signedIn(): Promise<boolean>;
  /** Every file in the application's own folder there. */
  list(signal: AbortSignal): Promise<PlacedFile[]>;
  /** A new file; a name that is taken is refused with `exists`, never replaced. */
  put(name: string, file: string, o: { signal: AbortSignal; sent: (bytes: number) => void }): Promise<PlacedFile>;
  /** Into a file that does not exist yet. */
  get(id: string, into: string, o: { signal: AbortSignal; got: (bytes: number) => void }): Promise<void>;
  remove(id: string, signal: AbortSignal): Promise<void>;
}

/**
 * A place for many sealed objects, in folders one level deep (null: in none), for a group server whose files lie elsewhere
 * (REQ-MS-02). Names have small letters, digits, `.`, `_` and `-`.
 */
export interface ObjectPlace {
  /** Nothing where there is no such folder. */
  list(folder: string | null): Promise<{ files: string[]; folders: string[] }>;
  get(folder: string | null, name: string): Promise<Uint8Array | null>;
  /** A new object; a name that is taken is refused with `exists`, never replaced. */
  put(folder: string | null, name: string, bytes: Uint8Array): Promise<void>;
  remove(folder: string | null, name: string): Promise<void>;
}

type GatewayWith = (routes: Partial<Record<Route, RouteSpec>>) => Gateway;
export interface PlaceTools {
  gateway: GatewayWith;
  /** The same over the connection that reaches public addresses only, for addresses the place names. */
  links: GatewayWith;
  secrets: SecretStore;
  openBrowser: (url: string, signal?: AbortSignal) => Promise<boolean>;
  registration: () => Registration;
}
export type MakePlace = (tools: PlaceTools) => BackupPlace;
