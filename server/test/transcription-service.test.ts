import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { adtsToMp4 } from '../src/transcription/mp4.ts';
import { openAiCompatibleTranscriber } from '../src/transcription/openai-compatible.ts';

// About four seconds of synthetic speech, recorded the way the phone records: AAC in ADTS frames, mono, 44.1 kHz.
const speechPath = new URL('fixtures/speech.aac', import.meta.url).pathname;
const speech = new Uint8Array(await readFile(speechPath));
const recording = { captureId: '0b6f1e0e-4d7a-4c33-9d1e-2f4b8a1c5e77', type: 'audio/aac', path: speechPath };

/** The boxes at the top level of an MP4 file, or inside a box's contents. */
function boxes(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = new Map<string, Uint8Array>();
  for (let offset = 0; offset < bytes.length; ) {
    const size = view.getUint32(offset);
    found.set(String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)), bytes.subarray(offset + 8, offset + size));
    offset += size;
  }
  return found;
}

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('putting the phone\'s recordings in MP4', () => {
  it('keeps every frame, without re-encoding, and says how long the audio lasts', () => {
    const mp4 = adtsToMp4(speech);
    const top = boxes(mp4);
    assert.deepEqual([...top.keys()], ['ftyp', 'moov', 'mdat']);
    const mdhd = boxes(boxes(boxes(top.get('moov')!).get('trak')!).get('mdia')!).get('mdhd')!;
    const view = new DataView(mdhd.buffer, mdhd.byteOffset);
    const seconds = view.getUint32(16) / view.getUint32(12);
    assert.ok(seconds > 3.5 && seconds < 4, `lasts ${seconds}s`);
    // Each 7-byte ADTS header is dropped; the audio itself is unchanged.
    const frames = (speech.length - top.get('mdat')!.length) / 7;
    assert.ok(Number.isInteger(frames) && frames > 150, `${frames} frames`);
  });

  it('leaves out a last frame cut off part way, as when recording was interrupted', () => {
    const whole = boxes(adtsToMp4(speech)).get('mdat')!.length;
    const cut = boxes(adtsToMp4(speech.subarray(0, speech.length - 50))).get('mdat')!.length;
    assert.ok(cut < whole - 50 && cut > whole - 1_000);
  });

  it('wraps a recording of hours', () => {
    // The first frame, repeated: about 70 minutes at the phone's 43 frames a second.
    const length = ((speech[3]! & 0x03) << 11) | (speech[4]! << 3) | (speech[5]! >> 5);
    const frame = speech.subarray(0, length);
    const long = new Uint8Array(frame.length * 180_000);
    for (let i = 0; i < 180_000; i++) long.set(frame, i * frame.length);
    assert.equal(boxes(adtsToMp4(long)).get('mdat')!.length, (frame.length - 7) * 180_000);
  });

  it('refuses something that is not AAC', () => {
    assert.throws(() => adtsToMp4(new TextEncoder().encode('not audio')), /no AAC audio/);
  });

  it('plays as the same audio', { skip: !hasFfmpeg && 'needs ffmpeg' }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'salamifocus-mp4-'));
    await writeFile(join(dir, 'speech.m4a'), adtsToMp4(speech));
    const decode = (path: string) => execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-f', 's16le', '-']);
    assert.ok(decode(speechPath).equals(decode(join(dir, 'speech.m4a'))));
  });
});

