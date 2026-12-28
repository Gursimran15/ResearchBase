import { SimulatedCore } from './simulatedCore';
import { DOCUMENTS } from './fixtures/papers';

/**
 * Journey-level checks of the simulated core against the Phase 0 review's
 * prototype brief (P1-1) and critical findings. These test the demonstrated
 * behaviour, not a production backend.
 */

const lattice = DOCUMENTS.find((d) => d.workId === 'w-lattice')!;
const tick = (core: SimulatedCore, n = 30) => {
  for (let i = 0; i < n; i++) (core as unknown as { tick: () => void }).tick();
};

describe('second member with an empty library (P1-1 journey 3, P0-1)', () => {
  it('Ben sees shared projects but not the restricted proposal, and no private annotations', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    const s = core.getSnapshot();
    expect(s.projects.map((p) => p.name)).toContain('Adaptive Edge Caching');
    expect(s.projects.map((p) => p.name)).not.toContain('Proposal: cache-aware routing (2027)');
    expect(s.discussions.some((d) => d.projectId === 'p-grant')).toBe(false);
    expect(s.annotations.some((a) => a.id === 'an-private-1')).toBe(false);
    expect(s.annotations.some((a) => a.id === 'an-shared-1')).toBe(true);
    // Restricted folder contents are not visible either.
    expect(s.collections.some((c) => c.id === 'c-cache-drafts')).toBe(false);
    expect(s.works.some((w) => w.work.status === 'unpublished')).toBe(false);
    // Activity about the hidden project does not leak.
    expect(s.activity.every((a) => a.projectId !== 'p-grant')).toBe(true);
  });

  it('Ben opens the exact shared version without re-import while online, and is told why when offline', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    const wv = core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!;
    expect(wv.versions.find((v) => v.version.id === 'v-lattice-2')!.fileAvailable).toBe(true);
    const opened = core.openDocument('w-lattice');
    expect('doc' in opened && opened.versionId).toBe('v-lattice-2');
    // Metadata-only residency offline: not on this computer.
    const core2 = new SimulatedCore();
    await core2.switchPersona('m-ben');
    await core2.setOnline(false);
    const r = core2.openDocument('w-lattice');
    expect('error' in r && r.error).toMatch(/not stored on this computer/);
  });

  it('a link-only paper offers metadata and source link, never the file', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    const wv = core.getSnapshot().works.find((w) => w.work.id === 'w-cdnmeasure')!;
    expect(wv.versions.every((v) => !v.fileAvailable)).toBe(true);
    const r = core.openDocument('w-cdnmeasure');
    expect('error' in r && r.error).toMatch(/not shared with your projects/);
  });
});

