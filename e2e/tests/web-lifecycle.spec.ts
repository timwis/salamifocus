import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { server } from '../support/server.ts';
import { run, signIn } from '../support/web.ts';

// Finishing and retiring work from the keyboard.

const prompt = (page: Page) => page.getByRole('alertdialog');
const rowsOf = (page: Page, list: string) => page.getByRole('list', { name: list }).getByRole('listitem');

/** Opens a project with focus on the first row of its outline: its heading. */
async function openProject(page: Page, projectId: string) {
  await signIn(page);
  await page.goto(`/projects/${projectId}`);
  // Wait for the sidebar, so 2 has a row to put focus on.
  await expect(page.locator(`[data-region="sidebar"] [data-key="${projectId}"]`)).toBeVisible();
  await page.keyboard.press('2');
  await page.keyboard.press('Tab');
}

test('completing a task with unfinished tasks beneath it asks once, then completes them all', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const hall = `Repaint the hall (${run})`;
  const { projectId } = await phone.createProject(hall, { position: 'aA' });
  const { taskId: paint } = await phone.createTask(projectId, `Paint the walls ${run}`, 'a0');
  const { taskId: sand } = await phone.createTask(projectId, `Sand the walls ${run}`, 'a0', paint);
  await phone.createTask(projectId, `Ring the decorator ${run}`, 'a1');
  await openProject(page, projectId);
  const rows = rowsOf(page, hall);
  await expect(rows).toHaveCount(3);

  await page.keyboard.press('ArrowDown');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('Space');
  await expect(prompt(page)).toContainText(`Complete “Paint the walls ${run}” and 1 unfinished task beneath it?`);
  await expect(prompt(page).getByRole('button', { name: 'Complete all' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(prompt(page)).toHaveCount(0);
  await expect(rows.first()).toBeFocused();
  await expect(rows).toHaveCount(3);

  await page.keyboard.press('Space');
  await expect(prompt(page).getByRole('button', { name: 'Complete all' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toBeFocused();
  await expect.poll(async () => (await server.task(sand))?.completedAt ?? null).not.toBeNull();
  expect((await server.task(paint))?.completedAt).toBe((await server.task(sand))?.completedAt);
});
