import { decideFileSharing, INTERNAL_READING_BASES, type RightsInput } from './rights';
// The rule exactly as it stood before D-235, kept for this comparison only (copied from commit 85420ff).
import { decideFileSharingBeforeD235 } from './rightsBeforeD235.testing';
import type { FileSharingPolicy, PublicationStatus, RightsBasis } from '../types';

const BASES: RightsBasis[] = ['open-licence', 'own-work', 'author-permission', 'institutional-licence', 'publisher-restricted', 'unknown'];
const POLICIES: (FileSharingPolicy | undefined)[] = [undefined, 'none', 'selected-members', 'any-audience'];
const LICENCES = ['', 'CC BY 4.0', 'Institutional licence', 'arXiv non-exclusive'];
const bools = [false, true];
const STATUSES: PublicationStatus[] = ['published', 'accepted', 'preprint', 'under-review', 'unpublished', 'unknown'];
/** The option on, with every confirmation and every publication status the group's record may give (R7-1-05). */
const ON: NonNullable<RightsInput['internalReading']>[] = [undefined, ...STATUSES.flatMap((status) => bools.map((confirmed) => ({ status, confirmed })))]
  .flatMap((status) => bools.flatMap((confirmed) => bools.map((publicChecked) => ({ projectAllows: true, confirmed, publicChecked, ...(status ? { status } : {}) }))));

/** Every input the rule reads, with the internal-reading part given by `ir`. */
function* everyInput(ir: (i: RightsInput) => RightsInput['internalReading'][]): Generator<RightsInput> {
  for (const basis of BASES) for (const licence of LICENCES) for (const audience of ['selected', 'group'] as const)
    for (const unpublished of bools) for (const institutionApprovedExternalStore of bools) for (const projectPolicy of POLICIES)
      for (const uploaderConfirmed of bools) for (const store of [undefined, 'server', 'folder'] as const) {
        const input: RightsInput = { basis, licence, audience, unpublished, institutionApprovedExternalStore, projectPolicy, uploaderConfirmed, ...(store ? { store } : {}) };
        for (const internalReading of ir(input)) yield internalReading === undefined ? input : { ...input, internalReading };
      }
}

describe('Internal Research Group Reading (D-235, ADR 0063 §2, TC-SHR-07)', () => {
  it('changes no earlier outcome when the option is absent or off, over every input', () => {
    let n = 0;
    for (const input of everyInput(() => [undefined, { projectAllows: false, confirmed: false }, { projectAllows: false, confirmed: true }])) {
      const { internalReading: _, ...before } = input;
      expect(decideFileSharing(input)).toEqual(decideFileSharingBeforeD235(before));
      n++;
    }
    expect(n).toBe(6 * 4 * 2 * 2 * 2 * 4 * 2 * 3 * 3);
  });

  it('changes no outcome for a basis other than an institutional licence or unknown, whatever the option', () => {
    for (const input of everyInput(() => ON)) {
      if ((INTERNAL_READING_BASES as readonly string[]).includes(input.basis)) continue;
      const { internalReading: _, ...before } = input;
      expect(decideFileSharing(input)).toEqual(decideFileSharingBeforeD235(before));
    }
  });

  it('shares an institutional-licence or unknown file only with the option on and both confirmations, under the policy and audience', () => {
    let n = 0;
    for (const input of everyInput(() => ON)) {
      if (!(INTERNAL_READING_BASES as readonly string[]).includes(input.basis)) continue;
      const d = decideFileSharing(input);
      const ir = input.internalReading!;
      const approved = input.institutionApprovedExternalStore;
      const policy = input.projectPolicy ?? 'none';
      const policyAllows = policy === 'any-audience' || (policy === 'selected-members' && input.audience === 'selected');
      const knownPublic = !!ir.status && ir.status.confirmed && ['published', 'accepted', 'preprint'].includes(ir.status.status);
      if (input.unpublished && !approved) expect(d.share).toBe('blocked');
      // Under review or unpublished by the group's record: the institution's approval, as for unpublished work.
      else if ((ir.status?.status === 'under-review' || ir.status?.status === 'unpublished') && !approved) expect(d).toMatchObject({ share: 'blocked', explanation: expect.stringMatching(/approval/) });
      else if (!policyAllows) expect(d.share).toBe('link-only');
      else if (!input.uploaderConfirmed || !ir.confirmed) expect(d.share).toBe('needs-confirmation');
      // Nobody confirmed it is public: the sharer does, for this paper.
      else if (!knownPublic && !ir.publicChecked && !approved) expect(d).toMatchObject({ share: 'needs-confirmation', explanation: expect.stringMatching(/published, accepted or a preprint/) });
      else expect(d).toMatchObject({ share: 'file', reading: 'internal' });
      n++;
    }
    expect(n).toBe(2 * 4 * 2 * 2 * 2 * 4 * 2 * 3 * ON.length);
  });

  it('keeps a publisher’s restriction link-only, whatever the option and confirmations', () => {
    for (const input of everyInput(() => [{ projectAllows: true, confirmed: true }])) {
      if (input.basis !== 'publisher-restricted') continue;
      const d = decideFileSharing(input);
      expect(d.share === 'link-only' || d.share === 'blocked').toBe(true);
    }
  });

  it('marks only internal-reading files as internal, and asks for the internal confirmation by name', () => {
    const on = { basis: 'unknown' as const, licence: '', audience: 'group' as const, unpublished: false, institutionApprovedExternalStore: false, projectPolicy: 'any-audience' as const, uploaderConfirmed: true };
    const published = { status: 'published' as const, confirmed: true };
    expect(decideFileSharing({ ...on, internalReading: { projectAllows: true, confirmed: false, status: published } }).explanation).toMatch(/authorized user under your institution’s licence/);
    expect(decideFileSharing({ ...on, basis: 'own-work', internalReading: { projectAllows: true, confirmed: true, status: published } })).not.toHaveProperty('reading');
    expect(decideFileSharing({ ...on, basis: 'institutional-licence', internalReading: { projectAllows: true, confirmed: true, status: published } }).explanation).toMatch(/internal research reading only/);
    // A status from a lookup that nobody confirmed is asked about; a preprint a person confirmed is not.
    expect(decideFileSharing({ ...on, internalReading: { projectAllows: true, confirmed: true, status: { status: 'published', confirmed: false } } }).share).toBe('needs-confirmation');
    expect(decideFileSharing({ ...on, internalReading: { projectAllows: true, confirmed: true, status: { status: 'preprint', confirmed: true } } }).share).toBe('file');
  });
});
