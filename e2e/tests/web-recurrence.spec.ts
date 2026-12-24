import { expect, test, type Page } from '@playwright/test';
import { RepeatMode, successorId } from '@salamifocus/domain';
import { SimulatedDevice } from '../support/device.ts';
import { network } from '../support/network.ts';
import { server } from '../support/server.ts';
import { open, run, signIn } from '../support/web.ts';

// Dates are typed, shown and repeated in the user's own time zone; London is UTC in November.
test.use({ timezoneId: 'Europe/London' });
test.afterEach(() => network.online());

const wednesday = new Date('2026-11-18T09:00:00.000Z');

async function openProject(page: Page, projectId: string) {
  await signIn(page);
  await open(page, `/projects/${projectId}`);
  await page.keyboard.press('2');
  await page.keyboard.press('Tab');
}

/** The tasks with a title in a project, completed ones included, as the server has them. */
async function serverTasks(projectId: string) {
  const [outline] = await server.projects([projectId], 'everything');
  return outline?.tasks.map((t) => ({ title: t.title, completedAt: t.completedAt, dueAt: t.dueAt })) ?? [];
}

test('a task set to repeat monthly is marked, and completing it late creates the next occurrence on its schedule', async ({ page }) => {
  await page.clock.install({ time: wednesday });
  const phone = await SimulatedDevice.signIn();
  const home = `Home admin (${run})`;
  const { projectId } = await phone.createProject(home, { position: 'a9' });
  const { taskId } = await phone.createTask(projectId, `Pay the rent ${run}`, 'a0');
  await phone.setDue(taskId, '2026-11-15T17:00:00.000Z');
  await openProject(page, projectId);
  const rows = page.getByRole('list', { name: home }).getByRole('listitem');
  const rent = rows.filter({ hasText: `Pay the rent ${run}` });

  await expect(rent).toContainText('Due Sun 15 Nov');

  // Repeat is the field after the due date; the arrow keys choose how.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
  const repeat = page.getByRole('radiogroup', { name: 'Repeat' });
  await expect(repeat).toBeFocused();
  await expect(repeat.getByRole('radio', { name: 'Doesn’t repeat' })).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(repeat.getByRole('radio', { name: 'Monthly on schedule' })).toBeChecked();
  // It says where the task goes next if it is done now: the 15th of the coming months, however late this one is.
  await expect(repeat).toHaveAccessibleDescription('Next due Tue 15 Dec, then Fri 15 Jan 2027, Mon 15 Feb 2027');
  await page.keyboard.press('ArrowRight');
  await expect(repeat).toHaveAccessibleDescription('Done today, next due Fri 18 Dec');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(rent).toContainText('Repeats monthly');
  await expect.poll(async () => (await server.task(taskId))?.repeat).toEqual({ mode: 'fixed', timeZone: 'Europe/London', day: null });

  // Done three days late: the next one is still due on the 15th.
  await expect(rent).toBeFocused();
  await page.keyboard.press('Space');
  await expect(rows).toHaveCount(1);
  await expect(rent).toContainText('Due Tue 15 Dec');
  await expect(rent).toContainText('Repeats monthly');
  await expect(rent).toBeFocused();
  await expect.poll(() => serverTasks(projectId)).toEqual([
    { title: `Pay the rent ${run}`, completedAt: expect.stringMatching(/^2026-11-18T09:00:/), dueAt: '2026-11-15T17:00:00.000Z' },
    { title: `Pay the rent ${run}`, completedAt: null, dueAt: '2026-12-15T17:00:00.000Z' },
  ]);

  // The completed occurrence stays under Everything, with when it was done.
  await page.keyboard.press('v');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Completed Wed 18 Nov 09:00');
  await expect(rows.first()).toContainText('Repeats monthly');
});

test('the same occurrence completed offline here and on the phone has one next occurrence', async ({ page }) => {
  await page.clock.install({ time: wednesday });
  const phone = await SimulatedDevice.signIn();
  const personal = `Personal (${run})`;
  const { projectId } = await phone.createProject(personal, { position: 'a9V' });
  const { taskId } = await phone.createTask(projectId, `Get a haircut ${run}`, 'a0');
  await phone.defer(taskId, '2026-11-01T00:00:00.000Z');
  await phone.repeat(taskId, RepeatMode.afterCompletion);
  await openProject(page, projectId);
  const rows = page.getByRole('list', { name: personal }).getByRole('listitem');
  await expect(rows).toContainText(['Repeats monthly after completion']);

  await network.offline();
  await page.keyboard.press('ArrowDown');
  await expect(rows).toBeFocused();
  await page.keyboard.press('Space');
  // Shown at once, while offline: a month after today.
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(['Deferred until Fri 18 Dec']);
  await phone.complete(taskId, '2026-11-17T12:00:00.000Z');
  await network.online();

  // The phone's completion came first, so it stands, and so does the one next occurrence it made.
  const next = await successorId(taskId);
  await expect.poll(async () => (await server.task(next))?.deferUntil).toBe('2026-12-17T00:00:00.000Z');
  await expect(rows).toContainText(['Deferred until Thu 17 Dec']);
  await expect(rows).toHaveCount(1);
  expect((await serverTasks(projectId)).map((t) => t.completedAt)).toEqual(['2026-11-17T12:00:00.000Z', null]);
});

