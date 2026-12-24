import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { password } from '../support/env.ts';
import { server } from '../support/server.ts';
import { run } from '../support/web.ts';

// The desktop client worked entirely from the keyboard: nothing here uses the mouse, except where a test says so.
// Names don't end in the run's suffix, so they stay out of other tests' sidebar checks.

const outline = (page: Page) => page.locator('[data-region="outline"]');
const row = (page: Page, title: string) => outline(page).locator('li.task-row').filter({ hasText: title });
const sidebarItem = (page: Page, name: string) => page.locator('[data-region="sidebar"]').getByRole('treeitem', { name, exact: true });
const perspective = (page: Page, name: string) => page.getByRole('navigation', { name: 'Perspectives' }).getByRole('link', { name });

async function press(page: Page, ...keys: string[]) {
  for (const key of keys) await page.keyboard.press(key);
}

async function signInByKeyboard(page: Page, path = '/') {
  await page.goto(path);
  await page.keyboard.type(password);
  await press(page, 'Enter');
  await expect(page.getByRole('navigation', { name: 'Perspectives' })).toBeVisible();
}

async function emptyInbox(phone: SimulatedDevice) {
  for (const task of await server.inbox()) await phone.deleteTask(task.id);
}

test('focus starts in the perspective, and stays in the app through reloading, Back and Forward', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  await emptyInbox(phone);
  const loom = `Loom restrung (${run})`;
  const { projectId } = await phone.createProject(loom, { position: 'a7w' });
  const heddles = `Order new heddles (${run})`;
  const { taskId } = await phone.createTask(projectId, heddles);
  // Tagged, so that it does not wait in the Inbox too.
  await phone.tagTask(taskId, (await phone.createTag(`@Weaving shed (${run})`, { position: 'a7w' })).tagId);

  await signInByKeyboard(page);
  await expect(outline(page).locator('.outline')).toBeFocused();

  // The first thing captured into an empty Inbox is there to work on at once.
  await press(page, 'c');
  await page.keyboard.type(`Oil the treadles (${run})`);
  await press(page, 'Enter', 'Escape');
  await expect(row(page, `Oil the treadles (${run})`)).toBeFocused();
  await page.reload();
  await expect(row(page, `Oil the treadles (${run})`)).toBeFocused();

  // A project opened by its address has focus in the sidebar, on that project.
  await page.goto(`/projects/${projectId}`);
  await expect(sidebarItem(page, loom)).toBeFocused();
  await expect(row(page, heddles)).toBeVisible();
  await press(page, 'Tab', 'ArrowDown');
  await expect(row(page, heddles)).toBeFocused();

  // Going to another perspective and Back takes away the rows that had focus, but not focus itself.
  await press(page, '1');
  await expect(row(page, `Oil the treadles (${run})`)).toBeFocused();
  await page.goBack();
  await expect(sidebarItem(page, loom)).toBeFocused();
  await page.goForward();
  await expect(row(page, `Oil the treadles (${run})`)).toBeFocused();
});

test('closing Settings or the capture box goes back to the region it was opened from, even when its row has gone', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const pottery = `Pottery (${run})`;
  const { folderId } = await phone.createFolder(pottery, { position: 'a8' });
  const { projectId } = await phone.createProject(`Glazes tested (${run})`, { folderId });
  const { tagId } = await phone.createTag(`@Kiln (${run})`, { position: 'a8' });
  const mix = await phone.createTask(projectId, `Mix the glaze (${run})`, 'a0');
  const tiles = await phone.createTask(projectId, `Dip the test tiles (${run})`, 'a1');
  for (const { taskId } of [mix, tiles]) await phone.tagTask(taskId, tagId);
  await phone.designateFolder('personal', folderId);
  await signInByKeyboard(page, '/personal');
  await expect(sidebarItem(page, `@Kiln (${run})`)).toBeFocused();

  // With no folder chosen there is nothing in the sidebar, but it keeps focus.
  await press(page, ',');
  const chosen = page.getByRole('dialog', { name: 'Settings' }).getByLabel('Personal folder');
  await expect(chosen).toBeFocused();
  await page.keyboard.type('None');
  await expect(sidebarItem(page, `@Kiln (${run})`)).toHaveCount(0);
  await press(page, 'Escape');
  await expect(page.getByRole('tree', { name: 'Tags with available tasks' })).toBeFocused();
  await press(page, ',');
  await expect(chosen).toBeFocused();
  await page.keyboard.type(pottery);
  await expect(sidebarItem(page, `@Kiln (${run})`)).toHaveCount(1);
  await press(page, 'Escape');
  await expect(sidebarItem(page, `@Kiln (${run})`)).toBeFocused();

  // The task focus was on is completed on the phone while capturing: focus goes to the next one, not to the sidebar.
  await press(page, 'Tab', 'ArrowDown');
  await expect(row(page, `Mix the glaze (${run})`)).toBeFocused();
  await press(page, 'c');
  await phone.complete(mix.taskId);
  await expect(row(page, `Mix the glaze (${run})`)).toHaveCount(0);
  await press(page, 'Escape');
  await expect(row(page, `Dip the test tiles (${run})`)).toBeFocused();
});

