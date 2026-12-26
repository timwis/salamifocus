import { OperationName } from '@salamifocus/domain';
import type { Application } from '../application/index.ts';
import type { Actor } from '../application/types.ts';
import { readExport } from './omnifocus-export.ts';
import { planImport } from './plan.ts';
import type { ImportReport } from './report.ts';

/** Why the application refused an import that could be read. */
export class ImportRefused extends Error {}

/**
 * Imports the remaining work in an OmniFocus export as one operation, so either all of it arrives or none does. The
 * report is kept with the operation.
 */
export async function importOmniFocus(application: Application, owner: Actor, exported: unknown): Promise<ImportReport> {
  const { records, report } = await planImport(readExport(exported));
  const result = await application.execute({
    opId: crypto.randomUUID(),
    name: OperationName.importOmniFocus,
    args: records,
    submitted: report,
    actor: owner,
    source: 'omnifocus',
  });
  if (result.outcome === 'rejected') throw new ImportRefused(result.reason);
  return report;
}
