import { RepeatMode, successorId } from '@salamifocus/domain';
import { expect, test, type Page } from '@playwright/test';
import { SimulatedDevice } from '../support/device.ts';
import { server } from '../support/server.ts';
import { run, sidebar, signIn, tagItem, tagSidebar } from '../support/web.ts';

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

  // Space held a moment too long, repeating once the question has focus, does not answer it.
  await page.keyboard.down('Space');
  await expect(prompt(page).getByRole('button', { name: 'Complete all' })).toBeFocused();
  await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await expect(prompt(page).getByRole('button', { name: 'Complete all' })).toBeFocused();
  await expect(rows).toHaveCount(3);
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toBeFocused();
  await expect.poll(async () => (await server.task(sand))?.completedAt ?? null).not.toBeNull();
  expect((await server.task(paint))?.completedAt).toBe((await server.task(sand))?.completedAt);
});

test('D drops a task with what is beneath it, and restores it from Everything', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const party = `Garden party (${run})`;
  const { projectId } = await phone.createProject(party, { position: 'aB' });
  const { taskId: marquee } = await phone.createTask(projectId, `Hire a marquee ${run}`, 'a0');
  const { taskId: quotes } = await phone.createTask(projectId, `Get quotes ${run}`, 'a0', marquee);
  await phone.createTask(projectId, `Send invitations ${run}`, 'a1');
  await openProject(page, projectId);
  const rows = rowsOf(page, party);
  await expect(rows).toHaveCount(3);

  await page.keyboard.press('ArrowDown');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('d');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toBeFocused();
  await expect.poll(async () => (await server.task(quotes))?.unavailable).toEqual(['dropped']);

  await page.keyboard.press('v');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText('Dropped');
  await expect(rows.nth(1)).toContainText('Dropped');

  // Restoring the task inside asks first, since the one above comes back too.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('d');
  await expect(prompt(page)).toContainText(`“Hire a marquee ${run}”, which it is in, was dropped.`);
  await page.keyboard.press('Escape');
  await expect(rows.nth(1)).toBeFocused();

  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Space');
  await expect(rows.first()).not.toContainText('Dropped');
  await expect(rows.nth(1)).not.toContainText('Dropped');
  await expect.poll(async () => (await server.task(marquee))?.droppedAt).toBeNull();
});

