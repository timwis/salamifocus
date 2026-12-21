import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { run, signIn } from '../support/web.ts';

// Two seconds of a tone, recorded the way the phone records: AAC in ADTS frames.
const audio = new Uint8Array(await readFile(new URL('../support/voice-capture.aac', import.meta.url)));

const row = (page: Page, title: string) =>
  page.getByRole('list', { name: 'Inbox' }).getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) });

// The outline plays through audio elements that are not on the page, so a test keeps track of every one played and
// counts those still playing.
async function trackPlayers(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const players: HTMLMediaElement[] = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      players.push(this);
      // The recordings are short, and must not end by themselves during a test.
      this.loop = true;
      return play.call(this);
    };
    (window as unknown as { players: HTMLMediaElement[] }).players = players;
  });
  return () => page.evaluate(() => (window as unknown as { players: HTMLMediaElement[] }).players.filter((p) => !p.paused).length);
}

async function uploadedVoiceCapture(page: Page, title: string) {
  const phone = await SimulatedDevice.signIn();
  const { captureId } = await phone.captureVoice(title);
  await phone.uploadRecording(captureId, audio);
  await expect(row(page, title).getByRole('button', { name: 'Play recording' })).toBeVisible();
}

// Makes a task's row current, with focus in the outline.
async function select(page: Page, title: string) {
  await row(page, title).getByRole('button', { name: title, exact: true }).click();
  await page.getByLabel('Title').press('Escape');
}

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
  // From a data: URL, which Firefox starts at once even for a short recording, unlike a blob: URL.
  expect(await player.getAttribute('src')).toMatch(/^data:audio\/aac;base64,/);
});

test('clicking a recording makes its row current, and a recording stops when its row leaves', async ({ page }) => {
  const playing = await trackPlayers(page);
  await signIn(page);
  const [first, second] = [`First voice capture ${run}`, `Second voice capture ${run}`];
  await uploadedVoiceCapture(page, first);
  await uploadedVoiceCapture(page, second);
  await select(page, first);

  await row(page, second).getByRole('button', { name: 'Play recording' }).click();
  await expect(row(page, second)).toHaveAttribute('data-current', 'true');
  await page.keyboard.press('l');
  await expect(row(page, second).getByRole('button', { name: 'Play recording' })).toBeVisible();
  await expect(row(page, first).getByRole('button', { name: 'Play recording' })).toBeVisible();
  expect(await playing()).toBe(0);

  await row(page, second).getByRole('button', { name: 'Play recording' }).click();
  await expect.poll(playing).toBe(1);
  await page.getByRole('button', { name: `Complete ${second}` }).click();
  await expect(row(page, second)).toHaveCount(0);
  await expect.poll(playing).toBe(0);
});

test('a recording keeps playing while its task is edited, and keys on the editor\'s player stay with the player', async ({ page }) => {
  const playing = await trackPlayers(page);
  await signIn(page);
  const title = `Edited while heard ${run}`;
  await uploadedVoiceCapture(page, title);
  await select(page, title);
  await page.keyboard.press('l');
  await expect.poll(playing).toBe(1);

  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Title')).toBeVisible();
  expect(await playing()).toBe(1);

  // Space on the player plays or pauses it, and must not complete the task, nor Delete delete it.
  await page.getByLabel('Recording', { exact: true }).focus();
  await page.keyboard.press(' ');
  await page.keyboard.press('Delete');
  // Long enough for a completion or deletion to show, had either happened.
  await page.waitForTimeout(500);
  await expect(page.getByLabel('Title')).toBeVisible();
  await page.getByLabel('Title').press('Escape');
  await expect(row(page, title)).toBeVisible();
});

test('a recording started again while it is still loading plays once', async ({ page }) => {
  const playing = await trackPlayers(page);
  await page.route('**/api/recordings/*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  await signIn(page);
  const title = `Started twice ${run}`;
  await uploadedVoiceCapture(page, title);
  await select(page, title);

  // Started, stopped and started again before the recording has arrived.
  await page.keyboard.press('l');
  await page.keyboard.press('l');
  await page.keyboard.press('l');
  await expect(row(page, title).getByRole('button', { name: 'Stop playing' })).toBeVisible();
  await expect.poll(playing).toBe(1);
  await page.waitForTimeout(500);
  expect(await playing()).toBe(1);
  await page.keyboard.press('l');
  await expect.poll(playing).toBe(0);
});
