import { text } from 'node:stream/consumers';
import { createApplication } from '../application/index.ts';
import { connect } from '../db.ts';
import { owner } from '../http/app.ts';
import { ImportRefused, importOmniFocus } from '../import/index.ts';
import { ExportProblem, readExport } from '../import/omnifocus-export.ts';
import { planImport } from '../import/plan.ts';
import { describeReport } from '../import/report.ts';
import { wipe } from '../import/wipe.ts';

// Imports an OmniFocus export, read from stdin so it can be piped into a container. With --wipe, everything already in
// salamifocus is deleted first, once the export is known to be readable. See docs/import-omnifocus.md.

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL must be set.');
const options = process.argv.slice(2);
const wipeFirst = options.includes('--wipe');
if (process.stdin.isTTY || options.some((option) => option !== '--wipe')) {
  console.error('Usage: import-omnifocus [--wipe] < export.json');
  process.exit(1);
}

const sql = connect(url, { max: 1 });
try {
  const input = await text(process.stdin);
  let exported: unknown = null;
  try {
    exported = JSON.parse(input);
  } catch {
    // Refused below, like any other file that is not an export.
  }
  const plan = await planImport(readExport(exported));
  if (wipeFirst) {
    const { tasks, captures } = await wipe(sql);
    console.log(`Deleted everything there was (tasks: ${tasks}, of which captured in salamifocus: ${captures}).\n`);
  }
  console.log(describeReport(await importOmniFocus(createApplication({ sql }), owner, plan)));
} catch (error) {
  if (!(error instanceof ExportProblem || error instanceof ImportRefused)) throw error;
  console.error(`Nothing was imported. ${error.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
