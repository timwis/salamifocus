import { readFile } from 'node:fs/promises';
import { describeMoment } from '@salamifocus/domain';
import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { network } from '../support/network.ts';
import { answerTranscription } from '../support/transcription.ts';
import { run, signIn, status, tagItem } from '../support/web.ts';

test.afterEach(() => network.online());

const audio = new Uint8Array(await readFile(new URL('../support/voice-capture.aac', import.meta.url)));

const taskRow = (page: Page, title: string) =>
  page.getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) });
const history = (page: Page) => page.getByRole('dialog', { name: /^History/ });

const words = (text: string | null) => (text ?? '').replace(/\s+/g, ' ').trim();

/** Each change listed: what happened, then its details as the page lays them out, with runs of spaces and new lines as one space. */
async function changes(page: Page): Promise<string[][]> {
  const entries = await history(page).getByRole('listitem').all();
  return Promise.all(
    entries.map(async (entry) => {
      const labels = await entry.locator('dt').allTextContents();
      const values = await entry.locator('dd').allTextContents();
      return [words(await entry.locator('strong').textContent()), ...labels.map((label, i) => `${label}: ${words(values[i]!)}`)];
    }),
  );
}

test('H shows what was captured, exactly, and each change since with its values, who made it and when', async ({ page }) => {
  const phone = await SimulatedDevice.signIn('android');
  const { tagId } = await phone.createTag(`Calls (${run})`, { position: 'a8h' });
  const typed = `  call sam re: boiler??\n   (after 5)   ${run}`;
  const { taskId } = await phone.capture(typed);
  const captured = `call sam re: boiler?? (after 5) ${run}`;
  await signIn(page);
  await taskRow(page, captured).getByRole('button', { name: captured, exact: true }).click();
  const renamed = `Call Sam about the boiler ${run}`;
  await page.getByLabel('Title').fill(renamed);
  await page.getByLabel('Title').press('Enter');
  await expect(taskRow(page, renamed)).toBeFocused();

  await page.keyboard.press('h');

  await expect(history(page).getByRole('heading', { name: `History of “${renamed}”` })).toBeVisible();
  expect(await history(page).locator('blockquote').evaluate((quote) => quote.textContent)).toBe(typed);
  const titleGiven = `Title: ${captured}`;
  const titleChanged = `Title: ${captured} → ${renamed}`;
  await expect.poll(() => changes(page)).toEqual([
    ['Captured', titleGiven],
    ['Renamed', titleChanged],
  ]);
  const [capture, rename] = await history(page).getByRole('listitem').all();
  const now = new Date();
  await expect(capture!).toContainText('You, on the phone');
  await expect(rename!).toContainText('You, on the desktop');
  await expect(rename!).toContainText(describeMoment(now, now).slice(0, 10));
  await expect(rename!).not.toContainText('reached the server');

  // Changes made elsewhere join it while it is open. This one was made on the phone while it was offline.
  await phone.tagTask(taskId, tagId);
  const again = `Ring Sam ${run}`;
  const at = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  await phone.rename(taskId, again, at);
  await expect.poll(() => changes(page)).toEqual([
    ['Captured', titleGiven],
    ['Renamed', titleChanged],
    ['Tag added', `Tag: Calls (${run})`],
    ['Renamed', `Title: ${renamed} → ${again}`],
  ]);
  await expect(history(page).getByRole('listitem').last()).toContainText(`You, on the phone · ${describeMoment(at, now)} · reached the server ${describeMoment(now, now).slice(0, 10)}`);

  // Keys here are not commands for the outline.
  await page.keyboard.press('f');
  await page.keyboard.press('Escape');
  await expect(history(page)).toHaveCount(0);
  await expect(taskRow(page, again)).toBeFocused();
  await expect(page.getByRole('button', { name: `Flag ${again}` })).toHaveAttribute('aria-pressed', 'false');
});

test('changes made together are one entry, and a task that was not captured has no original', async ({ page }) => {
  const phone = await SimulatedDevice.signIn('android');
  const name = `Errands (${run})`;
  await phone.createTag(name, { position: 'a8i' });
  await signIn(page);
  await page.keyboard.press('3');
  await tagItem(page, name).click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('n');
  const title = `Buy light bulbs ${run}`;
  await page.getByLabel('New task title').fill(title);
  await page.getByLabel('New task title').press('Enter');
  await page.getByLabel('New task title').press('Escape');
  await expect(taskRow(page, title)).toBeFocused();

  await page.keyboard.press('h');

  await expect.poll(() => changes(page)).toEqual([['Created', `Title: ${title}`, `Tag: ${name}`]]);
  await expect(history(page).getByRole('heading', { name: 'Original capture' })).toHaveCount(0);
});

test('offline, the original capture is still there and the changes arrive on reconnection', async ({ page }) => {
  const phone = await SimulatedDevice.signIn('android');
  const typed = `book dentist?? ${run}`;
  await phone.capture(typed);
  await signIn(page);
  await expect(taskRow(page, typed)).toBeVisible();
  await network.offline();
  await expect(status(page)).toContainText('Offline');
  await taskRow(page, typed).getByRole('button', { name: typed, exact: true }).click();
  const renamed = `Book the dentist ${run}`;
  await page.getByLabel('Title').fill(renamed);
  await page.getByLabel('Title').press('Enter');

  await page.keyboard.press('h');

  await expect(history(page).locator('blockquote')).toHaveText(typed);
  await expect(history(page).getByText('kept on the server, which cannot be reached')).toBeVisible();

  await network.online();
  await expect.poll(() => changes(page)).toEqual([
    ['Captured', `Title: ${typed}`],
    ['Renamed', `Title: ${typed} → ${renamed}`],
  ]);
  await expect(history(page).getByRole('status')).toBeEmpty();
});

test('a voice capture’s history has its recording and what was first heard, opened from the task’s editor', async ({ page }) => {
  const phone = await SimulatedDevice.signIn('android');
  const placeholder = `Voice capture ${run} history`;
  const heard = `Order the skip ${run}`;
  const { captureId } = await phone.captureVoice(placeholder);
  await answerTranscription(captureId, { text: heard });
  await signIn(page);
  await phone.uploadRecording(captureId, audio);
  await taskRow(page, heard).getByRole('button', { name: heard, exact: true }).click();
  const renamed = `Order a skip for the garden ${run}`;
  await page.getByLabel('Title').fill(renamed);

  // What was typed is saved as the editor closes.
  await page.getByRole('button', { name: 'History', exact: true }).click();

  await expect(history(page).getByLabel('Recording', { exact: true })).toBeVisible();
  await expect(history(page).getByText(`Heard as “${heard}”`)).toBeVisible();
  await expect.poll(() => changes(page)).toEqual([
    ['Captured by voice', `Title: ${placeholder}`],
    ['Recording uploaded'],
    ['Recording transcribed', `Transcript: ${heard}`, `Title: ${placeholder} → ${heard}`],
    ['Renamed', `Title: ${heard} → ${renamed}`],
  ]);
  await expect(history(page).getByRole('listitem').nth(2)).toContainText('Automatic transcription');
  await history(page).getByRole('button', { name: 'Done' }).click();
  await expect(taskRow(page, renamed)).toBeFocused();
});
