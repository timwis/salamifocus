import { expect, test, type Page } from '@playwright/test';
import type { OrganisationNode } from '@salamifocus/domain';
import { SimulatedDevice } from '../support/device.ts';
import { network } from '../support/network.ts';
import { server } from '../support/server.ts';
import { run, sidebar, sidebarOutline, signIn, status, treeItem } from '../support/web.ts';

test.afterEach(() => network.online());

/** Opens Projects with one item selected, then puts keyboard focus on it as the "2" shortcut does. */
async function openProjectsAt(page: Page, id: string, name: string) {
  await page.goto(`/projects/${id}`);
  await expect(treeItem(page, name)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('2');
  await expect(treeItem(page, name)).toBeFocused();
}

async function typeName(page: Page, label: string, name: string) {
  await expect(page.getByLabel(label)).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(treeItem(page, name)).toBeFocused();
}

function findByName(nodes: OrganisationNode[], name: string): OrganisationNode | undefined {
  for (const node of nodes) {
    if (node.name === name) return node;
    const found = node.type === 'folder' ? findByName(node.children, name) : undefined;
    if (found) return found;
  }
  return undefined;
}

test('folders, projects and single-action lists are created, nested, reordered and renamed from the keyboard', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const anchor = `Anchor ${run}`;
  const { projectId } = await phone.createProject(anchor);
  await signIn(page);
  await openProjectsAt(page, projectId, anchor);

  await page.keyboard.press('f');
  await typeName(page, 'New folder name', `Personal ${run}`);
  // A new item goes inside the focused folder.
  await page.keyboard.press('n');
  await typeName(page, 'New project name', `Passport renewed ${run}`);
  // ...and next to a focused project.
  await page.keyboard.press('s');
  await typeName(page, 'New single-action list name', `Miscellaneous ${run}`);
  await page.keyboard.press('f');
  await typeName(page, 'New folder name', `Parents ${run}`);
  expect(await sidebarOutline(page)).toEqual(['Anchor', 'Personal', '  Passport renewed', '  Miscellaneous', '  Parents']);

  // Reorder, then move into the folder above and back out again.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => sidebarOutline(page)).toEqual(['Anchor', 'Personal', '  Miscellaneous', '  Passport renewed', '  Parents']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => sidebarOutline(page)).toEqual(['Anchor', 'Personal', '  Miscellaneous', '  Parents', '  Passport renewed']);
  await page.keyboard.press(']');
  await expect.poll(() => sidebarOutline(page)).toEqual(['Anchor', 'Personal', '  Miscellaneous', '  Parents', '    Passport renewed']);
  await expect(treeItem(page, `Passport renewed ${run}`)).toBeFocused();
  await page.keyboard.press('[');
  await expect.poll(() => sidebarOutline(page)).toEqual(['Anchor', 'Personal', '  Miscellaneous', '  Parents', '  Passport renewed']);

  await page.keyboard.press('Enter');
  await page.getByLabel('Name', { exact: true }).fill(`Passport renewed before March ${run}`);
  await page.keyboard.press('Enter');
  await expect(treeItem(page, `Passport renewed before March ${run}`)).toBeFocused();

  await expect
    .poll(async () => {
      const personal = findByName(await server.organisation(), `Personal ${run}`);
      return personal?.type === 'folder' && personal.children.map((c) => [c.name, c.type === 'project' ? c.kind : 'folder']);
    })
    .toEqual([
      [`Miscellaneous ${run}`, 'single_actions'],
      [`Parents ${run}`, 'folder'],
      [`Passport renewed before March ${run}`, 'project'],
    ]);
});

