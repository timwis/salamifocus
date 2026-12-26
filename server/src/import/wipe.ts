import type { Sql } from '../db.ts';

// Each before the tables it refers to.
const emptied = ['conflicts', 'changes', 'operations', 'transcriptions', 'recordings', 'captures', 'task_tags', 'tasks', 'projects'];

/**
 * Deletes every item and all history, as if the system were new, for importing again before salamifocus is relied on.
 * It is not an operation and nothing records it. Devices stay signed in, and the audio files of recordings are left
 * where they are. Returns how many tasks there were, and how many of them were captured in salamifocus.
 */
export async function wipe(sql: Sql): Promise<{ tasks: number; captures: number }> {
  return sql.begin(async (tx) => {
    const deleted = new Map<string, number>();
    for (const table of emptied) deleted.set(table, (await tx`DELETE FROM ${tx(table)}`).count);
    await tx`UPDATE settings SET personal_folder_id = NULL, work_folder_id = NULL, people_tag_id = NULL`;
    for (const table of ['folders', 'tags']) await tx`DELETE FROM ${tx(table)}`;
    return { tasks: deleted.get('tasks')!, captures: deleted.get('captures')! };
  }) as Promise<{ tasks: number; captures: number }>;
}
