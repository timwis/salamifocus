import { useQuery } from '@powersync/react';
import { normaliseNote, normaliseTitle, titleFromCapture, titleProblem, type RepeatMode } from '@salamifocus/domain';
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { useFolders, useProjects } from '../projects/data.tsx';
import type { Tags } from '../tags/data.tsx';
import { stopPlayback, transcriptState, useRecordingUrl, voiceRecordingColumns, voiceRecordingFrom, voiceRecordingJoins, type VoiceRecording, type VoiceRecordingRow } from '../recordings.ts';
import { createProjectForTask, deferTask, editTaskNote, moveTask, renameTask, setTaskDue, setTaskRepeat, tagTask, untagTask } from '../writes.ts';
import { DateField, useDateFields } from './DateField.tsx';
import { ProjectField, type NewProject } from './ProjectField.tsx';
import { RepeatField, repeatPreview } from './RepeatField.tsx';
import { TagsField } from './TagsField.tsx';

export interface EditableTask {
  id: string;
  title: string;
  note: string | null;
  projectId: string | null;
  tagIds: readonly string[];
  deferUntil?: string | null;
  dueAt?: string | null;
  repeatMode?: RepeatMode | null;
  repeatTimeZone?: string | null;
  repeatDay?: number | null;
}

type DateFieldName = 'defer' | 'due';

export type Field = 'title' | 'project' | 'tags' | DateFieldName | 'repeat' | 'note';

const fieldOrder: Field[] = ['title', 'project', 'tags', 'defer', 'due', 'repeat', 'note'];

const dateFields: Record<DateFieldName, { label: string; placeholder: string; write: (taskId: string, value: string | null) => Promise<void> }> = {
  defer: { label: 'Defer until', placeholder: 'Defer', write: deferTask },
  due: { label: 'Due', placeholder: 'Due', write: setTaskDue },
};

// Written on closing rather than on leaving the field: either can take the task, and this editor, out of the
// outline (out of the Inbox once it has both, or out of the selected project or tag).
const savedOnClose = new Set<Field>(['project', 'tags']);

/**
 * Edits a task in place. Each field's change is kept when the user leaves it
 * (the title, dates, repeat and note are saved then, the project and tags on closing), so
 * Tab moves on with the change kept, and Escape abandons only the field being
 * edited. Leaving the editor (Enter in the title or an empty project or tags
 * field, Cmd/Ctrl+Enter in the note, or focus moving elsewhere) closes it.
 */
