import type { UpdateView } from '@researchbase/domain/update/view';
import type { MarkPatch, NewMark, DiscoveryBudget, ServedView, ServingState, AiGrantView, ShareWithAi, ShareResult, ReadableView, ServingTest } from '@researchbase/domain/client';
import type { WhyServed } from '@researchbase/domain/ai/grants';
import type { AiClientSetup } from '@researchbase/domain/ai/clients';
import type { PreparedServer, ServerKind } from '@researchbase/domain/serverPrep';
import type { NetworkLogLine } from '@researchbase/domain/netLog';
import type { AiPrivacyMode } from '@researchbase/domain/types';
import type { WebStep } from '@researchbase/domain/discovery/web';
import type { CloudCopy, DiscoveryAsk, DiscoveryPreview, DiscoveryView, SurveyView, TriageView, WebSearchSettings } from '@researchbase/domain/client';
import type { AiCheck, AiPlaceView, LocalModelServer, AiMethodState, AiPreview, AiProviderSettings, AiResult, NewComparison, NewLink, NewNugget, Pass1Patch, TableInput, WikiPageChange, WikiPageInput } from '@researchbase/domain/client';
import type { IdeaLinks } from '@researchbase/domain/ideas/idea';
import type { CellChange, TableChange } from '@researchbase/domain/ideas/table';
import type { ScopeId } from '@researchbase/domain/ai/request';
import type { ReaderContext } from '@researchbase/domain/library/related';
import type { Action, Target } from '@researchbase/domain/policy/access';
import type { DetectedMetadata } from '@researchbase/domain/pdfmeta';
import type { AiRequest, AppSettings, BackupListing, CoreClient, CoreSnapshot, DetailsReadAgain, ErasurePreview, IdentifierLookupView, ImportPreviewItem, ReferenceDecision, ReferencePlanView, ShareFileRequest, ZoteroLibraryNode, WorkPatch } from '@researchbase/domain/client';
import type { ZoteroAllowed, ZoteroProgress, ZoteroCheckView, ZoteroReadProgressView, ZoteroMeasureView, PaperNote, PaperSource, ZoteroApplyOptions, ZoteroApplyResult, ZoteroDecision, ZoteroLibraryView, ZoteroPlanView } from '@researchbase/domain/biblio/zoteroView';
import type { CompletionPreview, CompletionView } from '@researchbase/domain/library/complete';
import type { ZoteroReport, ZoteroReportHead } from '@researchbase/domain/biblio/zoteroReport';
import type { WrittenRecords } from '@researchbase/domain/biblio/written';
import type { FolderCutPlan, FolderPerson, FolderRequest, FolderRestricted } from '@researchbase/domain/groups';
import type { PaperDocument } from '@researchbase/domain/document';
import type { GroupLinks, PaperLinks, Similar } from '@researchbase/domain/graph/links';
import type { PageTextMap } from '@researchbase/domain/pdftext';
import type { PaperFilter } from '@researchbase/domain/library/savedSearch';
import type { MergeChoices } from '@researchbase/domain/library/mergeWorks';
import { applyDelta, StaleDeltaError, type ProjectionDelta } from '@researchbase/domain/projection';
import type { Annotation, ContentClass, ExternalWork, Id, Idea, IdeaField, IdeaStatus, Nugget, NuggetLink, OpenProblem, PieceState, Project, PublicationStatus, ReaderState, ReadingMode, ReadingSession, Role, SyncRule, SyncSettings, Visibility, Work, AiFragment } from '@researchbase/domain/types';
import type { GroupAdminChange, GroupAdminView } from '@researchbase/domain/groupAdmin';
import type { GroupFilesView, GroupShareResult, ShareFileInput } from '@researchbase/domain/groupFiles';
import type { GroupLibraryChange, GroupLibraryView } from '@researchbase/domain/groupLibrary';
import type { GroupAuditView } from '@researchbase/domain/groupAudit';
import type { KeepDefaults, KeepScope, KeepSetting } from '@researchbase/domain/groupKeeping';
import type { SharedChange, SharedItem, SharedOverview, SharedScope } from '@researchbase/domain/groupShared';
import type { GroupComputers, GroupDecision, GroupIssues, GroupSchedule, GroupView } from '@researchbase/domain/groups';
import type { RbBridge } from './bridge';
import { saveEnded } from './savedFiles';
import type { GeneratedPage, PageOf } from '@researchbase/domain/wiki/generated';

/** A refusal or unavailable feature reported by the core; already shown to the user as a notice. */
export class CoreError extends Error {
  /** `reason`: a refusal's short code the screen may act on (R6-3b-15), never shown. */
  constructor(readonly code: string, message: string, readonly reason?: string) { super(message); }
}

/** `key`: the server takes this computer's own key, and this computer can keep one (ADR 0052). */
export interface GroupSignInOptions {
  origin: string;
  providers: { issuer: string; clientId: string }[];
  key?: boolean;
  /** Why this computer's key is not offered at a server that takes it (ADR 0052 §1, review R4-W5S2-05). */
  keyProblem?: string;
}

export interface SearchHit { workId: Id; title: string; snippet: string }

const NOT_YET = 'This needs a feature that is not in this version of ResearchBase yet.';

/**
 * The interface's client of the real core (D-51). It holds the authorized metadata projection, applies the core's
 * entity-level deltas, and sends every command over the brokered port. Nothing here is simulated: a feature the
 * core does not provide is refused, and the refusal is shown as a notice.
 */
/** The core's limit for one PDF (rpc.ts); larger files are refused before they are read. */
const MAX_IMPORT_BYTES = 512 * 2 ** 20;
const IMPORT_PART_BYTES = 8 * 1024 * 1024;

/** Calls whose dialogs show a refusal in place (Zotero import, identifier lookup, first start): no notice repeats it. */
const SHOWN_IN_DIALOG: ReadonlySet<string> = new Set(['zoteroLibraries', 'planZotero', 'compareZotero', 'applyZotero', 'zoteroProgress', 'stopZotero', 'zoteroCheck', 'networkLog', 'zoteroReadProgress', 'stopZoteroRead', 'zoteroMeasure', 'zoteroReports', 'zoteroReport', 'lookupIdentifier', 'previewCompletion', 'startCompletion', 'completion', 'stopCompletion', 'forgetCompletion', 'completeOnboarding',
  'updateCheck', 'updateDownload', 'updateInstall',
  'groupLook', 'groupProviders', 'groupCheckServer', 'groupJoin', 'groupJoinWithKey', 'groupCheckCode', 'groupWays', 'groupRecover', 'serverPrepared', 'serverPrepare', 'serverUpgrade', 'serverFinish', 'serverForget', 'groupCreate', 'folderGroupCreate', 'folderGroupJoin', 'folderGroupRecover', 'folderGroupCutLost', 'folderGroupLostComputers', 'folderGroupInvite', 'folderGroupInviteDevice', 'folderGroupRequests', 'folderGroupApprove', 'folderGroupPeople', 'folderGroupRemovePerson', 'folderGroupRemoveComputer', 'folderGroupSetRole', 'folderGroupSetAdmin', 'folderGroupCreateProject', 'folderGroupSetInternalReading', 'folderGroupRestrictProject', 'folderGroupRestricted', 'folderGroupProjectMember', 'groupSignInAgain', 'groupAttach', 'groupSignOut', 'groupComputers', 'groupRemoveComputer', 'groupRemove', 'groupKeysUnreadable', 'groupStartKeysAgain', 'groupAdmin', 'groupAdminChange', 'groupInvite', 'groupVersions', 'groupShareVersion', 'groupOpenVersion', 'groupSaveVersion', 'groupRead', 'groupLetPaperGo', 'groupText', 'groupWithdrawGrant', 'groupCancelTransfer', 'groupIssues', 'groupDecide', 'groupLibrary', 'groupLinks', 'groupAddPapers', 'groupCopyToLibrary', 'groupChange', 'groupShared', 'groupOverview', 'groupSharedChange', 'groupKeep', 'groupKeepDefaults', 'groupDropCopies', 'groupBorrow', 'groupGiveBack', 'groupAudit', 'ownAnnotations', 'writtenRecords', 'prepareAi', 'sendAi', 'setAiProvider', 'setAiKey', 'checkAi', 'aiMethod', 'aiMethodCopy',
  'previewDiscovery', 'startDiscovery', 'moreDiscovery', 'expandDiscovery', 'recentDiscovery', 'confirmNamed', 'seeDiscovery', 'planDiscovered', 'getCopy', 'searchWeb', 'setWebSearch', 'setWebSearchKey', 'setDiscoveryKey', 'setCrossrefMailto', 'prepareLookupAi', 'planReferences', 'generatedPage',
  'setOneDrive', 'connectOneDrive', 'disconnectOneDrive', 'backupKey', 'backupKeyKept', 'useBackupKey', 'chooseBackupFolder', 'forgetBackupFolder', 'setBackupFolder', 'copyToBackupFolder', 'backupFolderCopies', 'fetchFromBackupFolder', 'removeFromBackupFolder', 'copyToOneDrive', 'oneDriveCopies', 'fetchFromOneDrive', 'removeFromOneDrive']);

