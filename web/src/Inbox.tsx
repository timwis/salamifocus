import { useQuery } from '@powersync/react';
import { inboxConditionFor, shownUnder, Visibility } from '@salamifocus/domain';
import { useState } from 'react';
import { useNow } from './clock.ts';
import { go, type Place } from './navigation.ts';
import { Outline } from './outline/Outline.tsx';
import { taskStateColumns, taskUnavailability, type TaskState } from './queries.ts';

interface InboxRow extends TaskState {
  id: string;
  title: string;
  note: string | null;
  position: string | null;
  project_id: string | null;
  project_name: string | null;
}

const empty: Record<Visibility, string> = {
  [Visibility.available]: 'Nothing in the Inbox is available. Press V to show the rest.',
  [Visibility.remaining]: 'Nothing in the Inbox.',
  [Visibility.everything]: 'Nothing in the Inbox, and nothing completed or dropped from it.',
};

/**
 * Tasks still lacking a project or a tag, oldest first: by default every unfinished one, and under Everything the
 * completed and dropped ones too, so one dropped before it had either can still be found and restored.
 */
export function Inbox({ place }: { place: Place }) {
  const visibility = place.visibility ?? Visibility.remaining;
  const { data: rows } = useQuery<InboxRow>(
    `SELECT t.id, t.title, t.note, t.position, t.project_id, p.name AS project_name, ${taskStateColumns}
     FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
     WHERE ${inboxConditionFor(visibility)}
     ORDER BY t.created_at, t.id`,
  );
  // Under Available, a task joins when its defer date passes.
  const now = useNow(rows.map((t) => t.deferredUntil));
  // A task being edited stays until editing stops, even when an edit (a defer date, say) means the visibility hides it.
  const [editedTaskId, setEditedTaskId] = useState<string | null>(null);
  const tasks = rows
    .filter((row) => row.id === editedTaskId || shownUnder(visibility, taskUnavailability(row, now)))
    .map((row) => ({ ...row, projectId: row.project_id, projectName: row.project_name }));

  return (
    <Outline
      title="Inbox"
      groups={[{ id: 'inbox', heading: null, ordered: false, tasks }]}
      empty={empty[visibility]}
      visibility={{ value: visibility, choose: (visibility) => go({ ...place, visibility }) }}
      onEditing={setEditedTaskId}
    />
  );
}
