import { completeTask, reopenTask } from './writes.ts';

// The actions that finish work or bring it back. Those that reach further than the one item pressed on ask first.

/** Something to ask before going on. Enter takes the first choice, and Cancel is always offered too. */
export interface Question {
  message: string;
  choices: { label: string; run: () => Promise<Question | null> }[];
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

const stopping = (repeating: number) =>
  repeating === 0 ? '' : ` ${count(repeating, 'repeating task')} among them will stop repeating.`;

/** Completes a task, first asking when there are unfinished tasks beneath it, which are completed with it. */
export async function complete(task: { id: string; title: string }, confirmed = false): Promise<Question | null> {
  const inside = await completeTask(task.id, confirmed);
  if (!inside) return null;
  return {
    message: `Complete “${task.title}” and ${count(inside.unfinished, 'unfinished task')} beneath it?${stopping(inside.repeating)}`,
    choices: [{ label: 'Complete all', run: () => complete(task, true) }],
  };
}

/** Marks a task unfinished again, asking first when a repeating task's changed next occurrence would stay too. */
export async function reopen(task: { id: string }, keepChanged = false): Promise<Question | null> {
  const { changed } = await reopenTask(task.id, keepChanged);
  if (!changed) return null;
  return {
    message:
      changed.taskId === task.id
        ? 'Its next occurrence has been changed since, so it will stay. Reopen this one as well?'
        : `This reopens “${changed.title}” too, whose next occurrence has been changed since, so it will stay. Reopen them as well?`,
    choices: [{ label: 'Reopen and keep both', run: () => reopen(task, true) }],
  };
}