describe('rights-aware file sharing (P0-2, P1-14)', () => {
  it('unknown rights create a link-only grant and upload nothing', async () => {
    const core = new SimulatedCore();
    const before = core.getSnapshot().sync.quota.usedMb;
    const r = await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'unknown', licence: '', note: '', confirmed: true });
    expect(r.outcome).toBe('link-only');
    expect(core.getSnapshot().sync.transfers).toHaveLength(0);
    expect(core.getSnapshot().sync.quota.usedMb).toBe(before);
  });

  it('an open licence uploads, reserves quota, and publishes the grant only after verification', async () => {
    const core = new SimulatedCore();
    const ws = core.getSnapshot().works.find((w) => w.versions.some((v) => v.version.id === 'v-sketch-1'));
    expect(ws).toBeDefined();
    const r = await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'open-licence', licence: 'CC BY 4.0', note: '', confirmed: true });
    expect(r.outcome).toBe('file');
    let s = core.getSnapshot();
    expect(s.sync.transfers[0]).toMatchObject({ direction: 'upload', state: 'running' });
    expect(s.sync.quota.reservedMb).toBeGreaterThan(0);
    // Ben cannot download until the upload completes.
    tick(core);
    s = core.getSnapshot();
    expect(s.sync.transfers[0]!.state).toBe('done');
    expect(s.sync.quota.reservedMb).toBe(0);
    await core.switchPersona('m-ben');
    const v = core.getSnapshot().works.flatMap((w) => w.versions).find((x) => x.version.id === 'v-sketch-1');
    expect(v?.fileAvailable).toBe(true);
  });

  it('without the uploader’s confirmation, nothing is uploaded; an institutional licence shares a link only (D-46)', async () => {
    const core = new SimulatedCore();
    const r = await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'open-licence', licence: 'CC BY 4.0', note: '', confirmed: false });
    expect(r.outcome).toBe('needs-confirmation');
    expect(core.getSnapshot().sync.transfers).toHaveLength(0);
    const i = await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'institutional-licence', licence: 'Institutional licence', note: '', confirmed: true });
    expect(i.outcome).toBe('link-only');
    expect(core.getSnapshot().sync.transfers).toHaveLength(0);
  });

  it('the server decides again from its own project record and refuses a file its policy does not allow (D-46)', async () => {
    const core = new SimulatedCore();
    // The administrator changed the policy on the server; this device has not pulled it yet.
    const server = (core as unknown as { s: { server: { projects: { id: string; fileSharing?: string }[] } } }).s.server;
    server.projects = server.projects.map((p) => (p.id === 'p-cache' ? { ...p, fileSharing: 'none' } : p));
    const r = await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'open-licence', licence: 'CC BY 4.0', note: '', confirmed: true });
    expect(r.outcome).toBe('file');
    tick(core);
    await core.syncNow();
    await core.switchPersona('m-ben');
    expect(core.getSnapshot().works.flatMap((w) => w.versions).find((x) => x.version.id === 'v-sketch-1')?.fileAvailable).not.toBe(true);
    await core.switchPersona('m-ada');
    expect(core.getSnapshot().notices.map((n) => n.text).join(' ')).toMatch(/administrator has not allowed files/);
  });

  it('an interrupted upload does not publish the file and can be retried', async () => {
    const core = new SimulatedCore();
    await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'own-work', licence: '', note: '', confirmed: true });
    tick(core, 1);
    await core.simulateTransferInterruption();
    expect(core.getSnapshot().sync.transfers[0]!.state).toBe('failed');
    await core.switchPersona('m-ben');
    // Not published: Ben gets neither the file nor a reference to the version.
    expect(core.getSnapshot().works.flatMap((w) => w.versions).find((x) => x.version.id === 'v-sketch-1')?.fileAvailable).not.toBe(true);
    await core.switchPersona('m-ada');
    await core.retryTransfer(core.getSnapshot().sync.transfers[0]!.id);
    tick(core);
    expect(core.getSnapshot().sync.transfers[0]!.state).toBe('done');
  });
});

describe('annotations are private by default (P1-5)', () => {
  it('a private annotation never enters the outbox; an explicit share does', async () => {
    const core = new SimulatedCore();
    await core.setOnline(false);
    const piece = lattice.pieces[1]!;
    const anchor = { versionId: lattice.versionId, pieceId: piece.id, quote: 'x', prefix: '', suffix: '', start: 0, end: 1, page: piece.page };
    await core.addAnnotation({ workId: 'w-lattice', anchor, category: 'claim', body: 'mine', audience: { kind: 'private' } });
    expect(core.getSnapshot().sync.outbox).toHaveLength(0);
    await core.addAnnotation({ workId: 'w-lattice', anchor, category: 'claim', body: 'for the group', audience: { kind: 'project', projectId: 'p-cache' } });
    expect(core.getSnapshot().sync.outbox).toHaveLength(1);
    await core.setOnline(true);
    await core.switchPersona('m-ben');
    const bodies = core.getSnapshot().annotations.map((a) => a.body);
    expect(bodies).toContain('for the group');
    expect(bodies).not.toContain('mine');
  });

  it('reading progress stays on the device', async () => {
    const core = new SimulatedCore();
    await core.setPieceState('w-lattice', lattice.pieces[3]!.id, 'read');
    await core.switchPersona('m-ben');
    expect(core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!.reader).toBeNull();
  });
});

