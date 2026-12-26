import { text } from 'node:stream/consumers';
import { createApplication } from '../application/index.ts';
import { connect } from '../db.ts';
import { owner } from '../http/app.ts';
import { ImportRefused, importOmniFocus } from '../import/index.ts';
import { ExportProblem } from '../import/omnifocus-export.ts';
import { describeReport } from '../import/report.ts';

// Imports an OmniFocus export, read from stdin so it can be piped into a container. See docs/import-omnifocus.md.

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL must be set.');
if (process.stdin.isTTY) {
  console.error('Usage: import-omnifocus < export.json');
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
  console.log(describeReport(await importOmniFocus(createApplication({ sql }), owner, exported)));
} catch (error) {
  if (!(error instanceof ExportProblem || error instanceof ImportRefused)) throw error;
  console.error(`Nothing was imported. ${error.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
