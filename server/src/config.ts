import { resolve } from 'node:path';

export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  ownerPasswordHash: string;
  /** Where the app server reaches the PowerSync service, for proxying client sync traffic. */
  powersyncUrl: string;
  powersyncAudience: string;
  signingKeyPem: string | null;
  signingKeyFile: string;
  /** The built web client, served at the root when set. */
  webRoot: string | null;
  /** Where voice capture recordings are kept. Back it up along with the database. */
  recordingsDir: string;
  /** An OpenAI-compatible speech-to-text service. Voice captures are not transcribed without one. */
  transcription: { url: string; model: string; apiKey: string | null; retryDelaysMs: number[] | undefined } | null;
  production: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} must be set.`);
    return value;
  };
  return {
    port: Number(env.PORT ?? 3100),
    host: env.HOST ?? '127.0.0.1',
    databaseUrl: required('DATABASE_URL'),
    ownerPasswordHash: required('OWNER_PASSWORD_HASH'),
    powersyncUrl: env.POWERSYNC_URL ?? 'http://127.0.0.1:8080',
    powersyncAudience: env.POWERSYNC_AUDIENCE ?? 'powersync',
    signingKeyPem: env.SIGNING_KEY ?? null,
    signingKeyFile: resolve(env.SIGNING_KEY_FILE ?? new URL('../../.data/signing-key.pem', import.meta.url).pathname),
    webRoot: env.WEB_ROOT ? resolve(env.WEB_ROOT) : null,
    recordingsDir: resolve(env.RECORDINGS_DIR ?? new URL('../../.data/recordings', import.meta.url).pathname),
    transcription: env.TRANSCRIPTION_URL
      ? {
          url: env.TRANSCRIPTION_URL,
          model: required('TRANSCRIPTION_MODEL'),
          apiKey: env.TRANSCRIPTION_API_KEY || null,
          retryDelaysMs: env.TRANSCRIPTION_RETRY_SECONDS ? seconds('TRANSCRIPTION_RETRY_SECONDS', env.TRANSCRIPTION_RETRY_SECONDS) : undefined,
        }
      : null,
    production: env.NODE_ENV === 'production',
  };
}

/** A comma-separated list of durations in seconds, in milliseconds. */
function seconds(name: string, value: string): number[] {
  const list = value.split(',').map((part) => Number(part.trim()) * 1000);
  if (list.some((ms) => !Number.isFinite(ms) || ms < 0)) throw new Error(`${name} must be a comma-separated list of seconds.`);
  return list;
}