describe('offline edits, conflicts and recovery (P0-3)', () => {
  it('a concurrent edit while offline becomes a conflict that keeps both versions', async () => {
    const core = new SimulatedCore();
    await core.setOnline(false);
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-admission')!;
    await core.saveWikiPage({ id: page.id, title: page.title, body: `${page.body}\nMy offline addition.`, tags: page.tags, parentId: null, audience: page.audience, workspaceId: page.workspaceId });
    expect(core.getSnapshot().sync.outbox).toHaveLength(1);
    await core.simulateRemoteEdit();
    await core.setOnline(true);
    const s = core.getSnapshot();
    expect(s.sync.conflicts).toHaveLength(1);
    expect(s.sync.conflicts[0]!.mine).toContain('My offline addition.');
    expect(s.sync.conflicts[0]!.theirs).toContain('added on another device');
    await core.resolveConflict(s.sync.conflicts[0]!.id, 'both');
    const body = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-admission')!.body;
    expect(body).toContain('My offline addition.');
    expect(body).toContain('added on another device');
    expect(core.getSnapshot().sync.conflicts).toHaveLength(0);
  });

  it('keeping their version saves my text as a private page, never discarding it', async () => {
    const core = new SimulatedCore();
    await core.setOnline(false);
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-admission')!;
    await core.saveWikiPage({ id: page.id, title: page.title, body: 'My lonely offline text.', tags: page.tags, parentId: null, audience: page.audience, workspaceId: page.workspaceId });
    await core.simulateRemoteEdit();
    await core.setOnline(true);
    await core.resolveConflict(core.getSnapshot().sync.conflicts[0]!.id, 'theirs');
    const copy = core.getSnapshot().wikiPages.find((p) => p.title.startsWith('Conflict copy:'));
    expect(copy?.body).toBe('My lonely offline text.');
    expect(copy?.audience).toEqual({ kind: 'private' });
    expect(core.getSnapshot().sync.outbox).toHaveLength(0);
  });

  it('a deleted shared page is recoverable', async () => {
    const core = new SimulatedCore();
    await core.deleteWikiPage('wk-onehit');
    expect(core.getSnapshot().wikiPages.some((p) => p.id === 'wk-onehit')).toBe(false);
    expect(core.getSnapshot().sync.deleted.map((d) => d.id)).toContain('wk-onehit');
    await core.restoreDeleted('wk-onehit');
    expect(core.getSnapshot().wikiPages.find((p) => p.id === 'wk-onehit')!.body).toContain('One-hit wonders');
  });

  it('replaying a lost acknowledgement has no second effect', async () => {
    const core = new SimulatedCore();
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-drift')!;
    await core.saveWikiPage({ id: page.id, title: page.title, body: `${page.body}\nmore`, tags: page.tags, parentId: null, audience: page.audience, workspaceId: page.workspaceId });
    const v = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-drift')!.serverVersion;
    expect(await core.simulateLostAck()).toBe('accepted');
    expect(core.getSnapshot().wikiPages.find((p) => p.id === 'wk-drift')!.serverVersion).toBe(v);
  });
});

describe('revocation (P0-4)', () => {
  it('a revoked device locks shared content at next contact and keeps personal work', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    await core.createProject({ workspaceId: core.getSnapshot().workspaces.find((w) => w.kind === 'personal')!.id, name: 'Ben private', description: '', visibility: 'private' });
    await core.setOnline(false);
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-onehit')!;
    await core.saveWikiPage({ id: page.id, title: page.title, body: `${page.body}\nBen offline`, tags: [], parentId: null, audience: page.audience, workspaceId: page.workspaceId });
    await core.switchPersona('m-chandra');
    await core.revokeDevice('m-ben', 'dev-ben-laptop');
    await core.switchPersona('m-ben');
    // Still offline: no confirmation yet, so nothing is locked or deleted.
    expect(core.getSnapshot().sync.locked.workspaceIds).toHaveLength(0);
    await core.setOnline(true);
    const s = core.getSnapshot();
    expect(s.sync.locked.workspaceIds).toEqual(['ws-lab']);
    expect(s.works.filter((w) => w.work.workspaceId === 'ws-lab')).toHaveLength(0);
    expect(s.wikiPages.some((p) => p.workspaceId === 'ws-lab')).toBe(false);
    expect(s.sync.quarantined).toHaveLength(1);
    expect(s.projects.map((p) => p.name)).toContain('Ben private');
    // The server never received the quarantined change.
    await core.switchPersona('m-ada');
    expect(core.getSnapshot().wikiPages.find((p) => p.id === 'wk-onehit')!.body).not.toContain('Ben offline');
  });

  it('the last owner cannot be removed or demoted', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-chandra');
    await core.setMemberRole('m-chandra', 'admin');
    expect(core.getSnapshot().members.find((m) => m.id === 'm-chandra')!.role).toBe('owner');
    expect(core.getSnapshot().notices.some((n) => /last owner/.test(n.text))).toBe(true);
  });

  it('a researcher cannot manage members (server re-checks authorization)', async () => {
    const core = new SimulatedCore();
    await core.removeMember('m-ben');
    expect(core.getSnapshot().members.find((m) => m.id === 'm-ben')!.status).toBe('active');
  });
});

