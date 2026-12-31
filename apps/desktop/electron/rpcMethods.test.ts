import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RPC_METHODS } from '@researchbase/core/service/rpc';

/**
 * Every call the window makes is one the core answers. A method added to the window and the core but not to the core's
 * table of calls is refused as unknown at run time only (found by folderGroups.spec.ts, D-182); this finds it before.
 */
describe('the window calls only what the core answers', () => {
  it('every this.call(...) in remoteCore.ts names a method of the core\u2019s table', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'remote', 'remoteCore.ts'), 'utf8');
    const called = [...new Set([...source.matchAll(/this\.call(?:<[^>]*>)?\('([A-Za-z]+)'/g)].map((m) => m[1]!))];
    expect(called.length).toBeGreaterThan(100);
    expect(called.filter((m) => !RPC_METHODS.includes(m))).toEqual([]);
  });
});