export class RemoteCore implements CoreClient {
  private snap: CoreSnapshot | null = null;
  private localNotices: CoreSnapshot['notices'] = [];
  private view: CoreSnapshot | null = null;
  private readonly listeners = new Set<() => void>();
  private trashed: Work[] = [];
  private fatal: string | null = null;
  private seq = 0;

  private constructor(private readonly rb: RbBridge) {}

  /** Connects and resolves with the client once the core sent its first projection, or rejects with its fatal error. */
  static connect(rb: RbBridge): Promise<RemoteCore> {
    const client = new RemoteCore(rb);
    return new Promise((resolve, reject) => {
      rb.onEvent((e) => {
        const ev = e as { t: string; snapshot?: CoreSnapshot; delta?: ProjectionDelta; message?: string };
        if (ev.t === 'ready' && ev.snapshot) {
          const first = client.snap === null;
          client.snap = ev.snapshot;
          client.changed();
          void client.refreshTrash();
          if (first) resolve(client);
        } else if (ev.t === 'delta' && ev.delta) {
          client.onDelta(ev.delta);
        } else if (ev.t === 'download') {
          const d = ev as unknown as { name: string; state: string; url: string };
          saveEnded(d.url, d.state === 'completed');
          if (d.state === 'completed') client.notice('success', `Saved ${d.name}.`);
          else if (d.state === 'cancelled') client.notice('info', `${d.name} was not saved.`);
          else client.notice('error', `Saving ${d.name} failed.`);
        } else if (ev.t === 'fatal') {
          client.fatal = String(ev.message ?? 'The core stopped.');
          if (!client.snap) reject(new Error(client.fatal));
          else client.notice('error', client.fatal);
        }
      });
    });
  }

  get fatalError(): string | null { return this.fatal; }

  private onDelta(d: ProjectionDelta): void {
    if (!this.snap) return;
    try {
      // The Trash list is not part of the projection (review M1-12). It changes when papers leave the projection or
      // come back into it, not when a paper is edited, so only those deltas refresh it.
      const w = d.collections.works;
      const known = w ? new Set(this.snap.works.map((x) => x.work.id)) : null;
      const trashMayChange = !!w && (w.remove.length > 0 || w.upsert.some((x) => !known!.has(x.work.id)));
      this.snap = applyDelta(this.snap, d);
      this.changed();
      if (trashMayChange) void this.refreshTrash();
    } catch (e) {
      if (!(e instanceof StaleDeltaError)) throw e;
      void this.call<CoreSnapshot>('getSnapshot', []).then((s) => { this.snap = s; this.changed(); });
    }
  }

  private changed(): void {
    this.view = null;
    for (const l of this.listeners) l();
  }

  private notice(kind: CoreSnapshot['notices'][number]['kind'], text: string): void {
    this.localNotices = [...this.localNotices.slice(-4), { id: `local-${++this.seq}`, kind, text }];
    this.changed();
  }

  private async call<T>(method: string, args: unknown[]): Promise<T> {
    const r = await this.rb.call(method, args);
    if (r.ok) return r.value as T;
    const err = new CoreError(r.error?.code ?? 'internal', r.error?.message ?? 'The operation failed.', r.error?.reason);
    // A dialog that shows its own refusal in place gets no notice repeating it (review M10-10).
    if (!SHOWN_IN_DIALOG.has(method)) this.notice(err.code === 'unavailable' ? 'info' : 'error', err.message);
    throw err;
  }

  private unavailable(what = NOT_YET): Promise<never> {
    this.notice('info', what);
    return Promise.reject(new CoreError('unavailable', what));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): CoreSnapshot {
    if (!this.snap) throw new Error('RemoteCore used before the core was ready');
    // A new object after every change, also when only state outside the projection changed (the Trash list): screens
    // re-render on a new snapshot, and one kept the same object showed a restored paper in Trash (review M1-12).
    if (!this.view) this.view = { ...this.snap, notices: this.localNotices.length ? [...this.snap.notices, ...this.localNotices] : this.snap.notices };
    return this.view;
  }