test('marking a completed occurrence unfinished takes away its untouched next one, and asks when it has changed', async ({ page }) => {
  await page.clock.install({ time: wednesday });
  const phone = await SimulatedDevice.signIn();
  const home = `Bills (${run})`;
  const { projectId } = await phone.createProject(home, { position: 'a9k' });
  const { taskId: water } = await phone.createTask(projectId, `Pay the water bill ${run}`, 'a0');
  const { taskId: phoneBill } = await phone.createTask(projectId, `Pay the phone bill ${run}`, 'a1');
  for (const taskId of [water, phoneBill]) {
    await phone.setDue(taskId, '2026-11-20T17:00:00.000Z');
    await phone.repeat(taskId, RepeatMode.fixed);
    await phone.complete(taskId, '2026-11-18T08:00:00.000Z');
  }
  // The phone bill's next occurrence has been worked on since.
  await phone.rename(await successorId(phoneBill), `Pay the phone bill (new tariff) ${run}`);
  await openProject(page, projectId);
  await page.keyboard.press('v');
  const rows = page.getByRole('list', { name: home }).getByRole('listitem');
  await expect(rows).toHaveCount(4);

  // Untouched: reopening the water bill takes its next occurrence away.
  await page.keyboard.press('ArrowDown');
  await expect(rows.first()).toContainText('Completed Wed 18 Nov 08:00');
  await page.keyboard.press('Space');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).not.toContainText('Completed');
  await expect.poll(async () => server.task(await successorId(water))).toBeNull();

  // Changed: reopening the phone bill asks first, and Escape leaves it completed.
  await page.keyboard.press('ArrowDown');
  const bill = rows.filter({ hasText: `Pay the phone bill ${run}` });
  await expect(bill).toBeFocused();
  await page.keyboard.press('Space');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText('Its next occurrence has been changed since, so it will stay.');
  await expect(ask.getByRole('button', { name: 'Reopen and keep both' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(bill).toBeFocused();
  await expect(bill).toContainText('Completed');

  // Tab reaches Cancel, which keeps focus while a sync redraws the outline.
  await page.keyboard.press('Space');
  await expect(ask.getByRole('button', { name: 'Reopen and keep both' })).toBeFocused();
  await page.keyboard.press('Tab');
  const cancel = ask.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeFocused();
  await phone.rename(water, `Pay the water bill (direct debit) ${run}`);
  await expect(rows.first()).toContainText('direct debit');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(ask).toHaveCount(0);
  await expect(bill).toContainText('Completed');

  await page.keyboard.press('Space');
  await expect(ask.getByRole('button', { name: 'Reopen and keep both' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(ask).toHaveCount(0);
  await expect(bill).not.toContainText('Completed');
  await expect(bill).toBeFocused();
  await expect(rows).toHaveCount(3);
  await expect.poll(async () => (await server.task(phoneBill))?.completedAt).toBeNull();
  expect((await server.task(await successorId(phoneBill)))?.title).toBe(`Pay the phone bill (new tariff) ${run}`);
});

test('the reopen prompt goes away, and arrow keys move focus again, when its task leaves the outline', async ({ page }) => {
  await page.clock.install({ time: wednesday });
  const phone = await SimulatedDevice.signIn();
  const home = `Utilities (${run})`;
  const { projectId } = await phone.createProject(home, { position: 'a9s' });
  const { projectId: elsewhere } = await phone.createProject(`Old flat (${run})`, { position: 'a9t' });
  const { taskId: gas } = await phone.createTask(projectId, `Pay the gas bill ${run}`, 'a0');
  await phone.setDue(gas, '2026-11-20T17:00:00.000Z');
  await phone.repeat(gas, RepeatMode.fixed);
  await phone.complete(gas, '2026-11-18T08:00:00.000Z');
  await phone.rename(await successorId(gas), `Pay the gas bill (meter read) ${run}`);
  await phone.createTask(projectId, `Read the meter ${run}`, 'a5');
  await openProject(page, projectId);
  await page.keyboard.press('v');
  const rows = page.getByRole('list', { name: home }).getByRole('listitem');
  await expect(rows).toHaveCount(3);

  await page.keyboard.press('ArrowDown');
  await expect(rows.first()).toContainText('Completed');
  await page.keyboard.press('Space');
  const ask = page.getByRole('alertdialog');
  await expect(ask.getByRole('button', { name: 'Reopen and keep both' })).toBeFocused();
  await phone.move(gas, elsewhere);

  await expect(rows).toHaveCount(2);
  await expect(ask).toHaveCount(0);
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
});

test('reopening a task beneath a completed repeating one names that task when its next occurrence has changed', async ({ page }) => {
  await page.clock.install({ time: wednesday });
  const phone = await SimulatedDevice.signIn();
  const car = `Car (${run})`;
  const { projectId } = await phone.createProject(car, { position: 'a9u' });
  const { taskId: service } = await phone.createTask(projectId, `Service the car ${run}`, 'a0');
  const { taskId: book } = await phone.createTask(projectId, `Book the garage ${run}`, 'a0', service);
  await phone.setDue(service, '2026-11-20T17:00:00.000Z');
  await phone.repeat(service, RepeatMode.fixed);
  await phone.complete(book, '2026-11-17T08:00:00.000Z');
  await phone.complete(service, '2026-11-18T08:00:00.000Z');
  await phone.rename(await successorId(service), `Service the car (and MOT) ${run}`);
  await openProject(page, projectId);
  await page.keyboard.press('v');
  const rows = page.getByRole('list', { name: car }).getByRole('listitem');
  await expect(rows).toHaveCount(4);

  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toContainText(`Book the garage ${run}`);
  await page.keyboard.press('Space');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText(
    `This reopens “Service the car ${run}” too, whose next occurrence has been changed since, so it will stay. Reopen them as well?`,
  );
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  expect((await server.task(book))?.completedAt).not.toBeNull();
});
