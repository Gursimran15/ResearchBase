import os from 'node:os';
import path from 'node:path';

/**
 * Where ResearchBase keeps its data (ADR 0008, DATA_MODEL): the local, non-roaming application-data folder, never
 * Documents (often synchronized to OneDrive) and never the roaming profile. RB_DATA_DIR overrides it for tests and
 * portable use.
 */
export function dataRoot(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = os.homedir()): string {
  if (env.RB_DATA_DIR) return path.resolve(env.RB_DATA_DIR);
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ResearchBase');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'ResearchBase');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'researchbase');
}

/** Known cloud-synchronized folders: a live SQLite database must never be placed in them (REQ-SYNC-05). One rule, in the domain. */
export { looksCloudSynced } from '@researchbase/domain/serverPrep';
