import { createServer, type Server } from 'node:http';
import { Readable } from 'node:stream';
import { ports } from './env.ts';

/** What the stand-in service hears in one capture's recording: words, perhaps after a while, or a refusal. */
export type TranscriptionAnswer = { text: string; delayMs?: number } | { status: number; error: string };

/**
 * A stand-in for the speech-to-text service the app server transcribes through, on its OpenAI-compatible endpoint.
 * The server names each recording's file after its capture, so a test decides what each capture's recording is
 * heard to say (answerTranscription). A recording nobody decided for is heard to say nothing, which leaves its
 * task's title alone.
 */
export function startTranscriptionService(port: number): Promise<Server> {
  const answers = new Map<string, TranscriptionAnswer>();
  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const answering = /^\/answers\/([0-9a-f-]{36})$/.exec(req.url ?? '');
    if (req.method === 'PUT' && answering) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      answers.set(answering[1]!, JSON.parse(Buffer.concat(chunks).toString()));
      return reply(200, {});
    }
    if (req.method === 'POST' && req.url === '/v1/audio/transcriptions') {
      const request = new Request('http://transcription', { method: 'POST', headers: req.headers as HeadersInit, body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } as RequestInit);
      const file = (await request.formData()).get('file');
      const answer = answers.get(file instanceof File ? file.name.replace(/\.m4a$/, '') : '') ?? { text: '' };
      if ('status' in answer) return reply(answer.status, { error: { message: answer.error } });
      if (answer.delayMs) await new Promise((resolve) => setTimeout(resolve, answer.delayMs));
      return reply(200, { text: answer.text });
    }
    reply(404, { error: { message: 'Not found.' } });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

/** Decides what a capture's recording will be heard to say. Call it before the recording is uploaded. */
export async function answerTranscription(captureId: string, answer: TranscriptionAnswer): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${ports.transcription}/answers/${captureId}`, { method: 'PUT', body: JSON.stringify(answer) });
  if (!response.ok) throw new Error(`The stand-in transcription service refused the answer: ${response.status}`);
}
