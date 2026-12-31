import { judge, judgeVariant, type Charter, type Variant } from '../charter';
import { replicaState, replicaStateOf, type Files, type ReplicaState } from '../state';
import type { Id, Keyring } from '../types';

/**
 * The deliberately broken variants, for tests only (ADR 0062 §15, R6-2-10). With no variant, these are the product's
 * own `judge` and `replicaState`, so a named test's unbroken run checks the function the product calls, and the
 * mutation check (`tools/model_mutants.py`), which changes the product's default, is seen by every guarded test.
 */
const none = (v: Variant) => !Object.values(v).some(Boolean);
export const judgeUnder = (statements: readonly unknown[], foundId: Id, variant: Variant = {}): Charter => (none(variant) ? judge(statements, foundId) : judgeVariant(statements, foundId, variant));
export const stateUnder = (files: Files, keys: Keyring, foundId: Id, variant: Variant = {}): ReplicaState =>
  none(variant) ? replicaState(files, keys, foundId) : replicaStateOf(judgeVariant(files.statements, foundId, variant), files, keys);
export type { Variant };
