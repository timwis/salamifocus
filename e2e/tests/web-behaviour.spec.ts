import { expect, test, type Page } from '@playwright/test';
import { OperationName, untaggedId, type OperationMetadata } from '@salamifocus/domain';
import { connect } from '../../server/src/db.ts';
import { comparable, expectedCreated, loadScenarios, ownForecast, seed, unseed, type Example, type ExpectedPerspective, type Ids } from '../../server/test/behaviour.ts';
import { databaseUrl } from '../support/env.ts';
import { signIn } from '../support/web.ts';

// The shared behaviour fixtures (fixtures/README.md), checked through the real
// web client: records reach it by sync and it works out the rest locally.

const sql = connect(databaseUrl, { max: 1 });
test.afterAll(() => sql.end());

interface ShownRow {
  key: string;
  level: string | null;
  unavailable: string;
}

async function shownRows(page: Page) {
  return page.locator('[data-region="outline"] ul.tasks').evaluateAll((lists) =>
    lists.map((list) => ({
      group: (list as HTMLElement).dataset.group ?? '',
      rows: [...list.querySelectorAll<HTMLElement>('li.task-row')].map(
        (row): ShownRow => ({ key: row.dataset.key ?? '', level: row.getAttribute('aria-level'), unavailable: row.dataset.unavailable ?? '' }),
      ),
    })),
  );
}

/** The sidebar's entries, in the fixtures' terms. */
async function shownSidebar(page: Page, ids: Ids) {
  const items = await page
    .locator('[data-region="sidebar"] [role="treeitem"]')
    .evaluateAll((rows) => rows.map((row) => ({ key: (row as HTMLElement).dataset.key ?? '', level: Number(row.getAttribute('aria-level')) })));
  return items.map(({ key, level }) => ({ id: ids.name(key) ?? key, depth: level }));
}

/** What the outline shows, in the fixtures' terms, and the availability each row shows. */
async function shown(page: Page, ids: Ids, onlySeeded = false) {
  const name = (uuid: string) => ids.name(uuid) ?? uuid;
  const lists = await shownRows(page);
  const unavailable: Record<string, string[]> = {};
  const groups: ExpectedPerspective['groups'] = lists.map(({ group, rows }) => ({
    id: name(group),
    tasks: rows.flatMap((row) => {
      const uuid = row.key.slice(row.key.lastIndexOf('/') + 1);
      if (onlySeeded && ids.name(uuid) === undefined) return [];
      const id = name(uuid);
      unavailable[id] = row.unavailable.split(' ').filter(Boolean);
      return [{ id, depth: row.level === null ? 1 : Number(row.level) }];
    }),
  }));
  return { groups, unavailable };
}

/** Forecast's headings and what each holds, in the fixtures' terms, with only the example's own tasks. */
async function shownForecast(page: Page, ids: Ids) {
  const sections = await page.locator('[data-region="outline"] [data-section]').evaluateAll((elements) =>
    elements.map((section) => {
      const tasks = (kind: string) =>
        [...section.querySelectorAll<HTMLElement>(`ul.tasks[data-group$="/${kind}"] li.task-row`)].map((row) => {
          const key = row.dataset.key ?? '';
          return key.slice(key.lastIndexOf('/') + 1);
        });
      return { id: (section as HTMLElement).dataset.section ?? '', due: tasks('due'), deferred: tasks('deferred') };
    }),
  );
  return ownForecast(sections, ids);
}

/** Completes a task from its project's outline, and returns the tasks the client itself wrote for that, as it uploads them. */
async function complete(page: Page, taskId: string, example: Example, ids: Ids) {
  const task = example.records.tasks?.find((t) => ids.uuid(t.id) === taskId);
  await page.goto(`/projects/${ids.uuid(task?.project_id as string)}`);
  const uploaded = page.waitForRequest((request) => request.url().endsWith('/api/sync/upload') && operationOf(request.postDataJSON()) === OperationName.completeTask);
  await page.locator(`li.task-row[data-key$="/${taskId}"]`).getByRole('button', { name: `Complete ${task?.title}` }).click();
  const confirm = page.getByRole('alertdialog').getByRole('button', { name: 'Complete all' });
  if (example.records.tasks?.some((t) => t.parent_id === task?.id)) await confirm.click();
  const upload = await uploaded;
  // Once the server has answered, what it created can be cleared away with the rest.
  await upload.response();
  const { entries } = upload.postDataJSON() as Upload;
  const added = (table: string) => entries.filter((e) => e.op === 'PUT' && e.table === table).map((e) => ({ ...e.data, id: e.id }));
  return comparable(added('tasks'), added('task_tags'), ids);
}

interface Upload {
  entries: { op: string; table: string; id: string; data: Record<string, unknown> | null; metadata: string }[];
}

const operationOf = (upload: Upload) => (JSON.parse(upload.entries[0]!.metadata) as OperationMetadata).op;

for (const { scenario, file, examples } of loadScenarios()) {
  test.describe(`${scenario} (fixtures/${file})`, () => {
    for (const example of examples) {
      test.describe(() => {
        // The device's time zone, where an example depends on it.
        if (example.timeZone) test.use({ timezoneId: example.timeZone });
        test(example.name, async ({ page }) => {
          await page.clock.setFixedTime(new Date(example.clock));
          const ids = await seed(sql, example);
          try {
            await signIn(page);
            if (example.completes) expect(await complete(page, ids.uuid(example.completes), example, ids)).toEqual(expectedCreated(example, ids));
            for (const perspective of example.expect.perspectives) {
              const show = perspective.visibility ? `?show=${perspective.visibility}` : '';
              await page.goto(`/${perspective.perspective}/${perspective.selection.map((id) => (id === untaggedId ? id : ids.uuid(id))).join(',')}${show}`);
              // Inbox, Flagged and Forecast list tasks from the whole database, which other tests share, so only the example's own are compared.
              const onlySeeded = ['inbox', 'flagged', 'forecast'].includes(perspective.perspective);
              if (perspective.perspective === 'forecast') {
                const { sections, groups } = perspective;
                await expect.poll(() => shownForecast(page, ids)).toEqual({ sections, groups });
              } else await expect.poll(async () => (await shown(page, ids, onlySeeded)).groups).toEqual(perspective.groups);
              if (perspective.sidebar) await expect.poll(() => shownSidebar(page, ids)).toEqual(perspective.sidebar);
              const { unavailable } = await shown(page, ids, onlySeeded);
              // Only the listed tasks are checked, and only where this perspective shows them.
              for (const [task, reasons] of Object.entries(example.expect.unavailable)) {
                if (task in unavailable) expect(unavailable[task], `availability of ${task}`).toEqual(reasons);
              }
            }
          } finally {
            // The other end-to-end tests share this database, and its records would show in their sidebars.
            await unseed(sql, ids);
          }
        });
      });
    }
  });
}
