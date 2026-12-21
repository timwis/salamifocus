import { serve } from '@hono/node-server';
import { createApplication } from './application/index.ts';
import { createSigner, loadSigningKey } from './auth/signing.ts';
import { loadConfig } from './config.ts';
import { connect, migrate } from './db.ts';
import { createHttpApp, owner } from './http/app.ts';
import { recordStoredRecordings } from './recordings/recover.ts';
import { RecordingStore } from './recordings/store.ts';
import { openAiCompatibleTranscriber } from './transcription/openai-compatible.ts';
import { TranscriptionWorker } from './transcription/worker.ts';

const config = loadConfig();
const sql = connect(config.databaseUrl);
const applied = await migrate(sql);
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

const recordings = new RecordingStore(config.recordingsDir);
await recordings.prepare();

const signer = await createSigner(await loadSigningKey(config), config.powersyncAudience);
const application = createApplication({ sql });
const recovered = await recordStoredRecordings(application, recordings, owner).catch((error: unknown) => {
  console.error('Could not record the stored recordings the database has no record of:', error);
  return 0;
});
if (recovered) console.log(`Recorded ${recovered} stored recording(s) the database had no record of.`);

const transcription = config.transcription
  ? new TranscriptionWorker({ application, store: recordings, transcriber: openAiCompatibleTranscriber(config.transcription), owner, retryDelaysMs: config.transcription.retryDelaysMs })
  : null;
if (transcription) transcription.start();
else console.log('Voice captures will not be transcribed, because TRANSCRIPTION_URL is not set.');

const http = createHttpApp({
  application,
  sql,
  signer,
  ownerPasswordHash: config.ownerPasswordHash,
  powersyncUrl: config.powersyncUrl,
  recordings,
  recordingReceived: () => transcription?.wake(),
  webRoot: config.webRoot,
});

const server = serve({ fetch: http.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`salamifocus server listening on http://${info.address}:${info.port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close();
    void (transcription?.stop() ?? Promise.resolve())
      .then(() => sql.end({ timeout: 5 }))
      .then(() => process.exit(0));
  });
}