  // --------------------------------------------------------------- not in this version
  readTextMap(versionId: Id): Promise<PageTextMap | null> { return this.call('readTextMap', [versionId]); }
  focusWorks(workIds: Id[]): void { this.call('focusWorks', [workIds]).catch(() => {}); }
  /** The papers a full-text search finds, best first; snippets are asked for the rows shown (review M3-02). */
  searchText(query: string, limit = 200): Promise<Id[]> { return this.call('searchIds', [query, limit]); }
  searchSnippets(query: string, workIds: readonly Id[]): Promise<{ workId: Id; snippet: string }[]> { return this.call('searchSnippets', [query, workIds.slice(0, 60)]); }
  openDocument(): { doc: PaperDocument; versionId: Id } | { error: string } {
    // The application's reader opens PDFs itself (usePdfPaper); this is the demonstration's authored documents.
    return { error: 'This paper is opened from its PDF in the reader.' };
  }
  switchPersona(): Promise<void> { return this.unavailable('There is one identity on this computer.'); }
  setOnline(): Promise<void> { return this.unavailable('Online state follows your network connection.'); }
  resetDemo(): Promise<void> { return this.unavailable('Not available in the application.'); }
  zoteroTree(): { libraries: ZoteroLibraryNode[] } { return { libraries: [] }; }
  previewImport(): ImportPreviewItem[] { return []; }
  commitImport(): Promise<Id[]> { return this.unavailable('Use Import PDFs to add files from this computer.'); }
  setOneDrive(p: Partial<Pick<AppSettings['microsoft'], 'clientId' | 'tenant' | 'onedriveBackup' | 'keep'>>): Promise<void> { return this.call('setOneDrive', [p]); }
  connectOneDrive(): Promise<void> { return this.call('connectOneDrive', []); }
  disconnectOneDrive(): Promise<void> { return this.call('disconnectOneDrive', []); }
  stopOneDrive(): void { this.call('stopOneDrive', []).catch(() => {}); }
  backupKey(): Promise<string> { return this.call('backupKey', []); }
  backupKeyKept(): Promise<void> { return this.call('backupKeyKept', []); }
  useBackupKey(text: string): Promise<void> { return this.call('useBackupKey', [text]); }
  chooseBackupFolder(): Promise<boolean> { return this.call('chooseBackupFolder', []); }
  forgetBackupFolder(): Promise<void> { return this.call('forgetBackupFolder', []); }
  setBackupFolder(p: { auto?: boolean; keep?: number }): Promise<void> { return this.call('setBackupFolder', [p]); }
  stopBackupFolder(): void { this.call('stopBackupFolder', []).catch(() => {}); }
  copyToBackupFolder(): Promise<void> { return this.call('copyToBackupFolder', []); }
  backupFolderCopies(): Promise<CloudCopy[]> { return this.call('backupFolderCopies', []); }
  fetchFromBackupFolder(id: string): Promise<string> { return this.call('fetchFromBackupFolder', [id]); }
  removeFromBackupFolder(id: string): Promise<void> { return this.call('removeFromBackupFolder', [id]); }
  copyToOneDrive(): Promise<void> { return this.call('copyToOneDrive', []); }
  oneDriveCopies(): Promise<CloudCopy[]> { return this.call('oneDriveCopies', []); }
  fetchFromOneDrive(id: string): Promise<string> { return this.call('fetchFromOneDrive', [id]); }
  removeFromOneDrive(id: string): Promise<void> { return this.call('removeFromOneDrive', [id]); }
  async listBackups(): Promise<BackupListing[]> { return (await this.call('listBackups', [])) as BackupListing[]; }
  async restoreBackup(name: string): Promise<void> { await this.call('restoreBackup', [name]); }
  /** The interface's preferences kept by the core on this device (uiPrefs.ts); not part of CoreClient. */
  getUiPrefs(): Promise<Record<string, string>> { return this.call('getUiPrefs', []); }
  async setUiPrefs(patch: Record<string, string | null>): Promise<void> { await this.call('setUiPrefs', [patch]); }
  /** The demonstration's one step. Here a request is prepared, shown and sent (`prepareAi`, `sendAi`). */
  generateAi(_w: Id, _r: AiRequest): Promise<{ ok: true; fragmentIds: Id[] } | { ok: false; reason: string }> { return Promise.resolve({ ok: false, reason: 'This is asked from the reader.' }); }
  prepareAi(workId: Id, versionId: Id, request: AiRequest, scope?: ScopeId, notes?: boolean): Promise<AiPreview> { return this.call('prepareAi', [workId, versionId, request, scope, notes]); }
  readerContext(workId: Id, versionId: Id | null): Promise<ReaderContext> { return this.call('readerContext', [workId, versionId]); }
  deleteIdea(id: Id): Promise<void> { return this.call('deleteIdea', [id]); }
  saveTable(table: TableInput): Promise<Id> { return this.call('saveTable', [table]); }
  changeTable(id: Id, change: TableChange): Promise<void> { return this.call('changeTable', [id, change]); }
  saveTableCell(tableId: Id, workId: Id, columnId: Id, change: CellChange): Promise<void> { return this.call('saveTableCell', [tableId, workId, columnId, change]); }
  remarks(workIds: readonly Id[]): Promise<Annotation[]> { return this.call('remarks', [[...workIds]]); }
  generatedPage(of: PageOf): Promise<GeneratedPage | null> { return this.call('generatedPage', [{ kind: of.kind, id: of.id }]); }
  deleteTable(id: Id): Promise<void> { return this.call('deleteTable', [id]); }
  prepareIdeaAi(ideaId: Id): Promise<AiPreview> { return this.call('prepareIdeaAi', [ideaId]); }
  takeIdeaPoint(ideaId: Id, text: string): Promise<void> { return this.call('takeIdeaPoint', [ideaId, text]); }
  removeIdeaComparison(ideaId: Id): Promise<void> { return this.call('removeIdeaComparison', [ideaId]); }
  sendAi(id: Id, confirmed: boolean): Promise<AiResult> { return this.call('sendAi', [id, confirmed]); }
  cancelAi(id: Id): void { this.call('cancelAi', [id]).catch(() => {}); }
  decideFragment(id: Id, decision: AiFragment['decision'], editedText?: string): Promise<void> { return this.call('decideFragment', [id, decision, editedText]); }
  setFragmentChecked(id: Id, checked: boolean): Promise<void> { return this.call('setFragmentChecked', [id, checked]); }
  removeFragments(ids: Id[]): Promise<void> { return this.call('removeFragments', [ids]); }
  setAiProvider(p: { kind: AiProviderSettings['kind']; endpoint: string; model: string; room: number }, use?: 'lookup'): Promise<void> { return this.call('setAiProvider', [p, use]); }
  setAiKey(key: string | null, use?: 'lookup'): Promise<void> { return this.call('setAiKey', [key, use]); }
  checkAi(use?: 'lookup'): Promise<AiCheck> { return this.call('checkAi', [use]); }
  prepareAiQuestion(question: string): Promise<AiPreview> { return this.call('prepareAiQuestion', [question]); }
  aiPlace(): Promise<AiPlaceView | null> { return this.call('aiPlace', []); }
  servingState(): Promise<ServingState> { return this.call('servingState', []); }
  setServing(on: boolean): Promise<ServingState> { return this.call('setServing', [on]); }
  serveAgain(): Promise<ServingState> { return this.call('serveAgain', []); }
  servedLog(): Promise<ServedView[]> { return this.call('servedLog', []); }
  aiGrants(): Promise<AiGrantView[]> { return this.call('aiGrants', []); }
  shareWithAi(input: ShareWithAi): Promise<ShareResult> { return this.call('shareWithAi', [input]); }
  revokeAiGrant(id: Id | null): Promise<void> { return this.call('revokeAiGrant', [id]); }
  whyServedFor(id: Id): Promise<WhyServed> { return this.call('whyServedFor', [id]); }
  readableByAi(): Promise<ReadableView[]> { return this.call('readableByAi', []); }
  testServingNow(query: string | null = null): Promise<ServingTest> { return this.call('testServingNow', [query]); }
  aiClientSetup(): Promise<AiClientSetup> { return this.call('aiClientSetup', []); }
  extensionBytes(): Promise<Uint8Array> { return this.call('extensionBytes', []); }
  findLocalModels(): Promise<LocalModelServer[]> { return this.call('findLocalModels', []); }
  aiMethod(): Promise<AiMethodState> { return this.call('aiMethod', []); }
  aiMethodCopy(): Promise<AiMethodState> { return this.call('aiMethodCopy', []); }
  setPaperAiRule(workId: Id, rule: AiPrivacyMode | null): Promise<void> { return this.call('setPaperAiRule', [workId, rule]); }
  replyAnnotation(): Promise<void> { return this.unavailable('Replies belong to shared annotations, which need a group workspace.'); }
  postDiscussion(_i: { projectId: Id; workId: Id | null; title: string; body: string }): Promise<Id> { return this.unavailable('Discussions need a group workspace.'); }
  replyDiscussion(): Promise<void> { return this.unavailable('Discussions need a group workspace.'); }
  scheduleSession(_i: Omit<ReadingSession, 'id' | 'state'>): Promise<Id> { return this.unavailable('Reading sessions need a group workspace.'); }
  publishHandout(): Promise<Id> { return this.unavailable('Handouts need a group workspace.'); }
  shareFile(_r: ShareFileRequest): Promise<{ outcome: 'file' | 'link-only' | 'blocked'; explanation: string }> { return this.unavailable('Sharing files needs a group workspace.'); }
  withdrawGrant(): Promise<void> { return this.unavailable('Sharing files needs a group workspace.'); }
  inviteMember(_i: { email: string; role: Role; projectIds: Id[] }): Promise<Id> { return this.unavailable('Members belong to group workspaces.'); }
  revokeInvitation(): Promise<void> { return this.unavailable('Members belong to group workspaces.'); }
  setMemberRole(): Promise<void> { return this.unavailable('Members belong to group workspaces.'); }
  removeMember(): Promise<void> { return this.unavailable('Members belong to group workspaces.'); }
  revokeDevice(): Promise<void> { return this.unavailable('Devices are managed in group workspaces.'); }
  setProjectOverride(): Promise<void> { return this.unavailable('Roles belong to group workspaces.'); }
  addSyncRule(_r: Omit<SyncRule, 'id'>): Promise<void> { return this.unavailable('Synchronization needs a group workspace.'); }
  removeSyncRule(): Promise<void> { return this.unavailable('Synchronization needs a group workspace.'); }
  setContentClass(_c: ContentClass, _on: boolean): Promise<void> { return this.unavailable('Synchronization needs a group workspace.'); }
  setSyncFrequency(_f: SyncSettings['frequency']): Promise<void> { return this.unavailable('Synchronization needs a group workspace.'); }
  syncNow(): Promise<void> { return this.unavailable('Synchronization needs a group workspace.'); }
  resolveConflict(): Promise<void> { return this.unavailable('Synchronization needs a group workspace.'); }
  restoreDeleted(): Promise<void> { return this.unavailable('Synchronization needs a group workspace.'); }
  retryTransfer(): Promise<void> { return this.unavailable('Synchronization needs a group workspace.'); }
  downloadVersion(): Promise<void> { return this.unavailable('Every file of your personal library is already on this computer.'); }
  evictVersion(): Promise<void> { return this.unavailable('Files of your personal library stay on this computer.'); }
  simulateRemoteEdit(): Promise<void> { return this.unavailable('Simulations exist only in the demonstration.'); }
  simulateTransferInterruption(): Promise<void> { return this.unavailable('Simulations exist only in the demonstration.'); }
  simulateLostAck(): Promise<string> { return this.unavailable('Simulations exist only in the demonstration.'); }
  /** The demonstration's one step. Here a search is prepared, shown, started and continued page by page. */
  discover(_s: Id[], _r: ExternalWork['relation'][]): Promise<{ results: ExternalWork[]; page: number; pages: number; provider: string }> { return this.unavailable('A search is started in Discover.'); }
  importDiscovered(): Promise<Id[]> { return this.unavailable('A search is started in Discover.'); }
  previewDiscovery(ask: DiscoveryAsk): Promise<DiscoveryPreview> { return this.call('previewDiscovery', [ask]); }
  startDiscovery(previewId: Id): Promise<DiscoveryView> { return this.call('startDiscovery', [previewId]); }
  moreDiscovery(searchId: Id, key: string): Promise<DiscoveryView> { return this.call('moreDiscovery', [searchId, key]); }
  expandDiscovery(searchId: Id, foundId: Id, how: 'reference' | 'citing'): Promise<DiscoveryView> { return this.call('expandDiscovery', [searchId, foundId, how]); }
  confirmNamed(searchId: Id): Promise<DiscoveryView> { return this.call('confirmNamed', [searchId]); }
  recentDiscovery(searchId: Id, what: 'author' | 'venue', of: string): Promise<DiscoveryView> { return this.call('recentDiscovery', [searchId, what, of]); }
  seeDiscovery(searchId: Id): Promise<DiscoveryView> { return this.call('seeDiscovery', [searchId]); }
  stopDiscovery(searchId: Id): void { this.call('stopDiscovery', [searchId]).catch(() => {}); }
  closeDiscovery(searchId: Id): void { this.call('closeDiscovery', [searchId]).catch(() => {}); }
  /** Fetches the PDF a service named, from the address the reader saw (REQ-LIB-07). */
  getCopy(searchId: Id, foundId: Id, workId: Id, url: string): Promise<{ workId: Id; duplicate: boolean }> { return this.call('getCopy', [searchId, foundId, workId, url]); }
  stopCopy(): void { this.call('stopCopy', []).catch(() => {}); }
  planDiscovered(searchId: Id, foundIds: Id[]): Promise<ReferencePlanView> { return this.call('planDiscovered', [searchId, foundIds]); }
  searchWeb(words: string, page: number): Promise<WebStep & { service: string }> { return this.call('searchWeb', [words, page]); }
  stopWebSearch(): void { this.call('stopWebSearch', []).catch(() => {}); }
  setWebSearch(kind: WebSearchSettings['kind'], address: string): Promise<void> { return this.call('setWebSearch', [kind, address]); }
  setWebSearchKey(key: string | null): Promise<void> { return this.call('setWebSearchKey', [key]); }
  setDiscoveryKey(service: 'openalex' | 'semanticscholar', key: string | null): Promise<void> { return this.call('setDiscoveryKey', [service, key]); }
  setCrossrefMailto(address: string): Promise<void> { return this.call('setCrossrefMailto', [address]); }
  discoveryBudget(): Promise<DiscoveryBudget | null> { return this.call('discoveryBudget', []); }
  prepareLookupAi(question: string, workIds: Id[]): Promise<AiPreview> { return this.call('prepareLookupAi', [question, workIds]); }

