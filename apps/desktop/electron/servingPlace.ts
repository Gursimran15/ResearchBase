import path from 'node:path';
import { looksCloudSynced } from './paths';

/**
 * Where the switch and the connection file of serving may be kept (ADR 0051 §2): the application's own folder, if it is
 * inside this user's own folder and not synchronised with a cloud; otherwise why not. Pure, so that it is tested
 * (review R4-M7-11).
 */
export function servingPlace(root: string, home: string, bundleDir: string): { root: string; extension: string } | { refused: string } {
  const inside = path.relative(path.resolve(home), path.resolve(root));
  if (looksCloudSynced(root)) return { refused: 'ResearchBase keeps its data in a folder synchronised with a cloud, so the library is not served from there. Keep the data folder on this computer to use this.' };
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return { refused: 'ResearchBase keeps its data outside your own user folder, so the library is not served from there. Keep the data folder in your user folder to use this.' };
  return { root, extension: extensionFile(bundleDir) };
}

/**
 * The desktop extension's file: beside the bundles while developing, and in an installed application in its resources,
 * outside the archive `app.asar`, where the core reads it as a plain file (review R4-M7-03; `package.mjs` puts it there).
 */
export function extensionFile(bundleDir: string): string {
  return path.basename(bundleDir).toLowerCase() === 'app.asar' ? path.join(path.dirname(bundleDir), 'researchbase.mcpb') : path.join(bundleDir, 'researchbase.mcpb');
}
