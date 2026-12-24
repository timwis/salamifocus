import { ConflictKind, OperationName, type ChangeView } from '@salamifocus/domain';
import * as args from './arguments.ts';
import type { Entity, Mutations } from './mutations.ts';
import type { OperationDefinition } from './operations.ts';
import { Rejection } from './rejection.ts';

/** Tells the user that something a device had shown them as done was refused, with what it would have changed. */
export async function raiseRefusal(mutations: Mutations, { message }: Rejection, attempted: ChangeView[]): Promise<void> {
  const [first] = attempted;
  if (!first) return;
  // A tag put on a task or taken off is about the task.
  const taskId = first.entity === 'task_tag' ? (first.after ?? first.before)?.task_id : null;
  const [entity, entityId] = args.isUuid(taskId) ? ['task', taskId] : [first.entity, first.entityId];
  await mutations.raise(ConflictKind.refused, entity as Entity, entityId, { edit: mutations.performed.edit, other: null, changes: attempted, reason: message });
}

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