  /** Personal workspace: the owner may do everything the core accepts; the core re-checks every command. */
  can(_action: Action, target: Target): boolean {
    const s = this.getSnapshot();
    if (target.kind === 'project') return s.projects.some((p) => p.id === target.id);
    return true;
  }

  // --------------------------------------------------------------- real commands
  completeOnboarding(choice: 'local' | 'join' | 'create' | 'zotero' | 'microsoft' | 'server'): Promise<void> { return this.call('completeOnboarding', [choice]); }
  updateSettings(patch: Partial<AppSettings>): Promise<void> { return this.call('updateSettings', [patch]); }
  setDisplayName(name: string): Promise<void> { return this.call('setDisplayName', [name]); }
  dismissNotice(id: Id): void {
    if (id.startsWith('local-')) { this.localNotices = this.localNotices.filter((n) => n.id !== id); this.changed(); return; }
    void this.call('dismissNotice', [id]).catch(() => {});
  }
  createProject(input: { workspaceId: Id; name: string; description: string; visibility: Visibility; parentProjectId?: Id | null }): Promise<Id> { return this.call('createProject', [input]); }
  updateProject(projectId: Id, patch: Partial<Pick<Project, 'name' | 'description' | 'goal' | 'visibility' | 'selectedMemberIds' | 'aiPolicy' | 'onlineOnly' | 'searches'>>): Promise<void> { return this.call('updateProject', [projectId, patch]); }
  createCollection(projectId: Id, parentId: Id | null, name: string): Promise<Id> { return this.call('createCollection', [projectId, parentId, name]); }
  renameCollection(collectionId: Id, name: string): Promise<void> { return this.call('renameCollection', [collectionId, name]); }
  moveCollection(collectionId: Id, parentId: Id | null): Promise<void> { return this.call('moveCollection', [collectionId, parentId]); }
  deleteCollection(collectionId: Id): Promise<void> { return this.call('deleteCollection', [collectionId]); }
  deleteProject(projectId: Id): Promise<void> { return this.call('deleteProject', [projectId]); }
  saveSearch(input: { name: string; filter: PaperFilter }): Promise<Id> { return this.call('saveSearch', [input]); }
  deleteSavedSearch(id: Id): Promise<void> { return this.call('deleteSavedSearch', [id]); }
  addToProject(workIds: Id[], projectId: Id, collectionId: Id | null): Promise<void> { return this.call('addToProject', [workIds, projectId, collectionId]); }
  removeFromCollection(workIds: Id[], projectId: Id, collectionId: Id | null = null): Promise<void> { return this.call('removeFromCollection', [workIds, projectId, collectionId]); }
  setTags(workIds: Id[], tagNames: string[]): Promise<void> { return this.call('setTags', [workIds, tagNames]); }
  removeTag(workIds: Id[], tagId: Id): Promise<void> { return this.call('removeTag', [workIds, tagId]); }
  renameTag(tagId: Id, name: string): Promise<void> { return this.call('renameTag', [tagId, name]); }
  deleteTag(tagId: Id): Promise<void> { return this.call('deleteTag', [tagId]); }
  saveDetails(changes: { workId: Id; patch: WorkPatch }[]): Promise<void> { return this.call('saveDetails', [changes]); }
  readDetails(workId: Id): Promise<DetectedMetadata | null> { return this.call('readDetails', [workId]); }
  readDetailsAgain(workIds: Id[]): Promise<DetailsReadAgain> { return this.call('readDetailsAgain', [workIds]); }
  takeOffPdf(versionId: Id): Promise<Id> { return this.call('takeOffPdf', [versionId]); }
  setPublicationStatus(workIds: Id[], status: PublicationStatus | null): Promise<void> { return this.call('setPublicationStatus', [workIds, status]); }
  setReadingStatus(workIds: Id[], status: ReaderState['status']): Promise<void> { return this.call('setReadingStatus', [workIds, status]); }
  updateWork(workId: Id, patch: WorkPatch): Promise<void> { return this.call('updateWork', [workId, patch]); }
  persistProposedKeys(keys: Record<Id, string>): Promise<void> { return this.call('persistProposedKeys', [keys]); }
  settleSharedKey(key: string, workId: Id | null): Promise<void> { return this.call('settleSharedKey', [key, workId]); }
  mergeDuplicates(keepId: Id, mergeId: Id, choices?: MergeChoices): Promise<void> { return this.call('mergeDuplicates', choices ? [keepId, mergeId, choices] : [keepId, mergeId]); }
  async trashWorks(workIds: Id[]): Promise<void> { await this.call('trashWorks', [workIds]); await this.refreshTrash(); }
  trashedWorks(): Work[] { return this.trashed; }
  async retryExtraction(versionId: Id): Promise<void> { await this.call('retryExtraction', [versionId]); }
  async restoreFromTrash(workId: Id): Promise<void> { await this.call('restoreFromTrash', [workId]); await this.refreshTrash(); }
  async restoreWorks(workIds: Id[]): Promise<void> { await this.call('restoreWorks', [workIds]); await this.refreshTrash(); }
  previewErasure(workIds: Id[]): Promise<ErasurePreview> { return this.call('previewErasure', [workIds]); }
  previewTrashPeriod(days: number): Promise<{ papers: number; merged: number }> { return this.call('previewTrashPeriod', [days]); }
  async eraseWorks(workIds: Id[]): Promise<void> { await this.call('eraseWorks', [workIds]); await this.refreshTrash(); }
  private async refreshTrash(): Promise<void> {
    const next = await this.call<Work[]>('trashedWorks', []).catch(() => this.trashed);
    if (JSON.stringify(next.map((w) => w.id)) !== JSON.stringify(this.trashed.map((w) => w.id))) { this.trashed = next; this.changed(); }
  }
  async runBackup(): Promise<void> { await this.call('runBackup', []); }
  addExample(): Promise<void> { return this.call('addExample', []); }
  async removeExample(): Promise<void> { await this.call('removeExample', []); await this.refreshTrash(); }
  setMode(workId: Id, mode: ReadingMode): Promise<void> { return this.call('setMode', [workId, mode]); }
  setPieceState(workId: Id, pieceId: Id, state: PieceState): Promise<void> { return this.call('setPieceState', [workId, pieceId, state]); }
  setShowAiHighlights(workId: Id, show: boolean): Promise<void> { return this.call('setShowAiHighlights', [workId, show]); }
  updatePass1(workId: Id, patch: Pass1Patch): Promise<void> { return this.call('updatePass1', [workId, patch]); }
  updatePass3(workId: Id, patch: Partial<Omit<ReaderState['pass3'], 'hintsUsed'>>): Promise<void> { return this.call('updatePass3', [workId, patch]); }
  setLastPiece(workId: Id, pieceId: Id): void { void this.call('setLastPiece', [workId, pieceId]).catch(() => {}); }
  addAnnotation(input: NewMark): Promise<Id> { return this.call('addAnnotation', [input]); }
  restoreAnnotation(id: Id, expect?: string): Promise<void> { return this.call('restoreAnnotation', [id, expect]); }
  updateAnnotation(id: Id, patch: MarkPatch, expect?: string): Promise<void> { return this.call('updateAnnotation', [id, patch, expect]); }
  deleteAnnotation(id: Id, opts?: { expect?: string; takenBack?: boolean }): Promise<void> { return this.call('deleteAnnotation', [id, opts]); }
  deletedMarks(workId: Id): Promise<Annotation[]> { return this.call('deletedMarks', [workId]); }
  confirmAnnotationPlace(id: Id, place: { versionId: Id; page: number; start: number; end: number }): Promise<void> { return this.call('confirmAnnotationPlace', [id, place]); }
  withdrawAnnotationPlace(id: Id, versionId: Id): Promise<void> { return this.call('withdrawAnnotationPlace', [id, versionId]); }
  saveWikiPage(input: WikiPageInput): Promise<Id> { return this.call('saveWikiPage', [input]); }
  changeWikiPage(id: Id, change: WikiPageChange): Promise<void> { return this.call('changeWikiPage', [id, change]); }
  renameWikiPage(id: Id, title: string): Promise<void> { return this.call('renameWikiPage', [id, title]); }
  triage(workIds: readonly Id[]): Promise<TriageView> { return this.call('triage', [[...workIds]]); }
  surveyLibrary(workIds: readonly Id[]): Promise<SurveyView> { return this.call('surveyLibrary', [[...workIds]]); }
  paperLinks(workIds: readonly Id[], similar: Similar): Promise<PaperLinks> { return this.call('paperLinks', [[...workIds], similar]); }
  readWikiRevision(pageId: Id, index: number): Promise<string> { return this.call('readWikiRevision', [pageId, index]); }
  deleteWikiPage(id: Id): Promise<void> { return this.call('deleteWikiPage', [id]); }
  restoreWikiPage(id: Id): Promise<void> { return this.call('restoreWikiPage', [id]); }
  eraseWikiPage(id: Id): Promise<void> { return this.call('eraseWikiPage', [id]); }
  saveIdea(idea: Partial<Idea>): Promise<Id> { return this.call('saveIdea', [idea]); }
  linkIdea(id: Id, change: IdeaLinks): Promise<void> { return this.call('linkIdea', [id, change]); }
  setIdeaStatus(id: Id, status: IdeaStatus): Promise<void> { return this.call('setIdeaStatus', [id, status]); }
  setIdeaField(id: Id, field: IdeaField, value: string): Promise<void> { return this.call('setIdeaField', [id, field, value]); }
  saveProblem(p: Partial<OpenProblem> & { title: string }): Promise<Id> { return this.call('saveProblem', [p]); }
  promoteProblem(problemId: Id): Promise<Id> { return this.call('promoteProblem', [problemId]); }
  removeProblem(id: Id): Promise<void> { return this.call('removeProblem', [id]); }
  saveNugget(n: NewNugget): Promise<Id> { return this.call('saveNugget', [n]); }
  updateNugget(id: Id, patch: Partial<Pick<Nugget, 'text' | 'kind'>>): Promise<void> { return this.call('updateNugget', [id, patch]); }
  removeNugget(id: Id): Promise<void> { return this.call('removeNugget', [id]); }
  saveLink(l: NewLink): Promise<Id> { return this.call('saveLink', [l]); }
  compareWith(c: NewComparison): Promise<Id> { return this.call('compareWith', [c]); }
  changeRelation(linkId: Id, relation: NuggetLink['relation']): Promise<void> { return this.call('changeRelation', [linkId, relation]); }
  removeLink(id: Id): Promise<void> { return this.call('removeLink', [id]); }

