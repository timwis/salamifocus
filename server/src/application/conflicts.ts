import { OperationName } from '@salamifocus/domain';
import * as args from './arguments.ts';
import type { OperationDefinition } from './operations.ts';
import { Rejection } from './rejection.ts';

export interface ResolveConflictArgs {
  conflictId: string;
  resolvedAt: string;
}

/** Records that the user has dealt with a conflict, so it is no longer listed. Putting an edit back is an operation of its own. */
export const resolveConflict: OperationDefinition<ResolveConflictArgs> = {
  name: OperationName.resolveConflict,
  parse(input, now) {
    const a = args.record(input);
    return { conflictId: args.uuid(a, 'conflictId'), resolvedAt: args.timestamp(a, 'resolvedAt', now) };
  },
  async apply(mutations, { conflictId, resolvedAt }) {
    const conflict = await mutations.read('conflict', conflictId);
    if (!conflict) throw new Rejection('not_found', 'That conflict no longer exists.');
    if (conflict.resolved_at === null) await mutations.update('conflict', conflictId, { resolved_at: resolvedAt });
  },
};
