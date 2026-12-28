import { useState } from 'react';
import { WhyNot } from '../components/WhyNot';
import type { Id } from '@researchbase/domain/types';
import { useCore, useSnap } from '../core';
import { Dialog } from '../components/Dialog';
import { DestinationPicker, destinationLabel, isGroupDestination, personalWsId, type Destination } from './common';

/** Add papers to a project or nested folder; explains workspace crossings (P1-5). */
export function AddToProjectDialog({ workIds, onClose }: { workIds: Id[]; onClose: () => void }) {
  const snap = useSnap();
  const core = useCore();
  const first = snap.projects[0];
  const [dest, setDest] = useState<Destination>({ projectId: first?.id ?? null, collectionId: null });
  const personal = personalWsId(snap);
  const works = snap.works.filter((w) => workIds.includes(w.work.id));
  const toGroup = isGroupDestination(snap, dest);
  const crossing = works.filter((w) => (w.work.workspaceId === personal) === toGroup).length;
  return (
    <Dialog
      title={`Add ${works.length} paper${works.length === 1 ? '' : 's'} to a project`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <WhyNot when={!dest.projectId} id="why-addtoprojectdialog-29">{'Choose a project first.'}</WhyNot>
          <button
            type="button"
            className="btn btn-primary"
            aria-describedby={(!dest.projectId) ? 'why-addtoprojectdialog-29' : undefined} disabled={!dest.projectId}
            onClick={async () => {
              await core.addToProject(workIds, dest.projectId!, dest.collectionId);
              onClose();
            }}
          >
            Add to {destinationLabel(snap, dest)}
          </button>
        </>
      }
    >
      <div className="field">
        <label htmlFor="add-dest">Project or folder</label>
        <DestinationPicker id="add-dest" snap={snap} value={dest} onChange={setDest} allowNone={false} />
      </div>
      <p className="small muted">A paper can belong to several projects. Its PDF is stored once per workspace; discussions and permissions stay separate per project.</p>
      {crossing > 0 && (
        <div className="callout callout-info small">
          {crossing} paper{crossing > 1 ? 's cross' : ' crosses'} a workspace boundary and will be copied as a new record with its bibliographic details only.{' '}
          {toGroup ? 'Your private notes, highlights and reading progress stay private. Files are shared only through Share file, with a rights decision.' : 'The shared original is unchanged.'}
        </div>
      )}
    </Dialog>
  );
}