export function TaskEditor({
  task,
  tags,
  startIn = 'title',
  onClose,
  onHistory,
}: {
  task: EditableTask;
  tags: Tags;
  startIn?: Field;
  onClose: () => void;
  onHistory: () => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [note, setNote] = useState(task.note ?? '');
  const [projectId, setProjectId] = useState(task.projectId);
  const [newProject, setNewProject] = useState<NewProject | null>(null);
  const [tagIds, setTagIds] = useState<string[]>([...task.tagIds]);
  const [repeatMode, setRepeatMode] = useState(task.repeatMode ?? null);
  const dates = useDateFields({ defer: task.deferUntil ?? null, due: task.dueAt ?? null }, (field, value) => void dateFields[field].write(task.id, value));
  const [problem, setProblem] = useState<string | null>(null);
  const projects = useProjects();
  const folders = useFolders();
  const { data: captures } = useQuery<VoiceRecordingRow & { text: string | null; recording_type: string | null }>(
    `SELECT c.text, c.recording_type, ${voiceRecordingColumns} FROM captures c ${voiceRecordingJoins} WHERE c.task_id = ?`,
    [task.id],
  );
  // Once the task has been reworded, the words it was captured with are still there to look back at.
  // A voice capture's recording can be heard, alongside what it was heard to say.
  const captured = captures[0]?.text ?? undefined;
  const spoken = captures[0]?.recording_type ? voiceRecordingFrom(captures[0]) : null;
  const reworded = captured !== undefined && titleFromCapture(captured) !== normaliseTitle(title);
  const container = useRef<HTMLDivElement>(null);
  const fields = {
    title: useRef<HTMLInputElement>(null),
    project: useRef<HTMLInputElement>(null),
    tags: useRef<HTMLInputElement>(null),
    defer: useRef<HTMLInputElement>(null),
    due: useRef<HTMLInputElement>(null),
    repeat: useRef<HTMLDivElement>(null),
    note: useRef<HTMLTextAreaElement>(null),
  };
  // What is typed, and what has been saved, without waiting for a re-render.
  const typed = useRef({
    title: task.title,
    note: task.note ?? '',
    projectId: task.projectId,
    newProject: null as NewProject | null,
    tags: [...task.tagIds],
    repeatMode: task.repeatMode ?? null,
  });
  const saved = useRef({
    title: task.title,
    note: normaliseNote(task.note ?? ''),
    projectId: task.projectId,
    tags: [...task.tagIds],
    repeatMode: task.repeatMode ?? null,
  });
  const closed = useRef(false);

  useLayoutEffect(() => fields[startIn].current?.focus(), []);

  // If the editor goes away without closing (its task vanished in a sync, or another task's editor replaced it), keep what was typed.
  useEffect(
    () => () => {
      if (!closed.current) fieldOrder.forEach(save);
    },
    // save reads refs only, so the first render's copy stays correct.
    [],
  );

  function save(field: Field) {
    if (field === 'title') {
      if (titleProblem(typed.current.title)) return;
      const next = normaliseTitle(typed.current.title);
      if (next === saved.current.title) return;
      saved.current.title = next;
      void renameTask(task.id, next);
    } else if (field === 'note') {
      const next = normaliseNote(typed.current.note);
      if (next === saved.current.note) return;
      saved.current.note = next;
      void editTaskNote(task.id, next);
    } else if (field === 'defer' || field === 'due') {
      dates.save(field);
    } else if (field === 'repeat') {
      const next = typed.current.repeatMode;
      if (next === saved.current.repeatMode) return;
      saved.current.repeatMode = next;
      void setTaskRepeat(task.id, next);
    } else if (field === 'project') {
      const next = typed.current.projectId;
      if (next === saved.current.projectId) return;
      saved.current.projectId = next;
      const created = typed.current.newProject;
      void (created && created.id === next ? createProjectForTask(task.id, created) : moveTask(task.id, next));
    } else {
      const before = new Set(saved.current.tags);
      const after = new Set(typed.current.tags);
      saved.current.tags = [...typed.current.tags];
      for (const id of after) if (!before.has(id)) void tagTask(task.id, id);
      for (const id of before) if (!after.has(id)) void untagTask(task.id, id);
    }
  }

  function close(abandon?: Field) {
    if (closed.current) return;
    closed.current = true;
    for (const field of fieldOrder) if (field !== abandon) save(field);
    onClose();
  }

  /** Common keys for every field: Tab and Shift+Tab move between fields (wrapping round), Escape abandons this one. */
  function onFieldKeyDown(field: Field, event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === 'Escape') return close(field);
    if (event.key === 'Tab') {
      event.preventDefault();
      if (!savedOnClose.has(field)) save(field);
      const next = fieldOrder[(fieldOrder.indexOf(field) + (event.shiftKey ? -1 : 1) + fieldOrder.length) % fieldOrder.length]!;
      fields[next].current?.focus();
    }
  }

  function onTitleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === 'Tab') {
      // A blank title is refused on Tab as it is on Enter, rather than being quietly dropped later.
      const reason = titleProblem(typed.current.title);
      if (reason) {
        event.stopPropagation();
        event.preventDefault();
        return setProblem(reason);
      }
      if (event.key === 'Enter') return event.stopPropagation(), close();
    }
    onFieldKeyDown('title', event);
  }

  function onDateKeyDown(field: DateFieldName, event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === 'Tab') {
      // The field already says it is not a date; leaving it waits until it is one, or is emptied or abandoned.
      if (dates.invalid(field)) {
        event.stopPropagation();
        return event.preventDefault();
      }
      if (event.key === 'Enter') return event.stopPropagation(), close();
    }
    onFieldKeyDown(field, event);
  }

  function onChipsKeyDown(field: 'project' | 'tags', event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') return close();
    onFieldKeyDown(field, event);
  }

  function onRepeatKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter') return event.stopPropagation(), close();
    onFieldKeyDown('repeat', event);
  }

  function onNoteKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) return close();
    onFieldKeyDown('note', event);
  }

  function onBlur(event: FocusEvent) {
    const next = event.relatedTarget as Node | null;
    if (next && container.current?.contains(next)) return;
    close();
  }

  // A rule just chosen is counted in this device's time zone, as setTaskRepeat records it.
  const repeatTimeZone =
    repeatMode === task.repeatMode && task.repeatTimeZone ? task.repeatTimeZone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const preview =
    repeatMode &&
    repeatPreview(
      { repeatMode, repeatTimeZone, repeatDay: task.repeatDay ?? null, deferUntil: dates.value('defer'), dueAt: dates.value('due') },
      new Date(),
    );

  return (
    <div className="task-editor" data-holds-focus ref={container} onBlur={onBlur} onClick={(event) => event.stopPropagation()}>
      <span className="editor">
        <input
          ref={fields.title}
          aria-label="Title"
          value={title}
          onChange={(e) => {
            typed.current.title = e.target.value;
            setTitle(e.target.value);
            setProblem(null);
          }}
          onKeyDown={onTitleKeyDown}
        />
        {problem && <span role="alert">{problem}</span>}
      </span>
      <ProjectField
        projects={projects}
        folders={folders}
        value={projectId}
        newProject={newProject}
        inputRef={fields.project}
        onChange={(id, created) => {
          typed.current.projectId = id;
          typed.current.newProject = created ?? null;
          setNewProject(created ?? null);
          setProjectId(id);
        }}
        onKeyDown={(event) => onChipsKeyDown('project', event)}
      />
      <TagsField
        tags={tags}
        value={tagIds}
        inputRef={fields.tags}
        onChange={(ids) => {
          typed.current.tags = ids;
          setTagIds(ids);
        }}
        onKeyDown={(event) => onChipsKeyDown('tags', event)}
      />
      <span className="date-fields">
        {(Object.keys(dateFields) as DateFieldName[]).map((field) => (
          <DateField
            key={field}
            kind={field}
            label={dateFields[field].label}
            placeholder={dateFields[field].placeholder}
            text={dates.text[field]}
            initialText={dates.shownText(field)}
            inputRef={fields[field]}
            onChange={(text) => dates.change(field, text)}
            onKeyDown={(event) => onDateKeyDown(field, event)}
          />
        ))}
      </span>
      <RepeatField
        value={repeatMode}
        preview={preview}
        inputRef={fields.repeat}
        onChange={(mode) => {
          typed.current.repeatMode = mode;
          setRepeatMode(mode);
        }}
        onKeyDown={onRepeatKeyDown}
      />
      <textarea
        ref={fields.note}
        aria-label="Note"
        placeholder="Add note"
        className="note-field"
        rows={Math.max(1, note.split('\n').length)}
        value={note}
        onChange={(e) => {
          typed.current.note = e.target.value;
          setNote(e.target.value);
        }}
        onKeyDown={onNoteKeyDown}
      />
      {reworded && (
        <p className="captured-as">
          Captured as “{captured}”
        </p>
      )}
      {spoken && <CapturedByVoice recording={spoken} title={title} />}
      {/* The mouse equivalent of H on the row, which types an H here. */}
      <button
        type="button"
        className="history-button"
        tabIndex={-1}
        title="History (H on the row)"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          close();
          onHistory();
        }}
      >
        History
      </button>
    </div>
  );
}