  /**
   * Imports PDF files chosen or dropped by the user; their bytes are transferred, never their paths. One file is read
   * and sent at a time (review M1-08), so a large folder does not have to fit in memory; progress is reported and the
   * rest can be cancelled between files.
   */
  /**
   * Sends one file in parts of 8 MB (review scenario 6): neither the interface nor the core holds a large PDF whole,
   * and no message comes near a size limit.
   */
  private async importOne(
    f: { name: string; size: number; slice: (start: number, end: number) => Promise<ArrayBuffer> },
    destination: { projectId: Id | null; collectionId: Id | null } | { versionOf: Id },
  ): Promise<{ ok: boolean; value?: unknown; error?: { message: string; about?: Id } }> {
    const begun = 'versionOf' in destination
      ? await this.rb.call('versionBegin', [destination.versionOf, f.name.slice(0, 300), f.size])
      : await this.rb.call('importBegin', [f.name.slice(0, 300), f.size, destination]);
    if (!begun.ok) return begun;
    const id = begun.value as Id;
    for (let at = 0; at < f.size; at += IMPORT_PART_BYTES) {
      let part: ArrayBuffer;
      try {
        part = await f.slice(at, Math.min(f.size, at + IMPORT_PART_BYTES));
      } catch {
        await this.rb.call('importAbort', [id]);
        return { ok: false, error: { message: `${f.name} could not be read.` } };
      }
      const sent = await this.rb.call('importChunk', [id, new Uint8Array(part)]);
      if (!sent.ok) return sent;
    }
    return this.rb.call('importEnd', [id]);
  }