describe('selective synchronization (P1-13)', () => {
  it('a paper rule overrides the project rule and downloads automatically', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    expect(core.getSnapshot().works.find((w) => w.work.id === 'w-hashring')!.sync.residency).toBe('metadata');
    await core.addSyncRule({ scope: { kind: 'paper', workId: 'w-hashring' }, residency: 'offline' });
    const wv = core.getSnapshot().works.find((w) => w.work.id === 'w-hashring')!;
    expect(wv.sync.residency).toBe('offline');
    expect(core.getSnapshot().sync.transfers.some((t) => t.versionId === 'v-hashring-1')).toBe(true);
    tick(core);
    expect(core.getSnapshot().works.find((w) => w.work.id === 'w-hashring')!.versions[0]!.downloaded).toBe(true);
  });

  it('a new paper added to a selected subtree arrives automatically on the subscriber', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    await core.addSyncRule({ scope: { kind: 'collection', collectionId: 'c-cache-methods', includeDescendants: true }, residency: 'offline' });
    await core.switchPersona('m-ada');
    const ids = await core.commitImport([{ id: 'x', title: 'A brand new synthetic method', authors: 'Doe', year: 2026, confidence: 1, duplicateOf: null, citationKey: 'doe2026new', keyNote: null, hasPdf: false, decision: 'import' }], { projectId: 'p-cache', collectionId: 'c-cache-learned' }, 'pdf');
    await core.switchPersona('m-ben');
    const wv = core.getSnapshot().works.find((w) => w.work.id === ids[0]);
    expect(wv?.sync.residency).toBe('offline');
  });

  it('online-only projects never keep a persistent copy', async () => {
    const core = new SimulatedCore();
    const wv = core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!;
    expect(wv.projectIds).toContain('p-grant');
    await core.downloadVersion('v-rov-1');
    expect(core.getSnapshot().notices.some((n) => /online-only/.test(n.text))).toBe(true);
  });

  it('a paper set to online only (D-47) shows that setting as its own and refuses a download, with its own explanation', async () => {
    const core = new SimulatedCore({ persist: false });
    const before = core.getSnapshot().works.find((w) => w.work.id === 'w-hashring')!;
    expect(before.sync.residency).toBe('offline');
    await core.addSyncRule({ scope: { kind: 'paper', workId: 'w-hashring' }, residency: 'online-only' });
    const after = core.getSnapshot().works.find((w) => w.work.id === 'w-hashring')!;
    expect(after.sync).toMatchObject({ residency: 'online-only', cappedByPolicy: false, inherited: false });
    await core.downloadVersion('v-hashring-1');
    expect(core.getSnapshot().notices.at(-1)!.text).toMatch(/set to online only/);
    expect(core.getSnapshot().sync.transfers.some((tr) => tr.versionId === 'v-hashring-1')).toBe(false);
  });
});

