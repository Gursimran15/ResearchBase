import type { Id } from '@researchbase/domain/types';

/** Input the core refuses (bad file, unknown identifier, invalid value). */
export class RefusedError extends Error {
  readonly code = 'refused';
  /**
   * `about`: the paper the refusal names, where the screen can offer something with it. `reason`: a short code the
   * screen may act on (a folder group's refusal, R6-3b-15), never shown.
   */
  constructor(message: string, readonly about?: Id, readonly reason?: string) {
    super(message);
  }
}
