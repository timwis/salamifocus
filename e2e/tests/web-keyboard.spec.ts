import { expect, test, type Locator, type Page } from '@playwright/test';
import { Visibility } from '@salamifocus/domain';
import { SimulatedDevice } from '../support/device.ts';
import { password } from '../support/env.ts';
import { server } from '../support/server.ts';
import { run, shownOutline } from '../support/web.ts';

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

test('a capture is processed, planned, reorganised, flagged and completed without the mouse', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  await emptyInbox(phone);
  const home = `Household (${run})`;
  const { folderId } = await phone.createFolder(home, { position: 'a8v' });
  const kitchen = `Kitchen repainted (${run})`;
  const { projectId } = await phone.createProject(kitchen, { folderId });
  await phone.createProject(`Study tidied (${run})`, { folderId, position: 'a1' });
  const { tagId: errands } = await phone.createTag(`@Hardware shop (${run})`, { position: 'a8v' });
  const { tagId: indoors } = await phone.createTag(`@Indoors (${run})`, { position: 'a8w' });
  const walls = `Paint the walls (${run})`;
  const { taskId: wallsId } = await phone.createTask(projectId, walls);
  await phone.tagTask(wallsId, indoors);
  const heading = (name: string) => outline(page).getByRole('heading', { level: 2, name });

  await signInByKeyboard(page);
  await expect(outline(page).locator('.outline')).toBeFocused();

  // Choose the folder Personal shows, by typing its name.
  await press(page, ',');
  await expect(page.getByLabel('Personal folder')).toBeFocused();
  await page.keyboard.type(home);
  await press(page, 'Escape');
  await expect.poll(async () => (await server.settings()).folders.personal).toBe(folderId);

  // Capture two items from another perspective, then go to the Inbox to process them.
  await press(page, '7', 'c');
  const paint = `Buy paint (${run})`;
  const colour = `Choose a colour (${run})`;
  for (const title of ['paint', `Choose a colour (${run})`]) {
    await page.keyboard.type(title);
    await press(page, 'Enter');
  }
  await press(page, 'Escape');
  await expect(heading('Forecast')).toBeVisible();
  await press(page, '1');
  await expect(row(page, 'paint')).toBeFocused();

  // Reword the first, then Tab on to its project, tags and defer date.
  await press(page, 'Enter', 'ControlOrMeta+a');
  await page.keyboard.type(paint);
  await press(page, 'Tab');
  await page.keyboard.type(`kitchen repainted (${run})`);
  await press(page, 'Enter', 'Tab');
  await page.keyboard.type(`hardware shop (${run})`);
  await press(page, 'Enter', 'Tab');
  await expect(page.getByLabel('Defer until')).toBeFocused();
  await page.keyboard.type('1 week');
  await press(page, 'Enter');

  // It leaves the Inbox, and the other item is ready to be processed. Once it goes too, the empty Inbox keeps focus.
  await expect(row(page, paint)).toHaveCount(0);
  await expect(row(page, colour)).toBeFocused();
  await press(page, 'p');
  await page.keyboard.type(`kitchen repainted (${run})`);
  await press(page, 'Enter', 'Tab');
  await page.keyboard.type(`indoors (${run})`);
  await press(page, 'Enter', 'Enter');
  await expect(row(page, colour)).toHaveCount(0);
  await expect(outline(page).locator('.outline')).toBeFocused();

  // In Projects, go from region to region: the navigation, the sidebar, then the outline.
  await press(page, 'Shift+Tab');
  await expect(perspective(page, 'Inbox')).toBeFocused();
  await press(page, 'ArrowDown');
  await expect(perspective(page, 'Projects')).toBeFocused();
  await press(page, 'Enter');
  await expect(page.getByRole('tree', { name: 'Folders and projects' }).locator(':focus')).toHaveCount(1);
  await press(page, 'Home');
  // Other tests share the sidebar, so go down it until the project is reached.
  while (!(await sidebarItem(page, kitchen).evaluate((item) => item === document.activeElement))) await press(page, 'ArrowDown');
  await expect.poll(() => shownOutline(page, kitchen)).toEqual(['Paint the walls', 'Buy paint', 'Choose a colour']);
  await expect(row(page, paint)).toContainText('Deferred until');
  await press(page, 'Tab');
  await expect(outline(page).getByRole('heading', { name: kitchen })).toBeFocused();

  // Buying the paint and choosing its colour both come before painting. Choosing is then put beneath buying.
  await press(page, 'ArrowDown', 'ArrowDown', ']');
  await press(page, 'ArrowDown', ']');
  await expect.poll(() => shownOutline(page, kitchen)).toEqual(['Paint the walls', '  Buy paint', '  Choose a colour']);
  await press(page, ']');
  await expect.poll(() => shownOutline(page, kitchen)).toEqual(['Paint the walls', '  Buy paint', '    Choose a colour']);
  await expect(row(page, colour)).toBeFocused();
  await press(page, '[');
  const planned = ['Paint the walls', '  Buy paint', '  Choose a colour'];
  await expect.poll(() => shownOutline(page, kitchen)).toEqual(planned);
  await expect(row(page, walls)).toContainText('Blocked');

  // Flag it, and find it in Flagged, where the deferred and blocked tasks are not.
  await press(page, 'f');
  await expect(page.getByRole('button', { name: `Flag ${colour}` })).toHaveAttribute('aria-pressed', 'true');
  await press(page, '6');
  await expect(heading('Flagged')).toBeVisible();
  await expect(row(page, colour)).toBeVisible();
  await expect(row(page, paint)).toHaveCount(0);

  // In Personal it is the only thing to do. Completing it empties its group and the sidebar, and focus stays put.
  await press(page, '4');
  await expect(heading('Personal')).toBeVisible();
  await expect(sidebarItem(page, `@Indoors (${run})`)).toBeFocused();
  await expect(outline(page).locator('li.task-row')).toHaveCount(1);
  await press(page, 'Tab', 'ArrowDown');
  await expect(row(page, colour)).toBeFocused();
  await press(page, 'Space');
  await expect(outline(page).locator('li.task-row')).toHaveCount(0);
  await expect(outline(page).locator('.outline')).toBeFocused();
  await press(page, 'Shift+Tab');
  await expect(page.getByRole('tree', { name: 'Tags with available tasks' })).toBeFocused();

  // Buy the paint today after all: clear its defer date, and it can be done. That leaves the walls to paint.
  await press(page, '2');
  await expect.poll(() => shownOutline(page, kitchen)).toEqual(['Paint the walls', '  Buy paint']);
  await press(page, 'Tab');
  await expect(outline(page).getByRole('heading', { name: kitchen })).toBeFocused();
  await press(page, 'ArrowDown', 'ArrowDown');
  await expect(row(page, paint)).toBeFocused();
  await press(page, 'Enter', 'Tab', 'Tab', 'Tab');
  await expect(page.getByLabel('Defer until')).toBeFocused();
  await press(page, 'ControlOrMeta+a', 'Backspace', 'Enter');
  await expect(row(page, paint)).not.toContainText('Deferred until');
  await press(page, '4');
  await expect(sidebarItem(page, `@Hardware shop (${run})`)).toBeFocused();
  await press(page, 'Tab', 'ArrowDown');
  await expect(row(page, paint)).toBeFocused();
  await press(page, 'Space');
  await expect(row(page, walls)).toBeFocused();
  await press(page, 'Space');
  await expect(outline(page).locator('li.task-row')).toHaveCount(0);

  await expect(page.getByRole('status').first()).toContainText('All changes uploaded');
  const captured = (await server.projects([projectId], Visibility.everything))[0]!.tasks;
  expect(captured.map((t) => [t.title, t.depth, t.completedAt !== null])).toEqual([
    [walls, 1, true],
    [paint, 2, true],
    [colour, 2, true],
  ]);
  const bought = await server.task(captured[1]!.id);
  expect([bought?.capture?.text, bought?.tags.map((t) => t.id), bought?.deferUntil]).toEqual(['paint', [errands], null]);
});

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

