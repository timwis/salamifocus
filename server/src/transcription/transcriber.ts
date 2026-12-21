/** A recording to transcribe: the server's copy of a voice capture's audio. */
export interface Recording {
  captureId: string;
  type: string;
  path: string;
}

/**
 * Turns speech into text. The server uses an OpenAI-compatible service (openai-compatible.ts); tests put their own
 * in its place to decide what each attempt returns, and when.
 */
export interface Transcriber {
  /** What is said in the recording. `vocabulary` lists names the speaker may use, to help spell them; it may be empty. */
  transcribe(recording: Recording, vocabulary: string): Promise<string>;
}

// whisper-1 reads at most 224 tokens of prompt, and newer models refuse a prompt longer than theirs, so stay well under.
const maxVocabularyLength = 600;

/** The names, in order, as one comma-separated line short enough for any provider, leaving out those that do not fit. */
export function vocabularyPrompt(names: readonly string[]): string {
  let prompt = '';
  for (const name of new Set(names.map((n) => n.replace(/\s+/g, ' ').trim()))) {
    if (!name) continue;
    const next = prompt ? `${prompt}, ${name}` : name;
    if (next.length <= maxVocabularyLength) prompt = next;
  }
  return prompt;
}