test('selecting several projects or a folder shows each of their projects', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { folderId } = await phone.createFolder(`Home ${run}`, { position: 'a1' });
  await phone.createProject(`Garden ${run}`, { folderId, position: 'a0' });
  const { projectId } = await phone.createProject(`Boiler ${run}`, { folderId, position: 'a1' });
  await signIn(page);
  await openProjectsAt(page, projectId, `Boiler ${run}`);
  const main = page.getByRole('main');

  await expect(main.getByRole('heading', { level: 3 })).toHaveText([`Boiler ${run}`]);
  await page.keyboard.press('Shift+ArrowUp');
  await expect(main).toContainText('2 projects selected');
  await expect(main.getByRole('heading', { level: 3 })).toHaveText([`Garden ${run}`, `Boiler ${run}`]);

  await page.keyboard.press('ArrowUp');
  await expect(treeItem(page, `Home ${run}`)).toHaveAttribute('aria-selected', 'true');
  await expect(main.getByRole('heading', { level: 3 })).toHaveText([`Garden ${run}`, `Boiler ${run}`]);

  // Shift+Tab leaves the sidebar for the perspective navigation.
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('navigation', { name: 'Perspectives' }).getByRole('link', { name: 'Projects' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
  await expect(sidebar(page)).toBeHidden();
});

test('the current task is remembered while another project is selected, and is current again on coming back', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { folderId } = await phone.createFolder(`Utility room ${run}`, { position: 'a2' });
  const { projectId } = await phone.createProject(`Worktop ${run}`, { folderId, position: 'a0' });
  await phone.createProject(`Cupboards ${run}`, { folderId, position: 'a1' });
  await phone.createTask(projectId, `Measure the worktop ${run}`, 'a0');
  await phone.createTask(projectId, `Order the worktop ${run}`, 'a1');
  await phone.createTask(projectId, `Fit the worktop ${run}`, 'a2');
  await signIn(page);
  await openProjectsAt(page, projectId, `Worktop ${run}`);
  const order = page.getByRole('main').getByRole('listitem').filter({ hasText: `Order the worktop ${run}` });
  // The sidebar can show before the tasks have loaded, and arrow keys pressed then go nowhere.
  await expect(order).toBeVisible();

  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(order).toBeFocused();

  // Cupboards has only its heading, so its outline puts another row where Order was.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('ArrowDown');
  await expect(treeItem(page, `Cupboards ${run}`)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: `Cupboards ${run}`, level: 3 })).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(treeItem(page, `Worktop ${run}`)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Tab');
  await expect(order).toBeFocused();
});

test('tasks are added to a project, retitled and reordered from the keyboard, and wait in the Inbox for a tag', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const kitchen = `Kitchen ${run}`;
  const { projectId } = await phone.createProject(kitchen, { position: 'a3' });
  await signIn(page);
  await openProjectsAt(page, projectId, kitchen);
  const tasks = page.getByRole('list', { name: kitchen }).getByRole('listitem');
  const task = (title: string) => tasks.filter({ hasText: title });

  // Tab moves from the sidebar to the outline, starting on the project's heading.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('heading', { name: kitchen, level: 3 })).toBeFocused();

  // N adds a task; Enter saves it and starts the next; Escape stops.
  await page.keyboard.press('n');
  await page.keyboard.type(`Choose a colour ${run}`);
  await page.keyboard.press('Enter');
  await page.keyboard.type(`Buy dust sheets ${run}`);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(tasks).toHaveText([`Choose a colour ${run}`, `Buy dust sheets ${run}`]);
  await expect(task(`Buy dust sheets ${run}`)).toBeFocused();

  // A task added from a row goes straight after it.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('n');
  await page.keyboard.type(`Measure the walls ${run}`);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(tasks).toHaveText([`Choose a colour ${run}`, `Measure the walls ${run}`, `Buy dust sheets ${run}`]);

  await expect(task(`Measure the walls ${run}`)).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByLabel('Title').fill(`Measure the walls and ceiling ${run}`);
  await page.keyboard.press('Enter');
  await expect(task(`Measure the walls and ceiling ${run}`)).toBeFocused();

  // Alt+↑ moves the task up within its project, and no further than the top.
  await page.keyboard.press('Alt+ArrowUp');
  await expect(tasks).toHaveText([`Measure the walls and ceiling ${run}`, `Choose a colour ${run}`, `Buy dust sheets ${run}`]);
  await expect(task(`Measure the walls and ceiling ${run}`)).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(tasks).toHaveText([`Measure the walls and ceiling ${run}`, `Buy dust sheets ${run}`, `Choose a colour ${run}`]);

  const titles = [`Measure the walls and ceiling ${run}`, `Buy dust sheets ${run}`, `Choose a colour ${run}`];
  await expect.poll(async () => (await server.projects([projectId]))[0]?.tasks.map((t) => t.title)).toEqual(titles);

  // Switching perspective from inside one keeps the keys working in the next.
  await page.keyboard.press('1');
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
  await expect(page.locator('main :focus')).toHaveCount(1);
  // Without tags they are not fully processed yet, so they also wait in the Inbox, showing their project.
  for (const title of titles) await expect(page.getByRole('list', { name: 'Inbox' }).getByRole('listitem').filter({ hasText: title })).toContainText(kitchen);
  await page.keyboard.press('2');
  await expect(treeItem(page, kitchen)).toBeFocused();
});