describe('an OpenAI-compatible transcription service', () => {
  let server: Server;
  let url: string;
  const requests: { path: string; headers: IncomingMessage['headers']; form: FormData }[] = [];
  let reply: () => { status: number; body: unknown } = () => ({ status: 200, body: { text: 'Book the Zanzibar ferry.' } });

  before(async () => {
    server = createServer(async (req, res) => {
      const form = await new Request('http://service', { method: 'POST', headers: req.headers as HeadersInit, body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } as RequestInit).formData();
      requests.push({ path: req.url!, headers: req.headers, form });
      const { status, body } = reply();
      res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  it('sends the recording as MP4, in English, with the vocabulary as the prompt', async () => {
    const transcriber = openAiCompatibleTranscriber({ url, model: 'whisper-1', apiKey: 'test-key' });
    assert.equal(await transcriber.transcribe(recording, 'Zanzibar, Halloway'), 'Book the Zanzibar ferry.');
    const { path, headers, form } = requests.at(-1)!;
    assert.equal(path, '/v1/audio/transcriptions');
    assert.equal(headers.authorization, 'Bearer test-key');
    assert.equal(form.get('model'), 'whisper-1');
    assert.equal(form.get('language'), 'en');
    assert.equal(form.get('languages[]'), null);
    assert.equal(form.get('prompt'), 'Zanzibar, Halloway');
    assert.equal(form.get('response_format'), 'json');
    const file = form.get('file') as File;
    assert.equal(file.name, `${recording.captureId}.m4a`);
    assert.equal(file.type, 'audio/mp4');
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), adtsToMp4(speech));
  });

  it('names the language as gpt-transcribe expects, and sends no key or empty prompt when there is none', async () => {
    const transcriber = openAiCompatibleTranscriber({ url: `${url}/`, model: 'gpt-transcribe', apiKey: null });
    await transcriber.transcribe(recording, '');
    const { path, headers, form } = requests.at(-1)!;
    assert.equal(path, '/v1/audio/transcriptions');
    assert.equal(headers.authorization, undefined);
    assert.deepEqual(form.getAll('languages[]'), ['en']);
    assert.equal(form.get('language'), null);
    assert.equal(form.get('prompt'), null);
  });

  it('says why the service refused', async () => {
    const transcriber = openAiCompatibleTranscriber({ url, model: 'whisper-1', apiKey: 'wrong' });
    reply = () => ({ status: 401, body: { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error' } } });
    await assert.rejects(transcriber.transcribe(recording, ''), { message: 'The transcription service answered 401: Incorrect API key provided.' });
    reply = () => ({ status: 400, body: { error: { message: `${'a'.repeat(299)}😀 and more` } } });
    await assert.rejects(transcriber.transcribe(recording, ''), { message: `The transcription service answered 400: ${'a'.repeat(299)}\uFFFD` });
    reply = () => ({ status: 502, body: 'Bad gateway' });
    await assert.rejects(transcriber.transcribe(recording, ''), { message: 'The transcription service answered 502: Bad gateway' });
    reply = () => ({ status: 200, body: { words: [] } });
    await assert.rejects(transcriber.transcribe(recording, ''), /without a transcript/);
  });

  it('says when the service cannot be reached or takes too long', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    await assert.rejects(
      openAiCompatibleTranscriber({ url: `http://127.0.0.1:${port}/v1`, model: 'whisper-1', apiKey: null }).transcribe(recording, ''),
      /Could not reach the transcription service \(ECONNREFUSED\)/,
    );
    const hanging = createServer(() => {});
    await new Promise<void>((resolve) => hanging.listen(0, '127.0.0.1', resolve));
    try {
      const slow = openAiCompatibleTranscriber({ url: `http://127.0.0.1:${(hanging.address() as AddressInfo).port}/v1`, model: 'whisper-1', apiKey: null, timeoutMs: 100 });
      await assert.rejects(slow.transcribe(recording, ''), /took too long/);
    } finally {
      hanging.closeAllConnections();
      hanging.close();
    }
  });
});

// The one check against the real provider. It needs the key, so it runs only when one is given, for example:
//   TRANSCRIPTION_API_KEY=op://<vault>/<item>/<field> op run -- pnpm --filter @salamifocus/server test
const apiKey = process.env.TRANSCRIPTION_API_KEY;
describe('the real transcription provider', { skip: !apiKey && 'set TRANSCRIPTION_API_KEY to run it' }, () => {
  it('transcribes a phone recording, spelling the vocabulary', async () => {
    const transcriber = openAiCompatibleTranscriber({
      url: process.env.TRANSCRIPTION_URL || 'https://api.openai.com/v1',
      model: process.env.TRANSCRIPTION_MODEL || 'gpt-transcribe',
      apiKey: apiKey!,
    });
    const text = await transcriber.transcribe(recording, 'Zanzibar, Halloway');
    console.log(`Transcript: ${text}`);
    const words = text.toLowerCase().replace(/[^a-z ]/g, ' ');
    for (const word of ['book', 'zanzibar', 'ferry', 'halloway', 'invoice']) assert.match(words, new RegExp(`\\b${word}\\b`));
  });
});
