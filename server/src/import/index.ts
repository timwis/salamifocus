import { OperationName } from '@salamifocus/domain';
import type { Application } from '../application/index.ts';
import type { Actor } from '../application/types.ts';
import type { Sql, TransactionSql } from '../db.ts';
import type { ImportPlan } from './plan.ts';
import type { ImportReport } from './report.ts';
import { wipe, type Wiped } from './wipe.ts';

/** Why the application refused an import that could be read. */
export class ImportRefused extends Error {}

/** Imports what was planned as one operation, so either all of it arrives or none does. The report is kept with it. */
export async function importOmniFocus(application: Application, owner: Actor, { records, report }: ImportPlan, transaction?: TransactionSql): Promise<ImportReport> {
  const request = { opId: crypto.randomUUID(), name: OperationName.importOmniFocus, args: records, submitted: report, actor: owner, source: 'omnifocus' };
  const result = await application.execute(request, transaction);
  if (result.outcome === 'rejected') throw new ImportRefused(result.reason);
  return report;
}

/** Deletes everything there is and imports what was planned in its place. If that fails, nothing is deleted. */
export async function replaceWithOmniFocus(sql: Sql, application: Application, owner: Actor, plan: ImportPlan): Promise<{ wiped: Wiped; report: ImportReport }> {
  return sql.begin(async (tx) => ({ wiped: await wipe(tx), report: await importOmniFocus(application, owner, plan, tx) }));
}