/** A voice capture's recording, and what was said unless `title` already says it. */
export function CapturedByVoice({ recording, title = '' }: { recording: VoiceRecording; title?: string }) {
  const { url, failed } = useRecordingUrl(recording.arrived ? recording.captureId : null);
  if (!recording.arrived) return <p className="captured-as">Captured by voice. The recording has not been uploaded from the phone yet.</p>;
  return (
    <>
      {failed ? (
        <p className="captured-as">Captured by voice. Could not load the recording.</p>
      ) : (
        <p className="captured-as captured-by-voice">
          Captured by voice
          {/* Only one recording plays at a time, so this one stops any playing from a row. Its keys (Space pauses it) are
              its own, not the outline's. */}
          {url && <audio controls src={url} aria-label="Recording" onPlay={stopPlayback} onKeyDown={(event) => event.stopPropagation()} />}
        </p>
      )}
      <Transcript recording={recording} title={title} />
    </>
  );
}

function Transcript({ recording, title }: { recording: VoiceRecording; title: string }) {
  const state = transcriptState(recording, title);
  switch (state?.kind) {
    case 'waiting':
      return <p className="captured-as">Waiting for the transcript.</p>;
    case 'failed':
      return <p className="captured-as">Transcription failed, and will be tried again: {state.reason}</p>;
    case 'silent':
      return <p className="captured-as">No words were heard in the recording.</p>;
    case 'reworded':
      return <p className="captured-as">Heard as “{state.transcript}”</p>;
    default:
      return null;
  }
}