test('moves pressed in quick succession each count, in the outline and the sidebar', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { folderId } = await phone.createFolder(`Bakery (${run})`, { position: 'a7z' });
  const sourdough = `Sourdough perfected (${run})`;
  const { projectId } = await phone.createProject(sourdough, { folderId, position: 'a0' });
  await phone.createProject(`Oven repaired (${run})`, { folderId, position: 'a1' });
  await phone.createProject(`Stall booked (${run})`, { folderId, position: 'a2' });
  for (const [i, title] of ['Feed the starter', 'Weigh the flour', 'Mix the dough', 'Shape the loaves', 'Heat the oven'].entries()) {
    await phone.createTask(projectId, `${title} (${run})`, `a${i}`);
  }
  await signInByKeyboard(page, `/projects/${projectId}`);
  await expect(row(page, `Heat the oven (${run})`)).toBeVisible();
  await press(page, 'Tab', 'ArrowDown');
  await expect(row(page, `Feed the starter (${run})`)).toBeFocused();

  await press(page, 'Alt+ArrowDown', 'Alt+ArrowDown', 'Alt+ArrowDown');
  await expect.poll(() => shownOutline(page, sourdough)).toEqual(['Weigh the flour', 'Mix the dough', 'Shape the loaves', 'Feed the starter', 'Heat the oven']);
  await expect(row(page, `Feed the starter (${run})`)).toBeFocused();
  await press(page, 'Alt+ArrowUp', 'Alt+ArrowUp', ']');
  const nested = ['Weigh the flour', '  Feed the starter', 'Mix the dough', 'Shape the loaves', 'Heat the oven'];
  await expect.poll(() => shownOutline(page, sourdough)).toEqual(nested);
  await expect.poll(async () => (await server.projects([projectId]))[0]?.tasks.map((t) => `${'  '.repeat(t.depth - 1)}${t.title.replace(` (${run})`, '')}`)).toEqual(nested);

  await press(page, 'Shift+Tab');
  await expect(sidebarItem(page, sourdough)).toBeFocused();
  await press(page, 'Alt+ArrowDown', 'Alt+ArrowDown');
  const projects = () => page.getByRole('treeitem', { name: new RegExp(`(perfected|repaired|booked) \\(${run}\\)$`) }).allTextContents();
  await expect.poll(projects).toEqual([`Oven repaired (${run})`, `Stall booked (${run})`, sourdough]);
  await expect(sidebarItem(page, sourdough)).toBeFocused();
});

