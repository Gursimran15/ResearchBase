import type { RecordDb, Statement } from '../../db';

/** Gives a group `grants` shared files and `deleted` deleted papers, as a long use leaves them, straight into its database. */
export async function longUsed(db: RecordDb, o: { workspaceId: string; projectId: string; grants: number; deleted: number }): Promise<void> {
  const { workspaceId: ws, projectId: p } = o;
  const have = (await db.all<{ g: number; d: number }>('SELECT (SELECT COUNT(*) FROM file_grant) AS g, (SELECT COUNT(*) FROM sync_record WHERE deleted = 1) AS d'))[0]!;
  const by = (await db.all<{ id: string }>("SELECT id FROM workspace_member WHERE workspace_id = ? AND role = 'owner' LIMIT 1", [ws]))[0]!.id;
  const at = '2026-01-01T00:00:00.000Z';
  const each = (from: number, to: number) => `WITH RECURSIVE c(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM c WHERE i + 1 < ${to}) `;
  const s: Statement[] = [];
  for (let i = have.g; i < o.grants; i += 500) {
    const c = each(i, Math.min(i + 500, o.grants));
    s.push(
      { sql: `INSERT INTO file_object (workspace_id, sha256, size, parts, part_digests, upload_id, created_at) ${c} SELECT ?, printf('%064x', i), 1000, 1, '[]', 'upload_seeded_' || i, ? FROM c`, params: [ws, at] },
      { sql: `INSERT INTO file_version (workspace_id, id, work_id, sha256, size, kind, label, file_name, created_by, created_at) ${c} SELECT ?, 'ver_seeded_' || i, 'work_' || printf('%06d', i % 900), printf('%064x', i), 1000, 'pdf', '', 'paper.pdf', ?, ? FROM c`, params: [ws, by, at] },
      { sql: `INSERT INTO file_grant (id, workspace_id, version_id, project_id, basis, licence, approved_by, approved_at, decided_policy, decided_audience, decided_confirmed) ${c} SELECT 'grant_seeded_' || printf('%014d', i), ?, 'ver_seeded_' || i, ?, 'open-licence', 'CC BY 4.0', ?, ?, 'any-audience', 'group', 1 FROM c`, params: [ws, p, by, at] },
    );
  }
  if (have.d < o.deleted) s.push(
    { sql: `INSERT INTO sync_record (workspace_id, id, kind, body, version, deleted, op_id, by_member, at, seq) ${each(have.d, o.deleted)} SELECT ?, 'gone_' || printf('%06d', i), 'work', '{"title":"Deleted"}', 2, 1, 'op_gone_' || i, ?, ?, (SELECT sync_seq FROM workspace WHERE id = ?) + i + 1 FROM c`, params: [ws, by, at, ws] },
    { sql: 'UPDATE workspace SET sync_seq = (SELECT MAX(seq) FROM sync_record WHERE workspace_id = workspace.id) WHERE id = ?', params: [ws] },
  );
  await db.batch(s);
}
