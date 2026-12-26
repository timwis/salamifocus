import { expect, test, type Page } from '@playwright/test';
import { OperationName, RepeatMode } from '@salamifocus/domain';
import { SimulatedDevice } from '../support/device.ts';
import { network, otherNetwork } from '../support/network.ts';
import { server } from '../support/server.ts';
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
/** A task in any outline, Projects included, where rows are nested. */
const row = (page: Page, title: string) => page.locator('.task-row').filter({ hasText: title });
const uploaded = (page: Page) => expect(status(page)).toContainText('Online · All changes uploaded');

/** Goes to a task with the keyboard, since clicking its title would edit it. */
async function goToRow(page: Page, title: string) {
  const outline = page.getByRole('main');
  await expect(row(page, title)).toBeVisible();
  while ((await outline.locator('[data-key]:focus').count()) === 0) await page.keyboard.press('Tab');
  await page.keyboard.press('Home');
  const steps = await outline.locator('[data-key]').count();
  for (let i = 0; i < steps && !(await row(page, title).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('ArrowDown');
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
  await page.getByRole('textbox', { name: 'Note' }).fill(note);
  await page.getByRole('textbox', { name: 'Note' }).press('ControlOrMeta+Enter');
}

async function throughApi(name: OperationName, args: object) {
  const result = await server.execute({ opId: crypto.randomUUID(), name, args, actor: { type: 'user', id: 'owner' }, source: 'api' });
  expect(result.outcome).toBe('applied');
}

/** Moves the task at `title` to a project by typing its name. */
async function moveTo(page: Page, title: string, project: string) {
  await goToRow(page, title);
  await page.keyboard.press('p');
  await page.keyboard.type(project);
  await expect(page.getByRole('listbox', { name: 'Matching projects' }).getByRole('option')).toHaveText([project]);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(row(page, title)).toHaveCount(0);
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

test('a change through the API while a desktop is offline is kept, or listed when the desktop replaces it', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const title = `Order the van ${run}`;
  await phone.capture(title);
  await signIn(page);
  await expect(taskRow(page, title)).toBeVisible();
  const taskId = (await server.inbox()).find((t) => t.title === title)!.id;
  await network.offline();
  await expect(status(page)).toContainText('Offline');
  await writeNote(page, title, 'Ask for a long one');
  await throughApi(OperationName.editTaskNote, { taskId, note: 'Any van will do' });
  const renamed = `Order the big van ${run}`;
  await throughApi(OperationName.renameTask, { taskId, title: renamed });

  await network.online();
  await uploaded(page);

  await expect(note(page, renamed)).toHaveAttribute('title', 'Ask for a long one');
  await conflictsButton(page).click();
  await expect(conflictAbout(page, renamed)).toContainText('replaced the one made through api');
  await conflictAbout(page, renamed).getByRole('button', { name: 'Restore what was replaced' }).click();
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await server.task(taskId))?.note).toBe('Any van will do');
});

