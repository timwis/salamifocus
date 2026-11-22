import { describeDate, RepeatMode, upcomingOccurrences, type RepeatingDates } from '@salamifocus/domain';
import { useId, type KeyboardEvent, type Ref } from 'react';

const choices: { mode: RepeatMode | null; name: string; description: string }[] = [
  { mode: null, name: 'Doesn’t repeat', description: 'Completing it is the end of it' },
  { mode: RepeatMode.fixed, name: 'Monthly on schedule', description: 'Next on the same day of the month, however late this one is done' },
  { mode: RepeatMode.afterCompletion, name: 'Monthly after completion', description: 'Next a month after the day this one is done' },
];

/** What a repeating task's row says about how it repeats. */
export const repeatLabel: Record<RepeatMode, string> = {
  [RepeatMode.fixed]: 'Repeats monthly',
  [RepeatMode.afterCompletion]: 'Repeats monthly after completion',
};

/**
 * Where a repeating task goes next if it is completed now: the next three dates on a fixed schedule, or the next
 * one after completion, which depends on the day it is done.
 */
export function repeatPreview(task: RepeatingDates, now: Date): string {
  const kind = task.dueAt === null ? 'defer' : 'due';
  const [next, ...later] = upcomingOccurrences(task, now.toISOString(), 3).map((o) =>
    describeDate((kind === 'due' ? o.dueAt : o.deferUntil)!, kind, now),
  );
  const label = kind === 'due' ? 'due' : 'deferred until';
  if (task.repeatMode === RepeatMode.afterCompletion) return `Done today, next ${label} ${next}`;
  return `Next ${label} ${next}, then ${later.join(', ')}`;
}

/**
 * Chooses whether a task repeats each month, and how. One stop in the editor's Tab order: the arrow keys move
 * between the choices, and `preview` says where the task goes next. Keys go to the editor through `onKeyDown`.
 */
export function RepeatField({
  value,
  preview,
  onChange,
  onKeyDown,
  inputRef,
}: {
  value: RepeatMode | null;
  preview: string | null;
  onChange: (mode: RepeatMode | null) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  inputRef: Ref<HTMLDivElement>;
}) {
  const id = useId();
  const choiceId = (mode: RepeatMode | null) => `${id}-${mode ?? 'none'}`;
  const index = choices.findIndex((c) => c.mode === value);
  const current = choices[index]!;

  function onFieldKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined) return onKeyDown(event);
    event.preventDefault();
    event.stopPropagation();
    onChange(choices[(index + step + choices.length) % choices.length]!.mode);
  }

  return (
    <div className="repeat">
      <div
        ref={inputRef}
        role="radiogroup"
        aria-label="Repeat"
        aria-activedescendant={choiceId(current.mode)}
        aria-describedby={preview ? `${id}-preview` : undefined}
        tabIndex={-1}
        className="repeat-field"
        onKeyDown={onFieldKeyDown}
      >
        {choices.map((choice) => (
          <button
            key={choice.mode ?? 'none'}
            id={choiceId(choice.mode)}
            type="button"
            role="radio"
            tabIndex={-1}
            aria-checked={choice.mode === value}
            title={choice.description}
            onClick={() => onChange(choice.mode)}
          >
            {choice.name}
          </button>
        ))}
      </div>
      {preview && (
        <span id={`${id}-preview`} className="resolved" aria-live="polite">
          {preview}
        </span>
      )}
    </div>
  );
}