test('a task’s title and note are edited together; Tab keeps a change and Escape abandons one', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const car = `Car ${run}`;
  const { projectId } = await phone.createProject(car, { position: 'a4' });
  const { taskId } = await phone.createTask(projectId, `renew insurance ${run}`);
  await signIn(page);
  await openProjectsAt(page, projectId, car);
  const row = page.getByRole('list', { name: car }).getByRole('listitem');
  await expect(row).toHaveText([`renew insurance ${run}`]);

  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await expect(row).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Title')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('combobox', { name: 'Project' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('combobox', { name: 'Tags' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Defer until')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Due', { exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radiogroup', { name: 'Repeat' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Note')).toBeFocused();
  await page.keyboard.type('Policy 12-345');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Quote due in March');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(row).toBeFocused();
  await expect(row.getByRole('img', { name: 'Has a note' })).toBeVisible();
  await expect.poll(async () => (await server.task(taskId))?.note).toBe('Policy 12-345\nQuote due in March');

  // Tab refuses a blank title, keeps a real one, and Escape then abandons only the note being typed.
  await page.keyboard.press('Enter');
  await page.getByLabel('Title').fill('  ');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('alert')).toHaveText('A task needs a title.');
  await expect(page.getByLabel('Title')).toBeFocused();
  await page.getByLabel('Title').fill(`Renew car insurance ${run}`);
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByLabel('Note')).toBeFocused();
  await page.keyboard.type(' (never mind)');
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await expect(row).toContainText(`Renew car insurance ${run}`);

  await expect
    .poll(async () => {
      const task = await server.task(taskId);
      return [task?.title, task?.note];
    })
    .toEqual([`Renew car insurance ${run}`, 'Policy 12-345\nQuote due in March']);
  expect((await server.history(taskId)).map((entry) => entry.operation)).toEqual(['create_task', 'edit_task_note', 'rename_task']);
});