  async importPdfs(
    files: { name: string; size: number; slice: (start: number, end: number) => Promise<ArrayBuffer> }[],
    destination: { projectId: Id | null; collectionId: Id | null } = { projectId: null, collectionId: null },
    progress: { onFile?: (done: number, total: number, name: string) => void; cancelled?: () => boolean } = {},
  ): Promise<{ imported: Id[]; duplicates: Id[]; failed: { name: string; reason: string }[]; cancelled: number }> {
    const out = { imported: [] as Id[], duplicates: [] as Id[], failed: [] as { name: string; reason: string }[], cancelled: 0 };
    for (const [i, f] of files.entries()) {
      if (progress.cancelled?.()) { out.cancelled = files.length - i; break; }
      progress.onFile?.(i, files.length, f.name);
      if (f.size > MAX_IMPORT_BYTES) { out.failed.push({ name: f.name, reason: `${f.name} is larger than 512 MB.` }); continue; }
      const r = await this.importOne(f, destination);
      if (r.ok) {
        const v = r.value as { workId: Id; duplicate: boolean };
        (v.duplicate ? out.duplicates : out.imported).push(v.workId);
      } else out.failed.push({ name: f.name, reason: r.error?.message ?? 'failed' });
    }
    const parts = [`${out.imported.length} PDF${out.imported.length === 1 ? '' : 's'} imported`];
    if (out.duplicates.length) parts.push(`${out.duplicates.length} already in your library`);
    if (out.failed.length) parts.push(`${out.failed.length} refused (${out.failed.map((x) => x.reason).join(' ')})`);
    if (out.cancelled) parts.push(`${out.cancelled} not imported because you cancelled`);
    progress.onFile?.(files.length - out.cancelled, files.length, '');
    this.notice(out.failed.length ? 'warning' : 'success', `${parts.join(', ')}. Their details are marked for checking: what their first pages show is filled in, what is uncertain is offered, and where no title was found the name of the file stands in.`);
    return out;
  }

  /**
   * Adds a PDF as a new version of a paper (REQ-LIB-08), sent in parts like an import. The first PDF of a record
   * without a file becomes its original. The same file again is reported, not added; a file that is another paper's
   * PDF is refused. The outcome is told as a notice and returned.
   */
  async addVersion(workId: Id, f: { name: string; size: number; slice: (start: number, end: number) => Promise<ArrayBuffer> }): Promise<{ ok: true; duplicate: boolean } | { ok: false; reason: string; otherPaper?: Id }> {
    if (f.size > MAX_IMPORT_BYTES) {
      const reason = `${f.name} is larger than 512 MB.`;
      this.notice('warning', reason);
      return { ok: false, reason };
    }
    const r = await this.importOne(f, { versionOf: workId });
    if (!r.ok) {
      const reason = r.error?.message ?? 'The file could not be added.';
      this.notice('warning', reason);
      return { ok: false, reason, ...(r.error?.about ? { otherPaper: r.error.about } : {}) };
    }
    const duplicate = (r.value as { duplicate: boolean }).duplicate;
    this.notice(duplicate ? 'info' : 'success', duplicate ? `${f.name} is already a version of this paper.` : `${f.name} added as a new version. Its text is being read.`);
    return { ok: true, duplicate };
  }

  /** Reads a bibliography file in the core and returns what importing it would do; nothing is written (REQ-LIB-02). */
  planReferences(fileName: string, data: ArrayBuffer): Promise<ReferencePlanView> { return this.call('planReferences', [fileName, new Uint8Array(data)]); }
  /** Applies a plan with the user's decisions; the core reports the outcome as a notice. */
  applyReferences(planId: Id, decisions: ReferenceDecision[], destination: { projectId: Id | null; collectionId: Id | null }): Promise<{ imported: number; merged: number; skipped: number }> {
    return this.call('applyReferences', [planId, decisions, destination]);
  }

  /**
   * Looks a DOI or arXiv identifier up at Crossref or arXiv through the core's gateway and returns what adding it
   * would do; nothing is written until `applyReferences` (REQ-LIB-02, REQ-LIB-04).
   */
  lookupIdentifier(input: string): Promise<IdentifierLookupView> { return this.call('lookupIdentifier', [input]); }

  /** Completing papers from scholarly services (REQ-LIB-11): what would be sent, sending it, and what came. */
  previewCompletion(workIds: Id[], titles: boolean): Promise<CompletionPreview> { return this.call('previewCompletion', [workIds, titles]); }
  startCompletion(previewId: Id, workIds: Id[]): Promise<CompletionView> { return this.call('startCompletion', [previewId, workIds]); }
  completion(): Promise<CompletionView> { return this.call('completion', []); }
  stopCompletion(): Promise<void> { return this.call('stopCompletion', []); }
  forgetCompletion(workIds: Id[]): Promise<void> { return this.call('forgetCompletion', [workIds]); }