describe('reading with simulated AI (P1-8)', () => {
  it('refuses Pass 2 requests about unread pieces before generating anything', async () => {
    const core = new SimulatedCore();
    const unread = lattice.pieces.find((p) => !core.getSnapshot().works.find((w) => w.work.id === 'w-lattice')!.reader!.pieces[p.id])!;
    const n = core.getSnapshot().aiFragments.length;
    const r = await core.generateAi('w-lattice', { kind: 'pass2-question', pieceId: unread.id });
    expect(r).toMatchObject({ ok: false });
    expect(core.getSnapshot().aiFragments.length).toBe(n);
    await core.setPieceState('w-lattice', unread.id, 'read');
    expect(await core.generateAi('w-lattice', { kind: 'pass2-question', pieceId: unread.id })).toMatchObject({ ok: true });
  });

  it('AI disabled sends nothing', async () => {
    const core = new SimulatedCore();
    await core.updateSettings({ aiEnabled: false });
    expect(await core.generateAi('w-lattice', { kind: 'pass1-highlights' })).toMatchObject({ ok: false });
  });

  it('a project that forbids AI forbids it for its papers', async () => {
    const core = new SimulatedCore();
    // w-lattice is also in the proposal project; forbidding AI there forbids it for the paper.
    await core.switchPersona('m-chandra');
    await core.updateProject('p-grant', { aiPolicy: 'disabled' });
    await core.switchPersona('m-ada');
    await core.setMode('w-lattice', 'pass1');
    expect(await core.generateAi('w-lattice', { kind: 'pass1-highlights' })).toMatchObject({ ok: false, reason: expect.stringMatching(/disabled for a project/) });
  });

  it('rejects proposed highlights whose quotation is not in the paper', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    await core.setMode('w-lattice', 'pass1');
    const r = await core.generateAi('w-lattice', { kind: 'pass1-highlights' });
    expect(r.ok).toBe(true);
    const frags = core.getSnapshot().aiFragments.filter((f) => f.kind === 'highlight');
    expect(frags.length).toBeGreaterThan(5);
    expect(frags.every((f) => f.quote?.verified)).toBe(true);
    expect(core.getSnapshot().notices.some((n) => /rejected/.test(n.text))).toBe(true);
  });

  it('flags an over-generalized summary sentence', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    await core.setMode('w-lattice', 'standard');
    await core.generateAi('w-lattice', { kind: 'summary-check', summary: 'Lattice improves the hit ratio on every trace.' });
    const f = core.getSnapshot().aiFragments.find((x) => x.kind === 'summary-check')!;
    expect(f.meta?.supported).toBe(false);
  });
});

describe('library, import and backup', () => {
  it('Zotero import includes descendants and lists an item in two collections once', () => {
    const core = new SimulatedCore();
    const top = core.zoteroTree().libraries[0]!.collections[0]!;
    const preview = core.previewImport({ kind: 'zotero', collectionKeys: [top.key], options: { metadata: true, pdfs: true, notes: true, tags: true, annotations: false, mode: 'one-time', keyPolicy: 'keep-native' } });
    const ids = preview.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const walk = (n: typeof top): string[] => [...n.itemKeys, ...n.children.flatMap(walk)];
    expect(preview.length).toBe(new Set(walk(top)).size);
  });

  it('backup and restore bring back a trashed personal paper', async () => {
    const core = new SimulatedCore();
    await core.runBackup();
    await core.trashWorks(['wp-online']);
    expect(core.getSnapshot().works.some((w) => w.work.id === 'wp-online')).toBe(false);
    await core.restoreBackup();
    expect(core.getSnapshot().works.some((w) => w.work.id === 'wp-online')).toBe(true);
  });

  it('copying a personal paper into a group project creates a new record whose file stays local until shared (P0-2)', async () => {
    const core = new SimulatedCore();
    await core.addToProject(['wp-lattice'], 'p-cache', null);
    const s = core.getSnapshot();
    const title = s.works.find((x) => x.work.id === 'wp-lattice')!.work.title;
    const groupCopy = s.works.find((w) => w.work.title === title && w.work.workspaceId === 'ws-lab' && w.work.id !== 'w-lattice' && w.work.id !== 'wp-lattice')!;
    expect(groupCopy).toBeDefined();
    const v = groupCopy.versions[0]!;
    // Ada holds the only copy: she can open it, it is labelled as not shared, and no grant exists (R2-03).
    expect(v.localOnly).toBe(true);
    expect(v.fileAvailable).toBe(true);
    expect(v.grant).toBeNull();
    expect('error' in core.openDocument(groupCopy.work.id)).toBe(false);
    // A sync-rule change and "Free up space" never remove the only copy.
    await core.addSyncRule({ scope: { kind: 'all' }, residency: 'metadata' });
    await core.evictVersion(v.version.id);
    expect(core.getSnapshot().works.find((w) => w.work.id === groupCopy.work.id)!.versions[0]!.localOnly).toBe(true);
    // Ben sees the paper but no reference to the unshared file.
    await core.switchPersona('m-ben');
    expect(core.getSnapshot().works.find((w) => w.work.id === groupCopy.work.id)!.versions).toHaveLength(0);
    // Ada shares it under an open licence; after the verified upload Ben opens that exact version.
    await core.switchPersona('m-ada');
    const r = await core.shareFile({ versionId: v.version.id, projectId: 'p-cache', basis: 'open-licence', licence: 'CC BY 4.0', note: '', confirmed: true });
    expect(r.outcome).toBe('file');
    tick(core);
    await core.switchPersona('m-ben');
    const benView = core.getSnapshot().works.find((w) => w.work.id === groupCopy.work.id)!;
    expect(benView.versions.map((x) => [x.version.id, x.fileAvailable])).toEqual([[v.version.id, true]]);
    // Ben reads the same synthetic pages as the source paper (R2-04).
    const opened = core.openDocument(groupCopy.work.id);
    expect('doc' in opened && opened.doc.pieces.length > 0).toBe(true);
  });

});

