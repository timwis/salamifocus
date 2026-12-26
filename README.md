# salamifocus

A personal GTD application: a native Android client for capture and for lists of tasks by context, a desktop web client for processing, local-first storage on both, and a Postgres server they sync through. See [ADR 0001](docs/adr/0001-sync-stack.md) for the stack, [ADR 0003](docs/adr/0003-operations-and-history.md) for how changes are written, [ADR 0008](docs/adr/0008-cross-device-conflicts.md) for what happens when devices disagree, and [ADR 0004](docs/adr/0004-hosting-and-deployment.md) for hosting and backups.

## Layout

| Path | What it is |
|---|---|
| `domain/` | Task rules shared by the server and the web client (TypeScript) |
| `server/` | Node.js app server: sign-in, sync credentials, the write path that applies client operations, the application's operations and queries, the store of voice capture recordings and their transcription, and the import from OmniFocus |
| `web/` | Desktop web client (React, Vite, PowerSync web SDK) |
| `android/` | Android client (Kotlin, Jetpack Compose, PowerSync Kotlin SDK) |
| `e2e/` | End-to-end tests that drive the real web client in Chromium against the real stack |
| `fixtures/` | Client-neutral behaviour examples (records, clock, expected availability and perspective contents) that every client's tests run |
| `infra/` | Postgres initialisation for `compose.yaml`, and PowerSync's configuration and sync rules (also built into the deployed PowerSync image) |
| `deploy/` | The deployed stack's Compose file, example environment, and reverse proxy and backup snippets |

## Running locally

Needs Node 24, pnpm 10 and Docker (`mise install` sets up Node, pnpm and the JDK).

```sh
cp .env.example .env          # development password: salami
pnpm install
pnpm dev:infra                # Postgres on :54329, PowerSync on :8080
pnpm dev:server               # app server on :3100
pnpm dev:web                  # web client on http://127.0.0.1:5173
```

The web client talks only to the app server, which proxies sync traffic to PowerSync under `/powersync`. It is driven from the keyboard; see [docs/keyboard.md](docs/keyboard.md) for the bindings.

After pulling changes that touch `infra/powersync/sync-config.yaml`, restart PowerSync (`docker compose restart powersync`) so it syncs the new tables.

For Android, open `android/` in Android Studio, or run `./gradlew installDebug` with an emulator running (needs JDK 17 and `ANDROID_HOME`). The debug build signs in to `http://10.0.2.2:3100` by default, which is the development machine as seen from the emulator; override it with `-Psalamifocus.serverUrl=…` or on the sign-in screen. Debug builds allow plain HTTP; release builds require HTTPS and have no default address (see [docs/deploy.md](docs/deploy.md#installing-the-android-app)).

Recordings uploaded from the phone are kept in `.data/recordings`; set `RECORDINGS_DIR` to keep them elsewhere. They are transcribed only when `TRANSCRIPTION_URL` and `TRANSCRIPTION_MODEL` are set (see `.env.example` and [docs/deploy.md](docs/deploy.md#transcription)).

To use a different password, put the output of `pnpm --filter @salamifocus/server hash-password` in `OWNER_PASSWORD_HASH`.

## Deploying

CI publishes the app server image (which includes the built web client) and a PowerSync image to GHCR from `main`. [docs/deploy.md](docs/deploy.md) covers deploying, updating, backups and restoring.

To try the production web client locally, build it with `pnpm --filter @salamifocus/web build` and run `WEB_ROOT=../web/dist pnpm dev:server` (the path is relative to `server/`). It is then served at http://127.0.0.1:3100.

## Importing from OmniFocus

[docs/import-omnifocus.md](docs/import-omnifocus.md) covers exporting from OmniFocus and importing the unfinished work.

## Tests

```sh
pnpm dev:infra
pnpm test
```

The one test against the real transcription provider is skipped unless `TRANSCRIPTION_API_KEY` is set: run it with `TRANSCRIPTION_API_KEY=op://<vault>/<item>/<field> op run -- pnpm test`.

The server tests create a throwaway database per test file on the Postgres from `compose.yaml` (`TEST_DATABASE_URL`) and drive the application's public operations and queries, or its HTTP endpoints as a client would. The server tests and both clients' end-to-end tests also run the examples in `fixtures/`, so the clients are held to the same expected behaviour.

The end-to-end tests drive the real clients. Each run starts its own throwaway stack (a Compose project per checkout, `salamifocus-e2e-<checkout directory>`, from `compose.e2e.yaml`) with an in-memory Postgres, its own PowerSync and its own app server, all on free ports picked at the start of the run (`e2e/support/ports.ts`). It removes the stack afterwards, so development data is never touched, and runs in different checkouts don't get in each other's way. Docker must be running; the development stack need not be.

```sh
pnpm test:e2e:web       # web client in Chromium; extra arguments go to Playwright
pnpm test:e2e:android   # Android app on the running emulator; needs JDK 17
```

If a phone is also plugged in, set `ANDROID_SERIAL=emulator-5554` (see `adb devices`). Otherwise the Android run targets the phone too, where it can replace or remove the installed app, along with anything not yet uploaded and every recording.

A simulated other client uploads through the real sync endpoint. A small proxy (`e2e/support/network-switch.ts`) stands between each client and the server so the tests can take that client offline.