  /** The Zotero libraries on this computer with their collection trees, read by the core (REQ-ZOT-01, D-55). */
  zoteroLibraries(): Promise<ZoteroLibraryView[]> { return this.call('zoteroLibraries', []); }
  /** What importing the chosen collections would do; nothing is written (REQ-ZOT-02 to REQ-ZOT-06). */
  planZotero(input: { library: string; collectionKeys: string[] | null }): Promise<ZoteroPlanView> { return this.call('planZotero', [input]); }
  /** Applies a Zotero plan with the user's decisions; the core reports the outcome as a notice. */
  applyZotero(planId: Id, decisions: ZoteroDecision[], options: ZoteroApplyOptions): Promise<ZoteroApplyResult> { return this.call('applyZotero', [planId, decisions, options]); }
  /** The same plan, once the person allowed the folders: which of Zotero's files are here already. */
  compareZotero(planId: Id, allowed: ZoteroAllowed): Promise<ZoteroPlanView> { return this.call('compareZotero', [planId, allowed]); }
  zoteroProgress(): Promise<ZoteroProgress | null> { return this.call('zoteroProgress', []); }
  zoteroCheck(): Promise<ZoteroCheckView> { return this.call('zoteroCheck', []); }
  networkLog(): Promise<NetworkLogLine[]> { return this.call('networkLog', []); }
  zoteroReadProgress(): Promise<ZoteroReadProgressView | null> { return this.call('zoteroReadProgress', []); }
  stopZoteroRead(): Promise<void> { return this.call('stopZoteroRead', []); }
  zoteroMeasure(input: { library: string; collectionKeys: string[] | null }): Promise<ZoteroMeasureView> { return this.call('zoteroMeasure', [input]); }
  stopZotero(): Promise<void> { return this.call('stopZotero', []); }
  zoteroReports(): Promise<ZoteroReportHead[]> { return this.call('zoteroReports', []); }
  zoteroReport(id: Id): Promise<ZoteroReport> { return this.call('zoteroReport', [id]); }
  /** A paper's notes (D-55), as plain text. */
  ownAnnotations(workIds: readonly Id[]): Promise<Annotation[]> { return this.call('ownAnnotations', [workIds]); }
  paperNotes(workId: Id): Promise<PaperNote[]> { return this.call('paperNotes', [workId]); }
  writtenRecords(workIds: readonly Id[] | null): Promise<WrittenRecords> { return this.call('writtenRecords', [workIds]); }
  paperSources(workId: Id): Promise<PaperSource[]> { return this.call('paperSources', [workId]); }

