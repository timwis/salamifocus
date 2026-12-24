import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { network, otherNetwork } from '../support/network.ts';
import { open, openOtherDesktop, run, shownOutline, signIn, status } from '../support/web.ts';

// Two desktops, each with its own copy of the data, that change things while apart.

test.afterEach(async ({ browser }) => {
  await Promise.all([network.online(), otherNetwork.online()]);
  for (const context of browser.contexts()) await context.close();
});

const taskRow = (page: Page, title: string) => page.getByRole('listitem').filter({ has: page.getByRole('button', { name: title, exact: true }) });
const note = (page: Page, title: string) => taskRow(page, title).getByRole('img', { name: 'Has a note' });
const conflictsButton = (page: Page) => page.getByRole('button', { name: /^\d+ conflicts?$/ });
const conflicts = (page: Page) => page.getByRole('dialog', { name: 'Conflicts' });
const conflictAbout = (page: Page, name: string) => conflicts(page).getByRole('listitem', { name, exact: true });
/** A task in Projects, where rows are nested. */
const row = (page: Page, title: string) => page.locator('.task-row').filter({ hasText: title });
const uploaded = (page: Page) => expect(status(page)).toContainText('Online · All changes uploaded');

/** Goes to a task of the project selected in the sidebar, where focus is. */
async function goToRow(page: Page, title: string) {
  await page.keyboard.press('Tab');
  await page.keyboard.press('Home');
  const rows = await page.locator('.task-row').allTextContents();
  for (let i = 0; i <= rows.findIndex((text) => text.includes(title)); i++) await page.keyboard.press('ArrowDown');
  await expect(row(page, title)).toBeFocused();
}

async function rename(page: Page, from: string, to: string) {
  await taskRow(page, from).getByRole('button', { name: from, exact: true }).click();
  await page.getByLabel('Title').fill(to);
  await page.getByLabel('Title').press('Enter');
  await expect(taskRow(page, to)).toBeVisible();
}

async function writeNote(page: Page, title: string, note: string) {
  await taskRow(page, title).getByRole('button', { name: title, exact: true }).click();
  await page.getByLabel('Note').fill(note);
  await page.getByLabel('Note').press('ControlOrMeta+Enter');
}

test('two desktops that change one task offline keep both changes, or the last with the other to restore', async ({ page, browser }) => {
  const phone = await SimulatedDevice.signIn();
  const [title, ours, theirs] = [`Buy paint ${run}`, `Buy white paint ${run}`, `Buy blue paint ${run}`];
  await phone.capture(title);
  await signIn(page);
  const other = await openOtherDesktop(browser);
  await expect(taskRow(page, title)).toBeVisible();
  await expect(taskRow(other, title)).toBeVisible();
  await Promise.all([network.offline(), otherNetwork.offline()]);
  await rename(page, title, ours);
  await writeNote(page, ours, 'Two tins');
  await rename(other, title, theirs);

  await network.online();
  await uploaded(page);
  await otherNetwork.online();
  await uploaded(other);

  for (const desktop of [page, other]) {
    await expect(note(desktop, theirs)).toHaveAttribute('title', 'Two tins');
    await expect(taskRow(desktop, ours)).toHaveCount(0);
    await expect(conflictsButton(desktop)).toHaveText('1 conflict');
  }

  // Dealt with from the keyboard, offline.
  await network.offline();
  await expect(status(page)).toContainText('Offline');
  await page.keyboard.press('!');
  await expect(conflictAbout(page, theirs)).toContainText(`Title${ours} → ${theirs}`);
  await expect(conflictAbout(page, theirs)).toContainText('The change made on the desktop');
  await page.keyboard.press('Tab');
  await expect(conflicts(page).getByRole('button', { name: 'Restore what was replaced' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(conflicts(page).getByRole('status')).toHaveText('There are no conflicts to deal with.');
  await page.keyboard.press('Escape');
  await expect(conflicts(page)).toHaveCount(0);
  await expect(page.locator('[data-region] :focus')).toHaveCount(1);

  await network.online();
  for (const desktop of [page, other]) {
    await expect(note(desktop, ours)).toHaveAttribute('title', 'Two tins');
    await expect(conflictsButton(desktop)).toHaveCount(0);
  }
});

test('two tasks each put beneath the other while apart form no loop, and the move refused is listed', async ({ page, browser }) => {
  const phone = await SimulatedDevice.signIn();
  const name = `Decorate (${run})`;
  const [sand, paint] = [`Sand the walls (${run})`, `Paint the walls (${run})`];
  const { projectId } = await phone.createProject(name, { position: 'a9a' });
  await phone.createTask(projectId, sand, 'a0');
  await phone.createTask(projectId, paint, 'a1');
  await signIn(page);
  const other = await openOtherDesktop(browser);
  for (const desktop of [page, other]) {
    await open(desktop, `/projects/${projectId}`);
    await expect(row(desktop, paint)).toBeVisible();
  }
  await Promise.all([network.offline(), otherNetwork.offline()]);
  // Paint beneath Sand on one; on the other, Sand moved after Paint and then beneath it.
  await goToRow(page, paint);
  await page.keyboard.press(']');
  await expect.poll(() => shownOutline(page, name)).toEqual(['Sand the walls', '  Paint the walls']);
  await goToRow(other, sand);
  await other.keyboard.press('Alt+ArrowDown');
  await other.keyboard.press(']');
  await expect.poll(() => shownOutline(other, name)).toEqual(['Paint the walls', '  Sand the walls']);

  await network.online();
  await uploaded(page);
  await otherNetwork.online();
  await uploaded(other);

  for (const desktop of [page, other]) {
    await expect.poll(() => shownOutline(desktop, name)).toEqual(['Sand the walls', '  Paint the walls']);
    await conflictsButton(desktop).click();
    await expect(conflictAbout(desktop, sand)).toContainText('that could not be done. A task cannot go beneath itself or one of its own prerequisites.');
    await expect(conflictAbout(desktop, sand)).toContainText(`Beneathnone → ${paint}`);
  }
  await conflictAbout(page, sand).getByRole('button', { name: 'Dismiss' }).click();
  await expect(conflictAbout(other, sand)).toHaveCount(0);
});
