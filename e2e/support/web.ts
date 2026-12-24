import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { password, ports } from './env.ts';

/** A suffix that keeps this run's records apart from earlier runs against the same stack. */
export const run = Date.now().toString(36);

export async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
}

/** Signs in on a second desktop, with its own copy of the data and its own connection (`otherNetwork`). */
export async function openOtherDesktop(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: `http://127.0.0.1:${ports.otherWeb}` });
  const page = await context.newPage();
  await signIn(page);
  return page;
}

/** Opens an address in the signed-in app, and waits until it is ready for keys: focus starts in one of its regions. */
export async function open(page: Page, path: string) {
  await page.goto(path);
  await expect(page.locator('[data-region] :focus')).toHaveCount(1);
}

export const status = (page: Page) => page.getByRole('status');
export const sidebar = (page: Page) => page.getByRole('tree', { name: 'Folders and projects' });
export const treeItem = (page: Page, name: string) => sidebar(page).getByRole('treeitem', { name, exact: true });
export const tagSidebar = (page: Page) => page.getByRole('tree', { name: 'Tags' });
export const tagItem = (page: Page, name: string) => tagSidebar(page).getByRole('treeitem', { name, exact: true });

/** The names in a sidebar tree that belong to this run, top to bottom, with their nesting level. */
export async function sidebarOutline(page: Page, tree: Locator = sidebar(page)): Promise<string[]> {
  // Read in one go: rows can come and go meanwhile.
  const rows = await tree
    .getByRole('treeitem')
    .evaluateAll((items) => items.map((item) => ({ name: item.textContent ?? '', level: Number(item.getAttribute('aria-level')) })));
  return rows.filter((row) => row.name.endsWith(run)).map((row) => `${'  '.repeat(row.level - 1)}${row.name.replace(` ${run}`, '')}`);
}

/** A project's rows as shown, children indented beneath their parents, without this run's suffix. */
export async function shownOutline(page: Page, project: string): Promise<string[]> {
  return page
    .getByRole('list', { name: project })
    .getByRole('listitem')
    .evaluateAll(
      (rows, suffix) =>
        rows.map((row) => {
          // Rows have no level where the outline is not the project's own order, as under Available.
          const level = Number(row.getAttribute('aria-level') ?? 1);
          const title = row.querySelector('.task-title')?.textContent ?? '';
          return `${'  '.repeat(level - 1)}${title.replace(` (${suffix})`, '').replace(` ${suffix}`, '')}`;
        }),
      run,
    );
}