for (const { system, platform, movesWithAlt } of [
  { system: 'macOS', platform: 'MacIntel', movesWithAlt: true },
  { system: 'Linux', platform: 'Linux x86_64', movesWithAlt: false },
]) {
  test(`on ${system}, ] and [ indent and outdent, and the browser keeps its own keys for Back and Forward`, async ({ page }) => {
    await page.addInitScript((platform) => {
      Object.defineProperty(navigator, 'platform', { get: () => platform });
      // Which arrow presses the app took for itself, once it has had its turn.
      const taken: string[] = [];
      Object.assign(window, { taken });
      window.addEventListener('load', () =>
        window.addEventListener('keydown', (e) => e.defaultPrevented && taken.push([e.altKey && 'Alt', e.metaKey && 'Meta', e.key].filter(Boolean).join('+'))),
      );
    }, platform);
    const taken = () => page.evaluate(() => (window as unknown as { taken: string[] }).taken.splice(0));
    const phone = await SimulatedDevice.signIn();
    const band = `Band booked for ${system} (${run})`;
    const { projectId } = await phone.createProject(band, { position: movesWithAlt ? 'a7u1' : 'a7u2' });
    await phone.createTask(projectId, `Ask for quotes (${run})`, 'a0');
    await phone.createTask(projectId, `Hear them play (${run})`, 'a1');
    await signInByKeyboard(page, `/projects/${projectId}`);
    await expect(row(page, `Hear them play (${run})`)).toBeVisible();
    await expect(sidebarItem(page, band)).toBeFocused();
    await press(page, 'Meta+ArrowLeft', 'Meta+ArrowRight', 'Alt+ArrowLeft', 'Alt+ArrowRight');
    expect(await taken()).toEqual(movesWithAlt ? ['Alt+ArrowLeft', 'Alt+ArrowRight'] : []);
    // Alt+→ may have moved it into a folder above; put it back.
    if (movesWithAlt) await press(page, '[');

    const flat = ['Ask for quotes', 'Hear them play'];
    const nested = ['Ask for quotes', '  Hear them play'];
    await press(page, 'Tab', 'End');
    await expect(row(page, `Hear them play (${run})`)).toBeFocused();
    await press(page, ']');
    await expect.poll(() => shownOutline(page, band)).toEqual(nested);
    await press(page, '[');
    await expect.poll(() => shownOutline(page, band)).toEqual(flat);
    await taken();
    await press(page, 'Alt+ArrowRight');
    expect(await taken()).toEqual(movesWithAlt ? ['Alt+ArrowRight'] : []);
    await expect.poll(() => shownOutline(page, band)).toEqual(movesWithAlt ? nested : flat);
  });
}