test('Tab goes from one region to the next, however long the outline', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { projectId } = await phone.createProject(`Library sorted (${run})`, { position: 'a7x' });
  for (let i = 10; i < 50; i++) await phone.createTask(projectId, `Catalogue shelf ${i} (${run})`, `a0${i}V`);
  await signInByKeyboard(page, `/projects/${projectId}`);
  await expect(row(page, `Catalogue shelf 49 (${run})`)).toBeAttached();
  await expect(sidebarItem(page, `Library sorted (${run})`)).toBeFocused();

  await press(page, 'Tab');
  await expect(outline(page).getByRole('heading', { name: `Library sorted (${run})` })).toBeFocused();
  await press(page, 'End');
  await expect(row(page, `Catalogue shelf 49 (${run})`)).toBeFocused();
  await expect(row(page, `Catalogue shelf 49 (${run})`)).toBeInViewport();
  await press(page, 'Shift+Tab');
  await expect(sidebarItem(page, `Library sorted (${run})`)).toBeFocused();
  await press(page, 'Shift+Tab');
  await expect(perspective(page, 'Projects')).toBeFocused();
  await press(page, 'Tab', 'Tab');
  await expect(row(page, `Catalogue shelf 49 (${run})`)).toBeFocused();
});

test('when what is being named or added to disappears, focus goes to the next row and every region is still in reach', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const [spinning, dyeing, felting, knitting] = ['Spinning', 'Dyeing', 'Felting', 'Knitting'].map((name) => `${name} (${run})`) as [string, string, string, string];
  const ids: Record<string, string> = {};
  const { folderId } = await phone.createFolder(`Wool (${run})`, { position: 'a7y' });
  for (const [i, name] of [spinning, dyeing, felting, knitting].entries()) ids[name] = (await phone.createProject(name, { folderId, position: `a${i}` })).projectId;
  const { taskId } = await phone.createTask(ids[spinning]!, `Card the wool (${run})`);
  await signInByKeyboard(page, `/projects/${ids[spinning]},${ids[knitting]}`);
  await expect(row(page, `Card the wool (${run})`)).toBeVisible();

  // Adding a task to a project that the phone completes.
  await press(page, 'Tab', 'ArrowDown', 'n');
  await expect(page.getByLabel('New task title')).toBeFocused();
  await page.keyboard.type('Oil the whee');
  await phone.complete(taskId);
  await phone.completeProject(ids[spinning]!);
  await expect(outline(page).getByRole('heading', { name: knitting })).toBeFocused();
  await press(page, 'n');
  await page.keyboard.type(`Wind the yarn (${run})`);
  await press(page, 'Enter', 'Escape');
  await expect(row(page, `Wind the yarn (${run})`)).toBeFocused();

  // Adding a project after one that the phone drops.
  await press(page, 'Shift+Tab');
  await expect(sidebarItem(page, dyeing)).toBeFocused();
  await press(page, 'n');
  await expect(page.getByLabel('New project name')).toBeFocused();
  await phone.dropProject(ids[dyeing]!);
  await expect(sidebarItem(page, felting)).toBeFocused();

  // Renaming a project that the phone drops.
  await press(page, 'Enter');
  await expect(page.getByLabel('Name')).toBeFocused();
  await phone.dropProject(ids[felting]!);
  await expect(sidebarItem(page, knitting)).toBeFocused();
  await press(page, 'Tab');
  await expect(row(page, `Wind the yarn (${run})`)).toBeFocused();
  await press(page, 'Shift+Tab');
  await expect(sidebarItem(page, knitting)).toBeFocused();
});
