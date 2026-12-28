import type { Id } from '@researchbase/domain/types';

/** Input the core refuses (bad file, unknown identifier, invalid value). */
export class RefusedError extends Error {
  readonly code = 'refused';
  /** `about`: the paper the refusal names, where the screen can offer something with it. */
  constructor(message: string, readonly about?: Id) {
    super(message);
  }
}