test('rows are compact, with the project, tags and dates in that order, grouped beneath full tag paths', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { folderId } = await phone.createFolder(`Allotment (${run})`, { position: 'a8t' });
  const { projectId } = await phone.createProject(`Cold frame built (${run})`, { folderId });
  const { tagId: computer } = await phone.createTag(`@Potting bench (${run})`, { position: 'a8t' });
  const { tagId: tired } = await phone.createTag(`Half asleep (${run})`, { parentId: computer });
  const { tagId: shop } = await phone.createTag(`Seed shop (${run})`, { position: 'a8u' });
  const { taskId } = await phone.createTask(projectId, `Order seed potatoes (${run})`, 'a0');
  for (const tagId of [tired, shop]) await phone.tagTask(taskId, tagId);
  await phone.defer(taskId, '2026-01-05T09:00:00.000Z');
  await phone.setDue(taskId, '2099-03-01T17:00:00.000Z');
  await phone.createTask(projectId, `Sweep the path (${run})`, 'a1');
  await phone.designateFolder('personal', folderId);

  await signInByKeyboard(page, '/personal');
  const path = `@Potting bench (${run}) : Half asleep (${run})`;
  await expect(outline(page).getByRole('heading', { level: 3 })).toHaveText([path, `Seed shop (${run})`, 'Untagged']);
  const potatoes = page.getByRole('list', { name: path }).getByRole('listitem');
  await expect(potatoes.locator('.task-meta > *')).toHaveText([
    `Cold frame built (${run})`,
    `Half asleep (${run})`,
    `Seed shop (${run})`,
    /^Deferred until /,
    /^Due /,
  ]);

  // As in the reference screenshots: a title over one line of details, and denser sidebar rows, nested by indenting.
  const height = async (locator: Locator) => (await locator.boundingBox())!.height;
  expect(await height(potatoes)).toBeLessThan(50);
  expect(await height(sidebarItem(page, `@Potting bench (${run})`))).toBeLessThan(26);
  const nameLeft = async (name: string) => (await sidebarItem(page, name).locator('.name').boundingBox())!.x;
  expect(await nameLeft(`Half asleep (${run})`)).toBeGreaterThan(await nameLeft(`@Potting bench (${run})`));
});

test('? shows the shortcuts over any region, and closing them goes back to it', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const { projectId } = await phone.createProject(`Bicycle serviced (${run})`, { position: 'a7v5' });
  const task = `Degrease the chain (${run})`;
  const { taskId } = await phone.createTask(projectId, task);
  await signInByKeyboard(page, `/projects/${projectId}`);
  await expect(row(page, task)).toBeVisible();
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });

  await expect(sidebarItem(page, `Bicycle serviced (${run})`)).toBeFocused();
  await press(page, '?');
  await expect(shortcuts).toContainText('Capture to the Inbox');
  await press(page, '?');
  await expect(shortcuts).toBeHidden();
  await expect(sidebarItem(page, `Bicycle serviced (${run})`)).toBeFocused();

  // Keys pressed while reading them do nothing to the task behind.
  await press(page, 'Tab', 'ArrowDown', '?', 'd', 'f', '1');
  await expect(shortcuts).toBeVisible();
  await press(page, 'Escape');
  await expect(shortcuts).toBeHidden();
  await expect(row(page, task)).toBeFocused();
  expect((await server.history(taskId)).map((e) => e.operation)).toEqual(['create_task']);

  // While typing, it is just a question mark.
  await press(page, 'Enter', 'End');
  await page.keyboard.type('?');
  await expect(page.getByLabel('Title')).toHaveValue(`${task}?`);
  await expect(shortcuts).toBeHidden();
});

test('moving on straight after closing a dialog is not undone when the browser reports it closed', async ({ page }) => {
  // Browsers send the close event a moment after closing the dialog; a busy one takes longer.
  await page.addInitScript(() => {
    const late = new WeakSet<Event>();
    window.addEventListener(
      'close',
      (event) => {
        if (late.has(event)) return;
        event.stopImmediatePropagation();
        const again = new Event('close');
        late.add(again);
        setTimeout(() => {
          event.target?.dispatchEvent(again);
          const { dataset } = document.documentElement;
          dataset.closed = String(Number(dataset.closed ?? 0) + 1);
        }, 500);
      },
      true,
    );
  });
  const phone = await SimulatedDevice.signIn();
  const { projectId } = await phone.createProject(`Tent mended (${run})`, { position: 'a7v6' });
  const task = `Patch the groundsheet (${run})`;
  await phone.createTask(projectId, task);
  await signInByKeyboard(page, `/projects/${projectId}`);
  await expect(row(page, task)).toBeVisible();
  await expect(sidebarItem(page, `Tent mended (${run})`)).toBeFocused();

  await press(page, ',', 'Escape', 'Tab', 'ArrowDown');
  await expect(row(page, task)).toBeFocused();
  await expect(page.locator('html[data-closed="1"]')).toHaveCount(1);
  await expect(row(page, task)).toBeFocused();

  await press(page, 'h', 'Escape', 'Shift+Tab');
  await expect(sidebarItem(page, `Tent mended (${run})`)).toBeFocused();
  await expect(page.locator('html[data-closed="2"]')).toHaveCount(1);
  await expect(sidebarItem(page, `Tent mended (${run})`)).toBeFocused();
});