describe('corrections after the independent prototype review', () => {
  const editPage = async (core: SimulatedCore, id: string, body: string) => {
    const page = core.getSnapshot().wikiPages.find((p) => p.id === id)!;
    await core.saveWikiPage({ id: page.id, title: page.title, body, tags: page.tags, parentId: null, audience: page.audience, workspaceId: page.workspaceId });
  };

  it('P1-01: two offline edits and a remote edit give one conflict and no lost update', async () => {
    const core = new SimulatedCore();
    await core.setOnline(false);
    await editPage(core, 'wk-admission', 'First offline text.');
    await editPage(core, 'wk-admission', 'Second offline text.');
    expect(core.getSnapshot().sync.outbox).toHaveLength(1);
    await core.simulateRemoteEdit();
    await core.setOnline(true);
    const s = core.getSnapshot();
    expect(s.sync.conflicts).toHaveLength(1);
    expect(s.sync.conflicts[0]!.mine).toBe('Second offline text.');
    // The server still holds the remote edit.
    expect(s.wikiPages.find((p) => p.id === 'wk-admission')!.body).toContain('added on another device');
    expect(s.wikiPages.find((p) => p.id === 'wk-admission')!.body).not.toContain('offline text');
  });

  it('P1-02: a grant is not published while its upload is interrupted, even when synchronizing', async () => {
    const core = new SimulatedCore();
    await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'own-work', licence: '', note: '', confirmed: true });
    tick(core, 1);
    await core.simulateTransferInterruption();
    await core.syncNow();
    await core.switchPersona('m-ben');
    expect(core.getSnapshot().works.flatMap((w) => w.versions).find((x) => x.version.id === 'v-sketch-1')?.fileAvailable).not.toBe(true);
  });

  it('P1-02: sharing while offline publishes only after the upload completes', async () => {
    const core = new SimulatedCore();
    await core.setOnline(false);
    await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'own-work', licence: '', note: '', confirmed: true });
    await core.setOnline(true);
    await core.switchPersona('m-ben');
    expect(core.getSnapshot().works.flatMap((w) => w.versions).find((x) => x.version.id === 'v-sketch-1')?.fileAvailable).not.toBe(true);
  });

  it('P1-02: a contributor cannot start an upload and sees no success', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    const r = await core.shareFile({ versionId: 'v-lattice-2', projectId: 'p-cache', basis: 'open-licence', licence: 'CC BY 4.0', note: '', confirmed: true });
    expect(r.outcome).toBe('blocked');
    expect(core.getSnapshot().sync.transfers).toHaveLength(0);
    expect(core.getSnapshot().notices.some((n) => n.kind === 'success')).toBe(false);
  });

  it('P1-05: a file not on this computer cannot be uploaded from it', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-chandra');
    const r = await core.shareFile({ versionId: 'v-sketch-1', projectId: 'p-cache', basis: 'own-work', licence: '', note: '', confirmed: true });
    expect(r.outcome).toBe('blocked');
    expect(r.explanation).toMatch(/not on this computer/);
  });

  it('P1-03: after revocation only the member\'s own added text is kept, never the shared page', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    await core.setOnline(false);
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-onehit')!;
    await editPage(core, 'wk-onehit', `${page.body}\nBen's own line.`);
    await core.switchPersona('m-chandra');
    await core.revokeDevice('m-ben', 'dev-ben-laptop');
    await core.switchPersona('m-ben');
    await core.setOnline(true);
    const q = core.getSnapshot().sync.quarantined;
    expect(q).toHaveLength(1);
    const kept = JSON.stringify(q[0]!.payload);
    expect(kept).toContain("Ben's own line.");
    const firstLine = page.body.split('\n').find((l) => l.trim().length > 20)!;
    expect(kept).not.toContain(firstLine.trim());
  });

  it('R1-01: an unresolved conflict does not keep the shared page after revocation', async () => {
    const core = new SimulatedCore();
    await core.setOnline(false);
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-admission')!;
    await editPage(core, 'wk-admission', `${page.body}\nAda's unsent line.`);
    await core.simulateRemoteEdit();
    await core.setOnline(true);
    expect(core.getSnapshot().sync.conflicts).toHaveLength(1);
    await core.switchPersona('m-chandra');
    await core.removeMember('m-ada');
    await core.switchPersona('m-ada');
    await core.syncNow();
    const s = core.getSnapshot();
    expect(s.sync.conflicts).toHaveLength(0);
    const kept = s.sync.quarantined.map((q) => JSON.stringify(q.payload)).join('\n');
    expect(kept).toContain("Ada's unsent line.");
    // No line of the shared page or of the other member's edit is left on the device.
    const shared = page.body.split('\n').find((l) => l.trim().length > 20)!.trim();
    const persisted = JSON.stringify((core as unknown as { s: { devices: Record<string, unknown> } }).s.devices['m-ada']);
    expect(persisted).not.toContain(shared);
    expect(persisted).not.toContain('added on another device');
  });

  it('R1-01: a conflict cannot be resolved on a locked device', async () => {
    const core = new SimulatedCore();
    const dev = (core as unknown as { s: { devices: Record<string, { sync: { conflicts: unknown[]; locked: { workspaceIds: string[] } } }> } }).s.devices['m-ada']!;
    dev.sync.locked.workspaceIds = ['ws-lab'];
    dev.sync.conflicts.push({ id: 'cf-x', recordKind: 'wiki', recordId: 'wk-admission', title: 'T', mine: 'm', theirs: 't', theirAuthorId: 'm-chandra', base: '', detectedAt: '', kind: 'concurrent-edit' });
    await core.resolveConflict('cf-x', 'theirs');
    expect(core.getSnapshot().wikiPages.some((p) => p.title.startsWith('Conflict copy:'))).toBe(false);
    expect(dev.sync.conflicts).toHaveLength(1);
  });

  it('C2-01: a conflict whose base is unknown keeps nothing of the shared page at lock', async () => {
    const core = new SimulatedCore();
    await core.syncNow();
    const page = core.getSnapshot().wikiPages.find((p) => p.id === 'wk-admission')!;
    // The reviewer's chain (offline delete then restore) yields a conflict whose base is found;
    // an unknown base is injected directly to exercise the fail-closed rule.
    await core.setOnline(false);
    await core.deleteWikiPage('wk-admission');
    await core.restoreDeleted('wk-admission');
    await core.setOnline(true);
    const dev = (core as unknown as { s: { devices: Record<string, { sync: { conflicts: unknown[] } }> } }).s.devices['m-ada']!;
    dev.sync.conflicts.push({ id: 'cf-u', recordKind: 'wiki', recordId: 'wk-admission', title: 'T', mine: page.body, theirs: '', theirAuthorId: 'm-chandra', base: '', baseUnknown: true, detectedAt: '', kind: 'edit-after-delete' });
    await core.switchPersona('m-chandra');
    await core.removeMember('m-ada');
    await core.switchPersona('m-ada');
    await core.syncNow();
    const shared = page.body.split('\n').find((l) => l.trim().length > 20)!.trim();
    const persisted = JSON.stringify((core as unknown as { s: { devices: Record<string, unknown> } }).s.devices['m-ada']);
    expect(persisted).not.toContain(shared);
  });

  it('C2-02: no "changes were sent" message when reconnecting ends in a lock', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    await core.setOnline(false);
    await core.saveIdea({ title: 'Ben offline idea 2', projectId: 'p-cache' });
    await core.switchPersona('m-chandra');
    await core.revokeDevice('m-ben', 'dev-ben-laptop');
    await core.switchPersona('m-ben');
    await core.setOnline(true);
    expect(core.getSnapshot().notices.some((n) => /queued change.* sent/.test(n.text))).toBe(false);
  });

  it('R2-01: a share the server refuses at push becomes a private note again', async () => {
    const core = new SimulatedCore();
    const anchor = { versionId: 'v-lattice-2', pieceId: 'lat-s1', quote: 'x', prefix: '', suffix: '', start: 0, end: 1, page: 1 };
    await core.setOnline(false);
    const id = await core.addAnnotation({ workId: 'w-lattice', anchor, category: 'claim', body: 'my offline shared note', audience: { kind: 'project', projectId: 'p-grant' } });
    // Chandra makes Ada a viewer of the proposal before Ada reconnects, so the server refuses the share.
    await core.switchPersona('m-chandra');
    await core.setProjectOverride('p-grant', 'm-ada', 'viewer');
    await core.switchPersona('m-ada');
    await core.setOnline(true);
    const note = core.getSnapshot().annotations.find((a) => a.id === id);
    expect(JSON.stringify([note?.audience, core.getSnapshot().sync.outbox.length])).toBe(JSON.stringify([{ kind: 'private' }, 0]));
    expect(note).toMatchObject({ body: 'my offline shared note', audience: { kind: 'private' } });
  });

  it('R2-06: at lock every queued group change is held back, and an idea keeps only the member\'s own text', async () => {
    const core = new SimulatedCore();
    await core.switchPersona('m-ben');
    await core.setOnline(false);
    const ideaId = await core.saveIdea({ title: 'Ben offline idea', projectId: 'p-cache' });
    await core.switchPersona('m-chandra');
    await core.revokeDevice('m-ben', 'dev-ben-laptop');
    await core.switchPersona('m-ben');
    await core.setOnline(true);
    const s = core.getSnapshot();
    expect(s.sync.outbox).toHaveLength(0);
    const q = s.sync.quarantined.find((x) => x.recordId === ideaId);
    expect(JSON.stringify(q?.payload)).toContain('Ben offline idea');
  });

  it('P1-04: a refused share keeps the private note', async () => {
    const core = new SimulatedCore();
    const anchor = { versionId: 'vp-lattice-1', pieceId: 'lat-s1', quote: 'x', prefix: '', suffix: '', start: 0, end: 1, page: 1 };
    // A personal paper cannot be annotated into a group project.
    const id = await core.addAnnotation({ workId: 'wp-lattice', anchor, category: 'claim', body: 'keep me', audience: { kind: 'private' } });
    await core.updateAnnotation(id, { audience: { kind: 'project', projectId: 'p-cache' } });
    expect(core.getSnapshot().annotations.find((a) => a.id === id)?.body).toBe('keep me');
    const id2 = await core.addAnnotation({ workId: 'wp-lattice', anchor, category: 'claim', body: 'new shared attempt', audience: { kind: 'project', projectId: 'p-cache' } });
    expect(core.getSnapshot().annotations.find((a) => a.id === id2)).toMatchObject({ body: 'new shared attempt', audience: { kind: 'private' } });
  });

  it('P1-06: AI-suggested edges disappear when AI is off', async () => {
    const core = new SimulatedCore();
    expect((await core.paperLinks(core.getSnapshot().works.map((w) => w.work.id), 'no')).edges.some((e) => e.kind === 'ai-suggested')).toBe(true);
    await core.updateSettings({ aiEnabled: false });
    expect((await core.paperLinks(core.getSnapshot().works.map((w) => w.work.id), 'no')).edges.some((e) => e.kind === 'ai-suggested')).toBe(false);
  });
});