  // Groups (V02_PLAN increment 9): joined servers and workspaces, as `CoreSnapshot.groups` shows them.
  /** Where an invitation leads and how one signs in there; nothing is sent in the person's name. */
  groupLook(invitation: string): Promise<GroupSignInOptions> { return this.call('groupLook', [invitation]); }
  groupProviders(origin: string): Promise<GroupSignInOptions['providers']> { return this.call('groupProviders', [origin]); }
  groupCheckServer(origin: string): Promise<{ origin: string; signIn: boolean }> { return this.call('groupCheckServer', [origin]); }
  groupJoin(invitation: string, issuer: string): Promise<GroupView> { return this.call('groupJoin', [invitation, issuer]); }
  groupJoinWithKey(invitation: string, name: string): Promise<GroupView> { return this.call('groupJoinWithKey', [invitation, name]); }
  groupCheckCode(workspaceId: string): Promise<string | null> { return this.call('groupCheckCode', [workspaceId]); }
  groupWays(origin: string): Promise<{ providers: { issuer: string; clientId: string }[]; key: boolean }> { return this.call('groupWays', [origin]); }
  /** `key`: with this computer's key, the creator's code and the name the group will see (ADR 0052 §3). */
  groupRecover(origin: string, code: string, name: string): Promise<GroupView> { return this.call('groupRecover', [origin, code, name]); }
  serverPrepared(): Promise<PreparedServer[]> { return this.call('serverPrepared', []); }
  serverPrepare(o: { kind: ServerKind; name: string; storageGb: number; origin?: string }): Promise<PreparedServer | null> { return this.call('serverPrepare', [o]); }
  serverUpgrade(): Promise<{ folder: string; kind: ServerKind; name: string } | null> { return this.call('serverUpgrade', []); }
  serverFinish(id: string, origin: string, groupName: string, personName: string): Promise<GroupView> { return this.call('serverFinish', [id, origin, groupName, personName]); }
  serverForget(id: string): Promise<void> { return this.call('serverForget', [id]); }
  groupCreate(origin: string, name: string, issuer: string, key?: { creatorCode?: string; personName?: string }): Promise<GroupView> { return this.call('groupCreate', key ? [origin, name, issuer, key] : [origin, name, issuer]); }
  /** Groups in a shared folder (ADR 0062): the folder is chosen in the system's dialog; null when it was closed. */
  folderGroupCreate(groupName: string, personName: string): Promise<{ workspaceId: string; recoveryCode: string } | null> { return this.call('folderGroupCreate', [groupName, personName]); }
  folderGroupJoin(code: string, name: string): Promise<{ workspaceId: string; checkCode: string } | null> { return this.call('folderGroupJoin', [code, name]); }
  folderGroupRecover(code: string, name: string): Promise<{ workspaceId: string; lost: number } | null> { return this.call('folderGroupRecover', [code, name]); }
  folderGroupCutLost(workspaceId: string, code: string, now = false, devices?: string[], readNow = false): Promise<void> { return this.call('folderGroupCutLost', readNow ? [workspaceId, code, now, devices ?? null, true] : devices ? [workspaceId, code, now, devices] : [workspaceId, code, now]); }
  folderGroupLostComputers(workspaceId: string, devices?: string[]): Promise<FolderCutPlan | null> { return this.call('folderGroupLostComputers', devices ? [workspaceId, devices] : [workspaceId]); }
  folderGroupInvite(workspaceId: string, role: 'member' | 'reader'): Promise<string> { return this.call('folderGroupInvite', [workspaceId, role]); }
  folderGroupInviteDevice(workspaceId: string): Promise<string> { return this.call('folderGroupInviteDevice', [workspaceId]); }
  folderGroupRequests(workspaceId: string): Promise<FolderRequest[]> { return this.call('folderGroupRequests', [workspaceId]); }
  folderGroupApprove(workspaceId: string, requestId: string, checkCode: string): Promise<void> { return this.call('folderGroupApprove', [workspaceId, requestId, checkCode]); }
  folderGroupPeople(workspaceId: string): Promise<FolderPerson[]> { return this.call('folderGroupPeople', [workspaceId]); }
  folderGroupRemovePerson(workspaceId: string, personKey: string, now = false, readNow = false): Promise<void> { return this.call('folderGroupRemovePerson', [workspaceId, personKey, now, readNow]); }
  folderGroupRemoveComputer(workspaceId: string, device: string, now = false, readNow = false): Promise<void> { return this.call('folderGroupRemoveComputer', [workspaceId, device, now, readNow]); }
  folderGroupSetRole(workspaceId: string, personKey: string, role: 'member' | 'reader', now = false, readNow = false): Promise<void> { return this.call('folderGroupSetRole', [workspaceId, personKey, role, now, readNow]); }
  folderGroupSetAdmin(workspaceId: string, personKey: string, admin: boolean, readNow = false): Promise<void> { return this.call('folderGroupSetAdmin', [workspaceId, personKey, admin, readNow]); }
  folderGroupCreateProject(workspaceId: string, name: string): Promise<string> { return this.call('folderGroupCreateProject', [workspaceId, name]); }
  folderGroupSetInternalReading(workspaceId: string, projectId: string, on: boolean): Promise<void> { return this.call('folderGroupSetInternalReading', [workspaceId, projectId, on]); }
  folderGroupRestrictProject(workspaceId: string, name: string, personKeys: string[]): Promise<string> { return this.call('folderGroupRestrictProject', [workspaceId, name, personKeys]); }
  folderGroupRestricted(workspaceId: string): Promise<FolderRestricted[]> { return this.call('folderGroupRestricted', [workspaceId]); }
  folderGroupProjectMember(workspaceId: string, project: string, personKey: string, member: boolean, now = false, readNow = false): Promise<void> { return this.call('folderGroupProjectMember', [workspaceId, project, personKey, member, now, readNow]); }
  groupSignInAgain(origin: string, issuer: string): Promise<void> { return this.call('groupSignInAgain', [origin, issuer]); }
  groupAttach(origin: string, issuer: string): Promise<string[]> { return this.call('groupAttach', [origin, issuer]); }
  groupSignOut(origin: string): Promise<boolean> { return this.call('groupSignOut', [origin]); }
  /** The person's computers at a group server; removing one needs a sign-in in the browser. */
  groupComputers(origin: string): Promise<GroupComputers> { return this.call('groupComputers', [origin]); }
  groupRemoveComputer(origin: string, computerId: Id, issuer: string): Promise<void> { return this.call('groupRemoveComputer', [origin, computerId, issuer]); }
  groupRemove(workspaceId: Id, forgetKey = false): Promise<void> { return this.call('groupRemove', [workspaceId, forgetKey]); }
  groupKeysUnreadable(): Promise<{ groups: string[]; reason: 'unreadable' | 'no-protection'; message?: string } | null> { return this.call('groupKeysUnreadable', []); }
  groupStartKeysAgain(): Promise<void> { return this.call('groupStartKeysAgain', []); }
  groupAdmin(workspaceId: Id): Promise<GroupAdminView> { return this.call('groupAdmin', [workspaceId]); }
  groupAdminChange(workspaceId: Id, change: GroupAdminChange): Promise<void> { return this.call('groupAdminChange', [workspaceId, change]); }
  groupInvite(workspaceId: Id, o: { role: Role; days: number; email: string | null }): Promise<{ invitation: string; expiresAt: string }> { return this.call('groupInvite', [workspaceId, o]); }
  groupCancelSignIn(): Promise<void> { return this.call('groupCancelSignIn', []); }
  groupExchange(): Promise<void> { return this.call('groupExchange', []); }
  groupSetSchedule(schedule: GroupSchedule): Promise<void> { return this.call('groupSetSchedule', [schedule]); }
  groupVersions(workspaceId: Id, workId: Id, ask: boolean): Promise<GroupFilesView> { return this.call('groupVersions', [workspaceId, workId, ask]); }
  groupShareVersion(workspaceId: Id, versionId: Id, o: ShareFileInput): Promise<GroupShareResult> { return this.call('groupShareVersion', [workspaceId, versionId, o]); }
  groupOpenVersion(workspaceId: Id, workId: Id, versionId: Id): Promise<{ bytes: Uint8Array; fileName: string; internalOnly: boolean }> { return this.call('groupOpenVersion', [workspaceId, workId, versionId]); }
  updateCheck(): Promise<UpdateView> { return this.call('updateCheck', []); }
  updateDownload(): Promise<UpdateView> { return this.call('updateDownload', []); }
  updateInstall(): Promise<UpdateView> { return this.call('updateInstall', []); }
  groupSaveVersion(workspaceId: Id, workId: Id, versionId: Id): Promise<{ bytes: Uint8Array; fileName: string }> { return this.call('groupSaveVersion', [workspaceId, workId, versionId]); }
  /** Opens a group's PDF for reading; the paper's identifier in the reader. */
  groupLetPaperGo(id: Id): Promise<boolean> { return this.call('groupLetPaperGo', [id]); }
  groupRead(workspaceId: Id, workId: Id, versionId: Id): Promise<Id> { return this.call('groupRead', [workspaceId, workId, versionId]); }
  groupText(workspaceId: Id, workId: Id, versionId: Id): Promise<PageTextMap> { return this.call('groupText', [workspaceId, workId, versionId]); }
  groupWithdrawGrant(workspaceId: Id, grantId: Id): Promise<void> { return this.call('groupWithdrawGrant', [workspaceId, grantId]); }
  groupCancelTransfer(id: string): Promise<void> { return this.call('groupCancelTransfer', [id]); }
  groupIssues(workspaceId: Id): Promise<GroupIssues> { return this.call('groupIssues', [workspaceId]); }
  groupDecide(workspaceId: Id, decision: GroupDecision): Promise<void> { return this.call('groupDecide', [workspaceId, decision]); }
  /** What a project's members say to each other: about one paper, or in one project. */
  groupShared(workspaceId: Id, scope: SharedScope): Promise<SharedItem[]> { return this.call('groupShared', [workspaceId, scope]); }
  groupSharedChange(workspaceId: Id, change: SharedChange): Promise<Id | null> { return this.call('groupSharedChange', [workspaceId, change]); }
  groupKeep(workspaceId: Id, scope: KeepScope, setting: KeepSetting | null): Promise<void> { return this.call('groupKeep', [workspaceId, scope, setting]); }
  groupKeepDefaults(defaults: KeepDefaults): Promise<void> { return this.call('groupKeepDefaults', [defaults]); }
  groupDropCopies(workspaceId: Id): Promise<void> { return this.call('groupDropCopies', [workspaceId]); }
  groupBorrow(workspaceId: Id, scope: SharedScope): Promise<void> { return this.call('groupBorrow', [workspaceId, scope]); }
  groupGiveBack(workspaceId: Id, scope: SharedScope): Promise<void> { return this.call('groupGiveBack', [workspaceId, scope]); }
  groupAudit(workspaceId: Id, projectId: Id | null, before: number | null): Promise<GroupAuditView> { return this.call('groupAudit', [workspaceId, projectId, before]); }
  groupOverview(workspaceId: Id): Promise<SharedOverview> { return this.call('groupOverview', [workspaceId]); }
  groupLibrary(workspaceId: Id): Promise<GroupLibraryView> { return this.call('groupLibrary', [workspaceId]); }
  groupLinks(workspaceId: Id, similar: boolean): Promise<GroupLinks> { return this.call('groupLinks', [workspaceId, similar]); }
  groupAddPapers(workspaceId: Id, workIds: Id[], projectId: Id, folderId: Id | null): Promise<{ added: number; placed: number; already: number; pairs: [Id, Id][] }> { return this.call('groupAddPapers', [workspaceId, workIds, projectId, folderId]); }
  groupCopyToLibrary(workspaceId: Id, workIds: Id[]): Promise<{ added: number; already: number }> { return this.call('groupCopyToLibrary', [workspaceId, workIds]); }
  groupChange(workspaceId: Id, change: GroupLibraryChange): Promise<void> { return this.call('groupChange', [workspaceId, change]); }

  search(text: string, limit = 50): Promise<SearchHit[]> { return this.call('search', [text, limit]); }
  readVersion(versionId: Id): Promise<{ bytes: Uint8Array; fileName: string }> { return this.call('readVersion', [versionId]); }
}

/** True when the given client is the real desktop core (used by screens that offer real-only actions). */
export function isRemote(core: CoreClient): core is RemoteCore {
  return core instanceof RemoteCore;
}