test('restoring what was replaced returns tasks to where they were put, and sets a repeat again', async ({ page }) => {
  const phone = await SimulatedDevice.signIn();
  const [garden, shed, garage] = [`Garden (${run})`, `Shed (${run})`, `Garage (${run})`];
  const [hedge, borrow, sweep, tools] = [`Trim the hedge (${run})`, `Borrow a trimmer (${run})`, `Sweep the path (${run})`, `Sort the tools (${run})`];
  const [{ projectId }, { projectId: shedId }, { projectId: garageId }] = [
    await phone.createProject(garden, { position: 'a9c' }),
    await phone.createProject(shed, { position: 'a9d' }),
    await phone.createProject(garage, { position: 'a9e' }),
  ];
  const { taskId: hedgeId } = await phone.createTask(projectId, hedge, 'a0');
  const { taskId: borrowId } = await phone.createTask(projectId, borrow, 'a1');
  const { taskId: sweepId } = await phone.createTask(projectId, sweep, 'a2');
  const { taskId: toolsId } = await phone.createTask(projectId, tools, 'a3');
  await phone.repeat(sweepId, RepeatMode.fixed);
  await signIn(page);
  await open(page, `/projects/${projectId}`);
  await expect(row(page, sweep)).toContainText('Repeats monthly');
  await network.offline();
  await expect(status(page)).toContainText('Offline');
  await moveTo(page, borrow, shed);
  await moveTo(page, tools, shed);
  await goToRow(page, sweep);
  await page.keyboard.press('Enter');
  await page.getByRole('radio', { name: 'Doesn’t repeat' }).check();
  await page.keyboard.press('Enter');
  await expect(row(page, sweep)).not.toContainText('Repeats');
  await throughApi(OperationName.nestTask, { taskId: borrowId, parentId: hedgeId, position: 'a0' });
  await throughApi(OperationName.moveTask, { taskId: toolsId, projectId: garageId, position: 'a0' });
  await throughApi(OperationName.setTaskRepeat, { taskId: sweepId, mode: RepeatMode.afterCompletion, timeZone: 'Europe/London' });

  await network.online();
  await uploaded(page);
  await expect(conflictsButton(page)).toHaveText('3 conflicts');
  // One of them is put right by hand first.
  await open(page, `/projects/${shedId}`);
  await moveTo(page, tools, garage);
  await conflictsButton(page).click();
  for (const title of [borrow, sweep, tools]) {
    await conflictAbout(page, title).getByRole('button', { name: 'Restore what was replaced' }).click();
    await expect(conflictAbout(page, title)).toHaveCount(0);
  }
  await page.keyboard.press('Escape');
  await uploaded(page);

  await open(page, `/projects/${projectId}`);
  await expect.poll(() => shownOutline(page, garden)).toEqual(['Trim the hedge', '  Borrow a trimmer', 'Sweep the path']);
  await expect(row(page, sweep)).toContainText('Repeats monthly after completion');
  expect((await server.projects([garageId]))[0]?.tasks.map((t) => t.title)).toEqual([tools]);
  // None of it was refused.
  expect((await server.conflicts()).filter(({ entityId }) => [borrowId, sweepId, toolsId].includes(entityId))).toEqual([]);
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

test('tasks added offline to something deleted or completed elsewhere are kept and listed', async ({ page, browser }) => {
  const phone = await SimulatedDevice.signIn();
  const name = `Bathroom (${run})`;
  const [tiles, choose, grout, sealant] = [`Lay the tiles (${run})`, `Choose tiles (${run})`, `Buy grout (${run})`, `Buy sealant (${run})`];
  const { projectId } = await phone.createProject(name, { position: 'a9b' });
  const { taskId } = await phone.createTask(projectId, tiles, 'a0');
  await phone.createTask(projectId, choose, 'a0', taskId);
  await signIn(page);
  const other = await openOtherDesktop(browser);
  for (const desktop of [page, other]) {
    await open(desktop, `/projects/${projectId}`);
    await expect(row(desktop, choose)).toBeVisible();
  }
  await Promise.all([network.offline(), otherNetwork.offline()]);
  // One desktop adds a prerequisite and another beneath that; the other deletes the task they are for.
  await goToRow(page, choose);
  await page.keyboard.press('n');
  await page.getByLabel('New task title').fill(grout);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(row(page, grout)).toBeVisible();
  await goToRow(other, tiles);
  await other.keyboard.press('Backspace');
  await expect(other.getByRole('button', { name: 'Delete all' })).toBeFocused();
  await other.keyboard.press('Enter');
  await expect(row(other, tiles)).toHaveCount(0);

  await otherNetwork.online();
  await uploaded(other);
  await network.online();
  await uploaded(page);

  for (const desktop of [page, other]) {
    await expect.poll(() => shownOutline(desktop, name)).toEqual(['Buy grout']);
    await conflictsButton(desktop).click();
    await expect(conflictAbout(desktop, grout)).toContainText(`Put in “${tiles}” on the desktop`);
    await expect(conflictAbout(desktop, grout)).toContainText('It was moved out so that it is not lost.');
    await desktop.keyboard.press('Escape');
  }

  // The other way round: what is completed had been added to first, unknown to the desktop that completes it.
  await otherNetwork.offline();
  await expect(status(other)).toContainText('Offline');
  await phone.createTask(projectId, sealant, 'a1', (await server.projects([projectId]))[0]!.tasks[0]!.id);
  await goToRow(other, grout);
  await other.keyboard.press('Space');
  await expect(row(other, grout)).toHaveCount(0);
  await otherNetwork.online();
  for (const desktop of [page, other]) {
    await expect.poll(() => shownOutline(desktop, name)).toEqual(['Buy sealant']);
    await expect(conflictsButton(desktop)).toHaveText(/^[2-9] conflicts$/);
  }
});

test('a desktop restarted while offline loses nothing, and what was edited there and deleted elsewhere can be brought back', async ({ page, browser }) => {
  const phone = await SimulatedDevice.signIn();
  const [hall, stairs, landing] = [`Paint the hall ${run}`, `Paint the stairs ${run}`, `Paint the landing ${run}`];
  for (const title of [hall, stairs, landing]) await phone.capture(title);
  await signIn(page);
  const other = await openOtherDesktop(browser);
  for (const desktop of [page, other]) for (const title of [hall, stairs, landing]) await expect(taskRow(desktop, title)).toBeVisible();
  const hallId = (await server.inbox()).find((t) => t.title === hall)!.id;
  await network.offline();
  await expect(status(page)).toContainText('Offline');
  await rename(page, hall, `${hall} blue`);
  await writeNote(page, stairs, 'Mind the banister');
  await writeNote(page, landing, 'Two coats');
  await expect(note(page, landing)).toBeVisible();
  await goToRow(other, stairs);
  await other.keyboard.press('Backspace');
  await expect(taskRow(other, stairs)).toHaveCount(0);
  await uploaded(other);

  await page.close();
  const restarted = await page.context().newPage();
  // The first upload to arrive is applied, but its answer is lost, so it is sent again.
  let applied = false;
  await restarted.route('**/api/sync/upload', async (route) => {
    if (applied) return route.continue();
    applied = await route.fetch().then((response) => response.ok(), () => false);
    await route.abort();
  });
  await restarted.goto('/');
  await expect(taskRow(restarted, `${hall} blue`)).toBeVisible();
  await expect(status(restarted)).toContainText('Offline');
  await network.online();
  await uploaded(restarted);
  expect(applied).toBe(true);

  for (const desktop of [restarted, other]) {
    await expect(taskRow(desktop, `${hall} blue`)).toBeVisible();
    await expect(note(desktop, landing)).toHaveAttribute('title', 'Two coats');
    await expect(taskRow(desktop, stairs)).toHaveCount(0);
  }
  expect((await server.history(hallId)).map((entry) => entry.operation)).toEqual(['capture_text', 'rename_task']);

  await other.keyboard.press('!');
  await expect(conflictAbout(other, stairs)).toContainText('It is still deleted.');
  await expect(conflictAbout(other, stairs)).toContainText('Notenone → Mind the banister');
  await conflictAbout(other, stairs).getByRole('button', { name: 'Undo the deletion' }).click();
  await expect(conflictAbout(other, stairs)).toHaveCount(0);
  for (const desktop of [restarted, other]) await expect(note(desktop, stairs)).toHaveAttribute('title', 'Mind the banister');
});
