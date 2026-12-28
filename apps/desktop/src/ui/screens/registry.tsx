import type { ReactNode } from 'react';
import type { CoreSnapshot } from '@researchbase/domain/client';
import { openablePaper } from '../format';
import type { Tab } from '../nav';
import { HomeScreen } from './Home';
import { LibraryScreen } from './Library';
import { ProjectsScreen } from './Projects';
import { LibraryGraphScreen } from './LibraryGraph';
import { HelpScreen } from './Help';
import { ProjectView } from './ProjectView';
import { DiscoverScreen } from './Discover';
import { WikiScreen } from './Wiki';
import { IdeasScreen } from './Ideas';
import { IdeaView } from './IdeaView';
import { ReadingGroupScreen } from './ReadingGroup';
import { SharedScreen } from './Shared';
import { SyncScreen } from './Sync';
import { LocalStorageScreen } from './LocalStorage';
import { SettingsScreen } from './Settings';
import { ReaderView } from '../reader/ReaderView';
import { Unavailable, useCapability } from '../capabilities';
import { useCore } from '../core';
import { isRemote } from '../../remote/remoteCore';
import { GroupReadingArea, GroupSharedArea } from '../groups/GroupAreas';

function Gate({ cap, title, planned, text, children }: { cap: 'discovery' | 'groupWorkspaces'; title: string; planned: string; text: string; children: ReactNode }) {
  return useCapability(cap) ? <>{children}</> : <Unavailable title={title} planned={planned}>{text}</Unavailable>;
}

export function renderTab(tab: Tab): ReactNode {
  const t = tab.target;
  switch (t.kind) {
    case 'paper':
      return <ReaderView key={tab.key} tabKey={tab.key} workId={t.workId} pieceId={t.pieceId} splitWorkId={t.split} at={t.at} />;
    case 'project':
      return <ProjectView key={tab.key} tabKey={tab.key} projectId={t.projectId} section={t.section} />;
    case 'wiki':
      return <WikiScreen key={tab.key} tabKey={tab.key} pageId={t.pageId} />;
    case 'idea':
      return <IdeaView key={tab.key} ideaId={t.ideaId} />;
    case 'area': {
      const p = t.params ?? {};
      switch (t.area) {
        case 'home':
          return <HomeScreen />;
        case 'library':
          return <LibraryScreen params={p} />;
        case 'projects':
          return <ProjectsScreen params={p} />;
        case 'graph':
          return <LibraryGraphScreen params={p} />;
        case 'help':
          return <HelpScreen params={p} />;
        case 'discover':
          return (
            <Gate cap="discovery" title="Discover" planned="installations with network access" text="Discover asks scholarly services for papers you do not have yet. This installation has no network access.">
              <DiscoverScreen params={p} />
            </Gate>
          );
        case 'wiki':
          return <WikiScreen tabKey={tab.key} params={p} />;
        case 'ideas':
          return <IdeasScreen params={p} />;
        case 'reading-group':
          return (
            <Gate cap="groupWorkspaces" title="Reading group" planned="computers that can reach a group’s server" text="Reading sessions, handouts and discussions belong to a group on its own server. Your personal library works fully without one.">
              <ReadingGroupArea />
            </Gate>
          );
        case 'shared':
          return (
            <Gate cap="groupWorkspaces" title="Shared with me" planned="computers that can reach a group’s server" text="Papers and notes that members share with you appear here once you join a group.">
              <SharedArea />
            </Gate>
          );
        case 'sync':
          return <SyncOrLocal start={p.dialog} />;
        case 'settings':
          return <SettingsScreen params={p} />;
      }
    }
  }
}

const AREA_LABEL: Record<string, string> = {
  home: 'Home', library: 'Library', projects: 'Projects', graph: 'Graph', discover: 'Discover', wiki: 'Wiki', ideas: 'Ideas',
  'reading-group': 'Reading group', shared: 'Shared with me', sync: 'Sync and storage', settings: 'Settings', help: 'Help',
};

export function tabLabel(snap: CoreSnapshot, tab: Tab): string {
  const t = tab.target;
  switch (t.kind) {
    case 'area':
      return AREA_LABEL[t.area] ?? t.area;
    case 'paper': {
      const w = openablePaper(snap, t.workId)?.work;
      return w ? (w.title.split(':')[0] ?? w.title) : 'Unavailable paper';
    }
    case 'project':
      return snap.projects.find((p) => p.id === t.projectId)?.name ?? 'Unavailable project';
    case 'wiki':
      if (t.pageId.startsWith('paper:')) return `Page: ${openablePaper(snap, t.pageId.slice(6))?.work.title.split(':')[0] ?? 'paper'}`;
      if (t.pageId.startsWith('project:')) return `Page: ${snap.projects.find((p) => p.id === t.pageId.slice(8))?.name ?? 'project'}`;
      return snap.wikiPages.find((p) => p.id === t.pageId)?.title ?? 'Wiki page';
    case 'idea':
      return snap.ideas.find((i) => i.id === t.ideaId)?.title ?? 'Idea';
  }
}

// The demonstration simulates a group inside its own library; the application shows the groups joined, which are apart.
function SyncOrLocal({ start }: { start?: string }) {
  return isRemote(useCore()) ? <LocalStorageScreen start={start} /> : <SyncScreen />;
}
function SharedArea() {
  const core = useCore();
  return isRemote(core) ? <GroupSharedArea core={core} /> : <SharedScreen />;
}
function ReadingGroupArea() {
  const core = useCore();
  return isRemote(core) ? <GroupReadingArea core={core} /> : <ReadingGroupScreen />;
}
