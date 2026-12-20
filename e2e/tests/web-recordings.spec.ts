import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { run, signIn } from '../support/web.ts';

// Two seconds of a tone, recorded the way the phone records: AAC in ADTS frames.
const audio = new Uint8Array(await readFile(new URL('../support/voice-capture.aac', import.meta.url)));

const row = (page: Page, title: string) =>
  page.getByRole('list', { name: 'Inbox' }).getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) });

test('a voice capture says its recording is still on the phone, then plays once it has been uploaded', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  await signIn(page);
  const title = `Voice capture ${run}`;
  const { captureId } = await phone.captureVoice(title);

  await expect(row(page, title).getByText('Recording not uploaded yet')).toBeVisible();
  await row(page, title).getByRole('button', { name: title, exact: true }).click();
  await expect(page.getByText('Captured by voice. The recording has not been uploaded from the phone yet.')).toBeVisible();
  await page.getByLabel('Title').press('Escape');

  await phone.uploadRecording(captureId, audio);

  const play = row(page, title).getByRole('button', { name: 'Play recording' });
  await expect(play).toBeVisible();
  await expect(row(page, title).getByText('Recording not uploaded yet')).toHaveCount(0);
  // L plays the current row's recording, and stops it.
  await page.keyboard.press('l');
  await expect(row(page, title).getByRole('button', { name: 'Stop playing' })).toBeVisible();
  await page.keyboard.press('l');
  await expect(play).toBeVisible();
  await play.click();
  await expect(row(page, title).getByRole('button', { name: 'Stop playing' })).toBeVisible();
  await expect(row(page, title).getByRole('alert')).toHaveCount(0);

  // Where it was captured, it can be played and moved through. (Headless Chromium decodes audio but does not
  // always play it through, so this checks the browser read the whole recording.)
  await row(page, title).getByRole('button', { name: title, exact: true }).click();
  const player = page.getByLabel('Recording', { exact: true });
  await expect(player).toBeVisible();
  await expect.poll(() => player.evaluate((element: HTMLAudioElement) => element.duration)).toBeGreaterThan(1.5);
});
