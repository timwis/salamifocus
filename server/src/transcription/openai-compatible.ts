import { readFile } from 'node:fs/promises';
import { adtsToMp4 } from './mp4.ts';
import type { Recording, Transcriber } from './transcriber.ts';

export interface OpenAiCompatibleOptions {
  /** Where the API is, ending in its version, such as https://api.openai.com/v1. */
  url: string;
  model: string;
  /** Sent as a bearer token. Self-hosted services may need none. */
  apiKey: string | null;
  timeoutMs?: number;
}

/**
 * Transcribes through the `/audio/transcriptions` endpoint that OpenAI defines and other hosted and self-hosted
 * services (such as speaches) copy, so changing provider is a matter of configuration. The audio is sent as MP4,
 * which they all accept, in English, with the vocabulary as the prompt.
 */
export function openAiCompatibleTranscriber({ url, model, apiKey, timeoutMs = 5 * 60_000 }: OpenAiCompatibleOptions): Transcriber {
  const endpoint = new URL('audio/transcriptions', url.endsWith('/') ? url : `${url}/`);
  return {
    async transcribe(recording: Recording, vocabulary: string): Promise<string> {
      if (recording.type !== 'audio/aac') throw new Error(`Recordings of type ${recording.type} cannot be transcribed.`);
      const form = new FormData();
      form.set('file', new Blob([adtsToMp4(await readFile(recording.path))], { type: 'audio/mp4' }), `${recording.captureId}.m4a`);
      form.set('model', model);
      form.set('response_format', 'json');
      // OpenAI's gpt-transcribe models take a list of languages and refuse both fields together; the rest take one.
      if (model.startsWith('gpt-transcribe')) form.append('languages[]', 'en');
      else form.set('language', 'en');
      if (vocabulary) form.set('prompt', vocabulary);

      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
          body: form,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if ((error as Error).name === 'TimeoutError') throw new Error('The transcription service took too long to answer.');
        const cause = (error as { cause?: { code?: string; message?: string } }).cause;
        throw new Error(`Could not reach the transcription service (${cause?.code ?? cause?.message ?? (error as Error).message}).`);
      }
      if (!response.ok) throw new Error(`The transcription service answered ${response.status}: ${await problem(response)}`);
      const body = (await response.json().catch(() => null)) as { text?: unknown } | null;
      if (typeof body?.text !== 'string') throw new Error('The transcription service answered without a transcript.');
      return body.text;
    },
  };
}

/** What a failed response says went wrong, in OpenAI's error format or as plain text. */
async function problem(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  let message = text;
  try {
    const parsed = JSON.parse(text);
    message = parsed?.error?.message ?? parsed?.error ?? parsed?.detail ?? text;
  } catch {}
  return (typeof message === 'string' ? message : JSON.stringify(message)).trim().slice(0, 300).toWellFormed() || response.statusText;
}
