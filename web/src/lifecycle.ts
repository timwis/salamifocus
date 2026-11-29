import { completeProject, completeTask, deleteFolder, deleteProject, deleteTag, deleteTask, dropTask, reopenTask, type Agreed } from './writes.ts';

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

/** Completes a project, first asking when it has unfinished tasks, which are completed with it. */
export async function finishProject(project: { id: string; name: string }, confirmed = false): Promise<Question | null> {
  const inside = await completeProject(project.id, confirmed);
  if (!inside) return null;
  return {
    message: `Complete “${project.name}” and ${count(inside.unfinished, 'unfinished task')} in it?${stopping(inside.repeating)}`,
    choices: [{ label: 'Complete all', run: () => finishProject(project, true) }],
  };
}

/** Drops a task, first asking how when it repeats. */
export async function drop(task: { id: string; title: string }, how?: 'skip' | 'completely'): Promise<Question | null> {
  if (!(await dropTask(task.id, how))) return null;
  return {
    message: `“${task.title}” repeats. Skip just this occurrence, or drop it completely?`,
    choices: [
      { label: 'Skip this occurrence', run: () => drop(task, 'skip') },
      { label: 'Drop completely', run: () => drop(task, 'completely') },
    ],
  };
}

/**
 * Marks a completed or dropped task unfinished again, asking first when that would restore something dropped above
 * it, or keep a repeating task's changed next occurrence as well.
 */
export async function reopen(task: { id: string }, agreed: Agreed = {}): Promise<Question | null> {
  const result = await reopenTask(task.id, agreed);
  if (!result) return null;
  if ('restores' in result) {
    return {
      message: `“${result.restores}”, which it is in, was dropped. Restore that, with everything dropped with it?`,
      choices: [{ label: 'Restore', run: () => reopen(task, { ...agreed, restoreAbove: true }) }],
    };
  }
  const { changed } = result;
  return {
    message:
      changed.taskId === task.id
        ? 'Its next occurrence has been changed since, so it will stay. Reopen this one as well?'
        : `This reopens “${changed.title}” too, whose next occurrence has been changed since, so it will stay. Reopen them as well?`,
    choices: [{ label: 'Reopen and keep both', run: () => reopen(task, { ...agreed, keepChanged: true }) }],
  };
}

const ending = (repeating: number) => (repeating === 0 ? '' : ` ${count(repeating, 'repeat')} will end.`);

/** Deletes a task, first asking when there is anything beneath it, which goes too, or it would end a repeat. */
export async function remove(task: { id: string; title: string }, confirmed = false): Promise<Question | null> {
  const going = await deleteTask(task.id, confirmed);
  if (!going) return null;
  const alone = going.tasks === 0;
  return {
    message: alone
      ? `Delete “${task.title}”? It repeats, so this ends the repeat.`
      : `Delete “${task.title}” and ${count(going.tasks, 'task')} beneath it?${ending(going.repeating)}`,
    choices: [{ label: alone ? 'Delete' : 'Delete all', run: () => remove(task, true) }],
  };
}

/** Deletes a project or single-action list, first asking when it has any tasks, which are deleted with it. */
export async function removeProject(project: { id: string; name: string }, confirmed = false): Promise<Question | null> {
  const going = await deleteProject(project.id, confirmed);
  if (!going) return null;
  return {
    message: `Delete “${project.name}” and ${count(going.tasks, 'task')} in it?${ending(going.repeating)}`,
    choices: [{ label: 'Delete all', run: () => removeProject(project, true) }],
  };
}

/** Deletes an empty folder, or says why one with anything in it stays. */
export async function removeFolder(folder: { id: string; name: string }): Promise<Question | null> {
  const kept = await deleteFolder(folder.id);
  if (!kept) return null;
  // Said without naming a key, since what V shows next depends on what is shown now.
  const hidden = kept.onlyFinished ? ' What is in it is completed or dropped, so only Everything shows it.' : '';
  return { message: `“${folder.name}” is not empty, so it stays. Move or delete what is in it first.${hidden}`, choices: [] };
}

/** Deletes a tag, first asking when there are tags beneath it, which are deleted with it. */
export async function removeTag(tag: { id: string; name: string }, confirmed = false): Promise<Question | null> {
  const beneath = await deleteTag(tag.id, confirmed);
  if (beneath === null) return null;
  return {
    message: `Delete “${tag.name}” and ${count(beneath, 'tag')} beneath it? Their tasks stay, without them.`,
    choices: [{ label: 'Delete all', run: () => removeTag(tag, true) }],
  };
}