test('Space completes a task, focus moves to the next row, and an emptied single-action list stays usable', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const errands = `Errands list ${run}`;
  const { projectId } = await phone.createProject(errands, { position: 'a5', kind: 'single_actions' });
  const { taskId: first } = await phone.createTask(projectId, `Post the parcel ${run}`, 'a0');
  await phone.createTask(projectId, `Collect prescription ${run}`, 'a1');
  await phone.createTask(projectId, `Return library books ${run}`, 'a2');
  await signIn(page);
  await openProjectsAt(page, projectId, errands);
  const tasks = page.getByRole('list', { name: errands }).getByRole('listitem');
  const heading = page.getByRole('heading', { name: errands, level: 3 });
  await expect(tasks).toHaveCount(3);

  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(tasks).toHaveText([`Collect prescription ${run}`, `Return library books ${run}`]);
  await expect(tasks.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(tasks).toHaveText([`Collect prescription ${run}`]);
  await expect(tasks.first()).toBeFocused();
  await page.keyboard.press('Space');
  await expect(tasks).toHaveCount(0);
  await expect(heading).toBeFocused();

  // The empty list is still there and still takes new tasks.
  await expect(treeItem(page, errands)).toBeVisible();
  await page.keyboard.press('n');
  await page.keyboard.type(`Buy stamps ${run}`);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(tasks).toHaveText([`Buy stamps ${run}`]);

  await expect.poll(async () => (await server.projects([projectId]))[0]?.tasks.map((t) => t.title)).toEqual([`Buy stamps ${run}`]);
  expect((await server.task(first))?.completedAt).toBeTruthy();
});

