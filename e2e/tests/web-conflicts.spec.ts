import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { network, otherNetwork } from '../support/network.ts';
import { openOtherDesktop, run, signIn, status } from '../support/web.ts';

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
const uploaded = (page: Page) => expect(status(page)).toContainText('Online · All changes uploaded');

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
