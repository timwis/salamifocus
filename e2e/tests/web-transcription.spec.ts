import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { answerTranscription } from '../support/transcription.ts';
import { run, signIn } from '../support/web.ts';

// Two seconds of a tone, recorded the way the phone records: AAC in ADTS frames. The stand-in transcription service
// hears in it whatever a test says it will.
const audio = new Uint8Array(await readFile(new URL('../support/voice-capture.aac', import.meta.url)));

const inbox = (page: Page) => page.getByRole('list', { name: 'Inbox' });
const row = (page: Page, title: string) =>
  inbox(page).getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) });

async function open(page: Page, title: string) {
  await row(page, title).getByRole('button', { name: title, exact: true }).click();
  await expect(page.getByLabel('Title')).toBeVisible();
}

test('a voice capture takes its transcript as its title, and is heard and read together', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  await signIn(page);
  const placeholder = `Voice capture ${run} transcribed`;
  const heard = `Book the Zanzibar ferry ${run}`;
  const { captureId } = await phone.captureVoice(placeholder);
  await answerTranscription(captureId, { text: heard, delayMs: 2_000 });

  await phone.uploadRecording(captureId, audio);
  // Playable before the words are known.
  await expect(row(page, placeholder).getByText('Waiting for transcript')).toBeVisible();
  await expect(row(page, placeholder).getByRole('button', { name: 'Play recording' })).toBeVisible();

  await expect(row(page, heard).getByRole('button', { name: 'Play recording' })).toBeVisible();
  await expect(row(page, heard).getByText('Waiting for transcript')).toHaveCount(0);
  await expect(row(page, placeholder)).toHaveCount(0);

  // Reworded, the original transcript is still there beside it.
  await open(page, heard);
  await expect(page.getByLabel('Recording', { exact: true })).toBeVisible();
  await expect(page.getByText('Heard as')).toHaveCount(0);
  await page.getByLabel('Title').fill(`Ferry tickets ${run}`);
  await expect(page.getByText(`Heard as “${heard}”`)).toBeVisible();
  await page.getByLabel('Title').press('Enter');
  await expect(row(page, `Ferry tickets ${run}`).getByText(`“${heard}”`)).toBeVisible();
});

test('a title changed before the transcript arrives is kept, with the transcript beside it', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  await signIn(page);
  const heard = `Pay the Halloway invoice ${run}`;
  const { taskId, captureId } = await phone.captureVoice(`Voice capture ${run} renamed`);
  await phone.rename(taskId, `Invoice ${run}`);
  await answerTranscription(captureId, { text: heard });

  await phone.uploadRecording(captureId, audio);

  await expect(row(page, `Invoice ${run}`).getByText(`“${heard}”`)).toBeVisible();
  await expect(row(page, `Invoice ${run}`).getByRole('button', { name: 'Play recording' })).toBeVisible();
  await open(page, `Invoice ${run}`);
  await expect(page.getByText(`Heard as “${heard}”`)).toBeVisible();
});

test('a recording in which nothing was heard keeps its placeholder title and says so', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  await signIn(page);
  const placeholder = `Voice capture ${run} silent`;
  const { captureId } = await phone.captureVoice(placeholder);
  await answerTranscription(captureId, { text: ' … ' });

  await phone.uploadRecording(captureId, audio);

  await expect(row(page, placeholder).getByText('No words heard')).toBeVisible();
  await open(page, placeholder);
  await expect(page.getByText('No words were heard in the recording.')).toBeVisible();
});

test('a failed transcription shows as failed, and the recording still plays', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  await signIn(page);
  const placeholder = `Voice capture ${run} failed`;
  const { captureId } = await phone.captureVoice(placeholder);
  await answerTranscription(captureId, { status: 503, error: 'Overloaded' });

  await phone.uploadRecording(captureId, audio);

  const failed = row(page, placeholder).getByText('Transcription failed');
  await expect(failed).toBeVisible();
  await expect(failed).toHaveAttribute('title', 'The transcription service answered 503: Overloaded');
  await open(page, placeholder);
  await expect(page.getByText('Transcription failed, and will be tried again: The transcription service answered 503: Overloaded')).toBeVisible();
  const player = page.getByLabel('Recording', { exact: true });
  await expect.poll(() => player.evaluate((element: HTMLAudioElement) => element.duration)).toBeGreaterThan(1.5);
});
