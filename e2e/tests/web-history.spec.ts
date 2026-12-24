import { readFile } from 'node:fs/promises';
import { describeMoment } from '@salamifocus/domain';
import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { network } from '../support/network.ts';
import { answerTranscription } from '../support/transcription.ts';
import { run, signIn, status, tagItem, treeItem } from '../support/web.ts';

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
  const name = `Lighting (${run})`;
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

test('projects, folders and tags have their history too, from the sidebar or a project’s heading', async ({ page }) => {
  const phone = await SimulatedDevice.signIn('android');
  const folder = `House (${run})`;
  const { folderId } = await phone.createFolder(folder, { position: 'a8j' });
  const project = `Redecorate (${run})`;
  await phone.createProject(project, { folderId, position: 'a0' });
  const tag = `Weekends (${run})`;
  await phone.createTag(tag, { position: 'a8j' });
  await signIn(page);
  await page.keyboard.press('2');
  await treeItem(page, project).click();
  await page.keyboard.press('p');

  await page.keyboard.press('h');

  await expect(history(page).getByRole('heading', { name: `History of “${project}”` })).toBeVisible();
  const projectChanges = [
    ['Created', `Name: ${project}`, 'Kind: project', `Folder: ${folder}`],
    ['Paused', 'Status: active → paused'],
  ];
  await expect.poll(() => changes(page)).toEqual(projectChanges);
  await page.keyboard.press('Escape');
  await expect(history(page)).toHaveCount(0);
  await expect(page.getByRole('tree', { name: 'Folders and projects' }).locator('[data-current]')).toBeFocused();

  await page.keyboard.press('Tab');
  await expect(page.locator('.project-heading')).toBeFocused();
  await page.keyboard.press('h');
  await expect.poll(() => changes(page)).toEqual(projectChanges);
  await page.keyboard.press('Escape');
  await expect(page.locator('.project-heading')).toBeFocused();

  await treeItem(page, folder).click();
  await page.getByRole('button', { name: `History ${folder}` }).click();
  await expect.poll(() => changes(page)).toEqual([['Created', `Name: ${folder}`]]);
  await history(page).getByRole('button', { name: 'Done' }).click();

  await page.goto('/tags');
  await tagItem(page, tag).click();
  await page.keyboard.press('h');
  await expect.poll(() => changes(page)).toEqual([['Created', `Name: ${tag}`]]);
});

test('closing the history of an item that has gone meanwhile puts focus on the one now in its place', async ({ page }) => {
  const phone = await SimulatedDevice.signIn('android');
  const shed = `Shed emptied (${run})`;
  const { projectId } = await phone.createProject(shed, { position: 'a8k' });
  await phone.createProject(`Shed painted (${run})`, { position: 'a8l' });
  const [sort, sweep] = [`Sort the tools (${run})`, `Sweep the floor (${run})`];
  const { taskId } = await phone.createTask(projectId, sort, 'a0');
  await phone.createTask(projectId, sweep, 'a1');
  await signIn(page);
  await page.keyboard.press('2');
  await treeItem(page, shed).click();
  const task = (title: string) => page.locator('.task-row').filter({ hasText: title });
  await expect(task(sort)).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await expect(task(sort)).toBeFocused();
  await page.keyboard.press('h');
  await expect(history(page)).toBeVisible();
  await phone.complete(taskId);
  await expect(task(sort)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(task(sweep)).toBeFocused();

  await treeItem(page, shed).click();
  await page.keyboard.press('h');
  await expect(history(page)).toBeVisible();
  await phone.deleteProject(projectId);
  await expect(treeItem(page, shed)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(treeItem(page, `Shed painted (${run})`)).toBeFocused();
});