test('the mouse works too: clicking a perspective or empty space leaves the keys working, and buttons add things', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { folderId } = await phone.createFolder(`Garage ${run}`, { position: 'a6' });
  await signIn(page);

  // Clicking Projects puts focus in the sidebar, so N works straight away.
  await page.getByRole('navigation', { name: 'Perspectives' }).getByRole('link', { name: 'Projects' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.locator(':focus')).toHaveAttribute('role', 'treeitem');
  await treeItem(page, `Garage ${run}`).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${folderId}$`));
  // Leaves empty space below the sidebar's items, however many earlier tests in the run have added.
  const items = sidebar(page).getByRole('treeitem');
  const itemsHeight = (await items.count()) * (await items.first().boundingBox())!.height;
  await page.setViewportSize({ width: 1280, height: Math.ceil(itemsHeight) + 400 });
  const box = (await sidebar(page).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 5);
  await expect(treeItem(page, `Garage ${run}`)).toBeFocused();
  await page.keyboard.press('n');
  await typeName(page, 'New project name', `Bike serviced ${run}`);

  // The sidebar's buttons add next to the current item, as the keys do.
  await page.getByRole('button', { name: 'New single-action list' }).click();
  await typeName(page, 'New single-action list name', `Garage odds and ends ${run}`);
  expect(await sidebarOutline(page)).toEqual(expect.arrayContaining(['Garage', '  Bike serviced', '  Garage odds and ends']));

  // New task adds to the selected project; clicking empty space then keeps the outline's keys working.
  await page.getByRole('button', { name: 'New task' }).click();
  await page.getByLabel('New task title').fill(`Buy a bin ${run}`);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  const tasks = page.getByRole('list', { name: `Garage odds and ends ${run}` }).getByRole('listitem');
  await expect(tasks).toHaveText([`Buy a bin ${run}`]);
  await page.getByText('1 task, 1 project selected').click();
  await expect(tasks.first()).toBeFocused();
  await page.keyboard.press('Space');
  await expect(tasks).toHaveCount(0);
  await expect(page.getByText('No tasks yet.')).toBeVisible();

  // A path reloads to the same place.
  await page.reload();
  await expect(treeItem(page, `Garage odds and ends ${run}`)).toHaveAttribute('aria-selected', 'true');
});

test('a sidebar with more items than fit scrolls above its buttons, which stay in place', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { folderId } = await phone.createFolder(`Bookshelf ${run}`, { position: 'a6' });
  for (let i = 1; i <= 12; i++) await phone.createProject(`Volume ${i} read ${run}`, { folderId, position: `a${i.toString(36)}` });
  await page.setViewportSize({ width: 1280, height: 320 });
  await signIn(page);
  await openProjectsAt(page, folderId, `Bookshelf ${run}`);

  const newProject = page.getByRole('button', { name: 'New project' });
  const list = async () => (await sidebar(page).boundingBox())!;
  const bottomOf = (box: { y: number; height: number }) => box.y + box.height;
  for (const [key, edge] of [
    ['Home', 'first'],
    ['End', 'last'],
  ] as const) {
    await page.keyboard.press(key);
    const item = sidebar(page).getByRole('treeitem')[edge]();
    await expect(item).toBeFocused();
    // Scrolling goes by whole pixels, which can leave part of one cut off.
    await expect(item).toBeInViewport({ ratio: 0.9 });
    await expect(newProject).toBeInViewport({ ratio: 1 });
    expect(bottomOf((await item.boundingBox())!)).toBeLessThanOrEqual(bottomOf(await list()) + 1);
    expect(bottomOf(await list())).toBeLessThanOrEqual((await newProject.boundingBox())!.y);
  }
});

test('a new task goes after tasks that two devices gave the same position', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const shed = `Shed ${run}`;
  const { projectId } = await phone.createProject(shed, { position: 'a7' });
  await phone.createTask(projectId, `Oil the hinges ${run}`, 'a1');
  await phone.createTask(projectId, `Fix the lock ${run}`, 'a1');
  await phone.createTask(projectId, `Paint the door ${run}`, 'a2');
  await signIn(page);
  await openProjectsAt(page, projectId, shed);
  const tasks = page.getByRole('list', { name: shed }).getByRole('listitem');
  await expect(tasks).toHaveCount(3);

  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('n');
  await page.keyboard.type(`Sweep the floor ${run}`);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');

  await expect(tasks).toHaveCount(4);
  await expect(tasks.nth(2)).toHaveText(`Sweep the floor ${run}`);
  await expect(tasks.nth(3)).toHaveText(`Paint the door ${run}`);
});

test('a task completed elsewhere while being edited keeps the edit and leaves the outline usable', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const loft = `Loft ${run}`;
  const { projectId } = await phone.createProject(loft, { position: 'a8' });
  const { taskId } = await phone.createTask(projectId, `clear loft ${run}`, 'a0');
  await phone.createTask(projectId, `Insulate the loft ${run}`, 'a1');
  await signIn(page);
  await openProjectsAt(page, projectId, loft);
  const tasks = page.getByRole('list', { name: loft }).getByRole('listitem');
  await expect(tasks).toHaveCount(2);

  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByLabel('Title').fill(`Clear out the loft ${run}`);
  await phone.complete(taskId);

  await expect(tasks).toHaveText([`Insulate the loft ${run}`]);
  await expect(page.getByLabel('Title')).toHaveCount(0);
  await expect(page.locator('main [tabindex="0"]')).toHaveCount(1);
  await expect.poll(async () => (await server.task(taskId))?.title).toBe(`Clear out the loft ${run}`);
});

test('a mangled address still opens the app', async ({ page }) => {
  await signIn(page);
  // The app server answers this path with the app; the Vite dev server used here refuses it, so go there in-page.
  await page.evaluate(() => {
    history.pushState(null, '', '/projects/100%');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: 'Projects', level: 2 })).toBeVisible();
  await expect(page.getByText('Select a project in the sidebar')).toBeVisible();
});

test('a project created offline survives a reload and reaches the server on reconnection', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { folderId } = await phone.createFolder(`Errands ${run}`, { position: 'a2' });
  await signIn(page);
  await openProjectsAt(page, folderId, `Errands ${run}`);

  await network.offline();
  await expect(status(page)).toContainText('Offline');
  await page.keyboard.press('n');
  await typeName(page, 'New project name', `Return library books ${run}`);
  await expect(status(page)).toContainText('1 change waiting to upload');

  await page.reload();
  await expect(treeItem(page, `Return library books ${run}`)).toBeVisible();
  expect(findByName(await server.organisation(), `Return library books ${run}`)).toBeUndefined();

  await network.online();
  await expect(status(page)).toContainText('All changes uploaded');
  const errands = findByName(await server.organisation(), `Errands ${run}`);
  expect(errands?.type === 'folder' && errands.children.map((c) => c.name)).toEqual([`Return library books ${run}`]);
});