test('dropping a repeating task asks whether to skip this occurrence or drop it completely', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const chores = `Chores (${run})`;
  const { projectId } = await phone.createProject(chores, { position: 'aC' });
  const { taskId: windows } = await phone.createTask(projectId, `Clean the windows ${run}`, 'a0');
  const { taskId: gutters } = await phone.createTask(projectId, `Clear the gutters ${run}`, 'a1');
  await phone.repeat(windows, RepeatMode.afterCompletion);
  await phone.repeat(gutters, RepeatMode.afterCompletion);
  await openProject(page, projectId);
  const rows = rowsOf(page, chores);
  await expect(rows.nth(1)).toContainText('Repeats');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('d');
  await expect(prompt(page)).toContainText('repeats. Skip just this occurrence, or drop it completely?');
  await expect(prompt(page).getByRole('button', { name: 'Skip this occurrence' })).toBeFocused();
  await page.keyboard.press('Enter');
  // The next occurrence takes its place.
  await expect.poll(async () => (await server.task(await successorId(windows)))?.title).toBe(`Clean the windows ${run}`);
  await expect(rows).toHaveCount(2);

  await page.keyboard.press('End');
  await expect(rows.nth(1)).toContainText(`Clear the gutters ${run}`);
  await page.keyboard.press('d');
  await expect(prompt(page).getByRole('button', { name: 'Skip this occurrence' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(prompt(page).getByRole('button', { name: 'Drop completely' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect.poll(async () => (await server.task(gutters))?.droppedAt).not.toBeNull();
  expect(await server.task(await successorId(gutters))).toBeNull();
});

test('Delete removes a task at once, or asks first when there are tasks beneath it', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const loft = `Clear the loft (${run})`;
  const { projectId } = await phone.createProject(loft, { position: 'aD' });
  const { taskId: boxes } = await phone.createTask(projectId, `Sort the boxes ${run}`, 'a0');
  const { taskId: photos } = await phone.createTask(projectId, `Scan the photos ${run}`, 'a0', boxes);
  const { taskId: ladder } = await phone.createTask(projectId, `Buy a ladder ${run}`, 'a1');
  await phone.createTask(projectId, `Fit a light ${run}`, 'a2');
  await openProject(page, projectId);
  const rows = rowsOf(page, loft);
  await expect(rows).toHaveCount(4);

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(2)).toContainText(`Buy a ladder ${run}`);
  await page.keyboard.down('Delete');
  await expect(rows).toHaveCount(3);
  await expect(prompt(page)).toHaveCount(0);
  await expect(rows.nth(2)).toBeFocused();
  // Holding the key down deletes no more.
  await page.keyboard.down('Delete');
  await page.keyboard.up('Delete');
  await expect.poll(async () => server.task(ladder)).toBeNull();
  await expect(rows).toHaveCount(3);

  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Backspace');
  await expect(prompt(page)).toContainText(`Delete “Sort the boxes ${run}” and 1 task beneath it?`);
  await expect(prompt(page).getByRole('button', { name: 'Delete all' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(prompt(page).getByRole('button', { name: 'Delete all' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toBeFocused();
  await expect.poll(async () => server.task(photos)).toBeNull();
  // Not even under Everything.
  await page.keyboard.press('v');
  await expect(rows).toHaveCount(1);
});

test('D drops a project from the sidebar or its heading, and Everything brings it back to restore', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const boat = `Restore a boat (${run})`;
  const { projectId } = await phone.createProject(boat, { position: 'aE' });
  const { taskId: hull } = await phone.createTask(projectId, `Patch the hull ${run}`, 'a0');
  await openProject(page, projectId);
  const rows = rowsOf(page, boat);
  const heading = page.getByRole('heading', { level: 3, name: boat });
  // Not by its exact name, which a badge becomes part of.
  const item = sidebar(page).getByRole('treeitem', { name: boat });
  await expect(rows).toHaveCount(1);

  await page.keyboard.press('Shift+Tab');
  await expect(item).toBeFocused();
  await page.keyboard.press('d');
  await expect(item).toHaveCount(0);
  await expect(heading).toHaveCount(0);
  await expect(sidebar(page).locator('[tabindex="0"]')).toBeFocused();
  await expect.poll(async () => (await server.task(hull))?.unavailable).toEqual(['dropped']);

  await page.keyboard.press('v');
  await expect(item).toHaveAttribute('data-badge', 'Dropped');
  await expect(heading).toContainText(boat);
  await expect(rows.first()).toContainText('Dropped');

  // Editing a task in it, its name finds it rather than offering to create another.
  await page.keyboard.press('Tab');
  await page.keyboard.press('End');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('p');
  await page.keyboard.type(boat);
  await expect(page.getByRole('option')).toHaveText([boat]);
  await page.keyboard.press('Escape');
  await expect(rows.first()).toBeFocused();

  // Restored from the heading, and dropped there again.
  await page.keyboard.press('Home');
  await expect(heading).toBeFocused();
  await page.keyboard.press('d');
  await expect(rows.first()).not.toContainText('Dropped');
  await expect.poll(async () => (await server.task(hull))?.unavailable).toEqual([]);
  await page.keyboard.press('d');
  await expect(rows.first()).toContainText('Dropped');

  // Restoring a task inside it asks first, then brings the project back.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(prompt(page)).toContainText(`“${boat}”, which it is in, was dropped.`);
  await expect(prompt(page).getByRole('button', { name: 'Restore' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows.first()).not.toContainText('Dropped');
  await expect(item).not.toHaveAttribute('data-badge', 'Dropped');
});

test('E completes a project from the sidebar, asking first when it has unfinished tasks; Space does on its heading', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const speech = `Wedding speech (${run})`;
  const { projectId } = await phone.createProject(speech, { position: 'aF' });
  const { taskId: draft } = await phone.createTask(projectId, `Write a draft ${run}`, 'a0');
  const { taskId: monthly } = await phone.createTask(projectId, `Practise monthly ${run}`, 'a1');
  await phone.repeat(monthly, RepeatMode.afterCompletion);
  await openProject(page, projectId);
  const rows = rowsOf(page, speech);
  const item = sidebar(page).getByRole('treeitem', { name: speech });
  await expect(rows.nth(1)).toContainText('Repeats');

  await page.keyboard.press('Shift+Tab');
  await expect(item).toBeFocused();
  await page.keyboard.press('e');
  await expect(prompt(page)).toContainText(`Complete “${speech}” and 2 unfinished tasks in it? 1 repeating task among them will stop repeating.`);
  await expect(prompt(page).getByRole('button', { name: 'Complete all' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(item).toBeFocused();
  await page.keyboard.press('e');
  await expect(prompt(page).getByRole('button', { name: 'Complete all' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(item).toHaveCount(0);
  await expect(sidebar(page).locator('[tabindex="0"]')).toBeFocused();
  await expect.poll(async () => (await server.task(draft))?.completedAt ?? null).not.toBeNull();
  expect(await server.task(await successorId(monthly))).toBeNull();

  await page.keyboard.press('v');
  await expect(item).toHaveAttribute('data-badge', 'Completed');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Home');
  const heading = page.getByRole('heading', { level: 3, name: speech });
  await expect(heading).toBeFocused();
  await page.keyboard.press('Space');
  await expect(item).not.toHaveAttribute('data-badge', 'Completed');
  // Its tasks stay completed, so completing it again needs no asking.
  await page.keyboard.press('Space');
  await expect(item).toHaveAttribute('data-badge', 'Completed');
  await expect(prompt(page)).toHaveCount(0);
});

test('Delete removes a project and its tasks after asking, from the sidebar', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const greenhouse = `Greenhouse (${run})`;
  const { projectId } = await phone.createProject(greenhouse, { position: 'aG' });
  const { taskId: glaze } = await phone.createTask(projectId, `Glaze it ${run}`, 'a0');
  await openProject(page, projectId);
  const item = sidebar(page).getByRole('treeitem', { name: greenhouse });
  await expect(rowsOf(page, greenhouse)).toHaveCount(1);

  await page.keyboard.press('Shift+Tab');
  await expect(item).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(prompt(page)).toContainText(`Delete “${greenhouse}” and 1 task in it?`);
  await expect(prompt(page).getByRole('button', { name: 'Delete all' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(item).toHaveCount(0);
  await expect(sidebar(page).locator('[tabindex="0"]')).toBeFocused();
  await expect(page.getByRole('heading', { level: 3, name: greenhouse })).toHaveCount(0);
  await expect.poll(async () => server.task(glaze)).toBeNull();
  // Not even under Everything.
  await page.keyboard.press('v');
  await expect(item).toHaveCount(0);
});

test('Delete removes an empty folder, and says why one with something in it stays', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const archive = `Archive (${run})`;
  const { folderId } = await phone.createFolder(archive, { position: 'aH' });
  const { projectId } = await phone.createProject(`Old letters (${run})`, { folderId });
  await signIn(page);
  await page.goto(`/projects/${folderId}`);
  const item = sidebar(page).getByRole('treeitem', { name: archive });
  await expect(item).toBeVisible();
  await page.keyboard.press('2');
  await expect(item).toBeFocused();

  await page.keyboard.press('Delete');
  await expect(prompt(page)).toContainText(`“${archive}” is not empty, so it stays.`);
  await expect(prompt(page).getByRole('button', { name: 'OK' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(prompt(page)).toHaveCount(0);
  await expect(item).toBeFocused();

  // With only a finished project left inside, it looks empty, so the question says why it is not.
  await phone.completeProject(projectId);
  await expect(sidebar(page).getByRole('treeitem', { name: `Old letters (${run})` })).toHaveCount(0);
  await page.keyboard.press('Delete');
  await expect(prompt(page)).toContainText('What is in it is completed or dropped, so only Everything shows it.');
  await page.keyboard.press('Enter');
  await expect(item).toBeFocused();

  // Under Everything, the project shows until its deletion arrives.
  await page.keyboard.press('v');
  const letters = sidebar(page).getByRole('treeitem', { name: `Old letters (${run})` });
  await expect(letters).toBeVisible();
  await phone.deleteProject(projectId);
  await expect(letters).toHaveCount(0);
  await page.keyboard.press('Delete');
  await expect(item).toHaveCount(0);
  await expect(sidebar(page).locator('[tabindex="0"]')).toBeFocused();
  await expect.poll(async () => JSON.stringify(await server.organisation())).not.toContain(folderId);
});

test('Delete removes a tag from its tasks, asking first when there are tags beneath it', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const chores = `Chore tags (${run})`;
  const { projectId } = await phone.createProject(chores, { position: 'aI' });
  const { taskId } = await phone.createTask(projectId, `Wash the car ${run}`, 'a0');
  const { tagId: outside } = await phone.createTag(`Outside ${run}`, { position: 'a8' });
  const { tagId: drive } = await phone.createTag(`Drive ${run}`, { parentId: outside });
  const { tagId: spare } = await phone.createTag(`Spare ${run}`, { position: 'a9' });
  await phone.tagTask(taskId, drive);
  await signIn(page);
  await page.goto(`/tags/${outside}`);
  const parent = tagItem(page, `Outside ${run}`);
  await expect(parent).toBeVisible();
  await page.keyboard.press('3');
  await expect(parent).toBeFocused();

  await page.keyboard.press('Delete');
  await expect(prompt(page)).toContainText(`Delete “Outside ${run}” and 1 tag beneath it?`);
  await expect(prompt(page).getByRole('button', { name: 'Delete all' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(parent).toBeFocused();
  await page.keyboard.press('Delete');
  await expect(prompt(page).getByRole('button', { name: 'Delete all' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(parent).toHaveCount(0);
  await expect(tagSidebar(page).locator('[tabindex="0"]')).toBeFocused();
  await expect.poll(async () => (await server.task(taskId))?.tags).toEqual([]);

  // A tag with nothing beneath it goes at once.
  await tagItem(page, `Spare ${run}`).click();
  await page.keyboard.press('Delete');
  await expect(tagItem(page, `Spare ${run}`)).toHaveCount(0);
  await expect.poll(async () => JSON.stringify(await server.tags())).not.toContain(spare);
});

test('deleting a task that repeats asks first, since it ends the repeat', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const flat = `Rented flat (${run})`;
  const { projectId } = await phone.createProject(flat, { position: 'aJ' });
  const { taskId: rent } = await phone.createTask(projectId, `Pay the rent ${run}`, 'a0');
  await phone.createTask(projectId, `Return the keys ${run}`, 'a1');
  await phone.repeat(rent, RepeatMode.afterCompletion);
  await openProject(page, projectId);
  const rows = rowsOf(page, flat);
  await expect(rows.first()).toContainText('Repeats');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Delete');
  await expect(prompt(page)).toContainText(`Delete “Pay the rent ${run}”? It repeats, so this ends the repeat.`);
  await expect(prompt(page).getByRole('button', { name: 'Delete', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toBeFocused();

  // In the project's own question too.
  await page.keyboard.press('Home');
  await page.keyboard.press('Delete');
  await expect(prompt(page)).toContainText(`Delete “${flat}” and 2 tasks in it? 1 repeat will end.`);
  await page.keyboard.press('Escape');

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Delete');
  await expect(prompt(page).getByRole('button', { name: 'Delete', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect.poll(async () => server.task(rent)).toBeNull();
});

test('a project hidden as dropped keeps its place while others are added and moved around it', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { folderId } = await phone.createFolder(`Ordering (${run})`, { position: 'aK' });
  const named = (name: string) => `${name} (ord ${run})`;
  await phone.createProject(named('First'), { folderId, position: 'a0' });
  const { projectId: second } = await phone.createProject(named('Second'), { folderId, position: 'a1' });
  await phone.dropProject(second);
  await signIn(page);
  await page.goto(`/projects/${folderId}`);
  const items = sidebar(page).getByRole('treeitem').filter({ hasText: `(ord ${run})` });
  const order = async () => (await items.allTextContents()).map((text) => text.split(' ')[0]);
  await expect.poll(order).toEqual(['First']);
  await page.keyboard.press('2');
  await expect(sidebar(page).getByRole('treeitem', { name: `Ordering (${run})` })).toBeFocused();

  // At the end of the folder means after the hidden one too.
  await page.keyboard.press('n');
  await page.getByLabel('New project name').fill(named('Third'));
  await page.keyboard.press('Enter');
  await expect.poll(order).toEqual(['First', 'Third']);
  await page.keyboard.press('v');
  await expect.poll(order).toEqual(['First', 'Second', 'Third']);

  // Moving past a hidden one goes past the next one in view.
  await page.keyboard.press('Shift+V');
  await expect.poll(order).toEqual(['First', 'Third']);
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(order).toEqual(['Third', 'First']);
  await page.keyboard.press('v');
  await expect.poll(order).toEqual(['Third', 'First', 'Second']);
});

test('a task dropped from the Inbox shows under Everything there, and can be restored', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  await signIn(page);
  const { taskId } = await phone.capture(`learn the oboe ${run}`);
  const inbox = page.getByRole('list', { name: 'Inbox' }).getByRole('listitem');
  const oboe = inbox.filter({ hasText: `learn the oboe ${run}` });
  await expect(oboe).toBeVisible();
  await page.keyboard.press('1');
  await page.keyboard.press('End');
  await expect(oboe).toBeFocused();

  await page.keyboard.press('d');
  await expect(oboe).toHaveCount(0);
  await expect.poll(async () => (await server.task(taskId))?.droppedAt ?? null).not.toBeNull();

  await page.keyboard.press('v');
  await expect(page.getByRole('radio', { name: 'Everything' })).toBeChecked();
  await expect(page).toHaveURL(/\/inbox\?show=everything$/);
  await expect(oboe).toContainText('Dropped');
  // It was current when it left, so it is current again now it is back.
  await expect(oboe).toBeFocused();
  await page.keyboard.press('Space');
  await expect(oboe).not.toContainText('Dropped');
  await expect.poll(async () => (await server.task(taskId))?.droppedAt).toBeNull();
});
