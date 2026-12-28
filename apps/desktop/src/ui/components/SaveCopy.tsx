import { useState } from 'react';
import { Download } from 'lucide-react';
import type { WorkVersion } from '@researchbase/domain/types';
import { isRemote } from '../../remote/remoteCore';
import { useCore } from '../core';
import { saveBytes } from '../dialogs/common';

/** A file kept beside a paper that is not a PDF, such as data or slides: it is opened with the program it belongs to. */
export const isOtherFile = (v: Pick<WorkVersion, 'kind' | 'text'>): boolean => v.kind === 'supplement' && !v.text;

export function SaveCopy({ version }: { version: WorkVersion }) {
  const core = useCore();
  const [problem, setProblem] = useState<string | null>(null);
  if (!isRemote(core)) return null;
  const save = async () => {
    setProblem(null);
    try {
      const { bytes, fileName } = await core.readVersion(version.id);
      await saveBytes(fileName || version.label, [bytes], 'application/octet-stream');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The file could not be read.');
    }
  };
  return (
    <>
      <button type="button" className="btn btn-sm" aria-label={`Save a copy of ${version.label}`} onClick={() => void save()}><Download size={13} aria-hidden /> Save a copy…</button>
      {problem && <span className="small" role="alert">{problem}</span>}
    </>
  );
}
