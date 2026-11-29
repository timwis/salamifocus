import { useId, type FocusEvent } from 'react';
import type { Question } from './lifecycle.ts';

/** The prompt's first button, which focus goes to. */
export const PROMPT = 'prompt';

/**
 * Asks a question beside what it is about. A question with no choices is just told, with OK to put it away.
 * Moving focus elsewhere puts it away too.
 */
export function Prompt({
  question,
  onAnswer,
  onLeave,
}: {
  question: Question;
  onAnswer: (run: Question['choices'][number]['run'] | null) => void;
  onLeave: () => void;
}) {
  const id = useId();
  const { message, choices } = question;
  return (
    <div
      role="alertdialog"
      aria-labelledby={id}
      className="prompt"
      // Roving focus moves into it once, then leaves Tab between its buttons alone.
      data-holds-focus
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        // A key still held from asking must not answer: a repeat of Enter clicks, and so does releasing a repeated Space.
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) return event.preventDefault();
        if (event.key === 'Escape') onAnswer(null);
      }}
      onBlur={(event: FocusEvent) => {
        const next = event.relatedTarget as Node | null;
        if (next && !event.currentTarget.contains(next)) onLeave();
      }}
    >
      <span id={id}>{message}</span>
      {choices.map((choice, index) => (
        <button key={choice.label} type="button" data-key={index === 0 ? PROMPT : undefined} onClick={() => onAnswer(choice.run)}>
          {choice.label}
        </button>
      ))}
      <button type="button" data-key={choices.length === 0 ? PROMPT : undefined} onClick={() => onAnswer(null)}>
        {choices.length === 0 ? 'OK' : 'Cancel'}
      </button>
    </div>
  );
}
