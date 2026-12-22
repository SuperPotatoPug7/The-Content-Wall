/**
 * Allowlist sanitiser, command-line front end (CLAUDE.md section 4).
 *
 * One raw capture to one fixture:
 *   node scripts/sanitize-fixture.ts --kind initial-data --page home --session logged-out \
 *        --date 2026-12-22 --in .captures/home.json --out test/fixtures/home.logged-out.initial-data.json
 *
 * A capture-kit report to its fixtures (each part is sanitised again here, so a report cannot
 * carry anything into the repository that the allowlist would not have written):
 *   node scripts/sanitize-fixture.ts --report .captures/report.json --out-dir test/fixtures
 *
 * Raw captures belong in .captures/ (ignored by git) or outside the repository. Delete them once
 * the fixture exists. Nothing is written unless the result passes the fixture check.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkFixtureText } from '../tools/sanitizer/check.ts';
import {
  CAPTURE_DATE,
  FIXTURE_KINDS,
  FIXTURE_NAME,
  makeFixture,
  PAGE_LABEL,
  serializeFixture,
  SESSIONS,
  type FixtureHeader,
} from '../tools/sanitizer/fixture.ts';

const { values } = parseArgs({
  options: {
    kind: { type: 'string' },
    page: { type: 'string' },
    session: { type: 'string' },
    date: { type: 'string' },
    in: { type: 'string' },
    out: { type: 'string' },
    report: { type: 'string' },
    'out-dir': { type: 'string' },
    force: { type: 'boolean', default: false },
  },
});

function die(message: string): never {
  console.error(`sanitize-fixture: ${message}`);
  process.exit(2);
}

function header(
  kind: unknown,
  page: unknown,
  session: unknown,
  captureDate: unknown,
): Omit<FixtureHeader, 'sanitizerVersion'> {
  const validKind = FIXTURE_KINDS.find((candidate) => candidate === kind);
  const validSession = SESSIONS.find((candidate) => candidate === session);
  if (validKind === undefined) die(`--kind must be one of ${FIXTURE_KINDS.join(', ')}`);
  if (typeof page !== 'string' || !PAGE_LABEL.test(page))
    die('--page must be a short lower-case label such as "home"');
  if (validSession === undefined) die(`--session must be one of ${SESSIONS.join(', ')}`);
  if (typeof captureDate !== 'string' || !CAPTURE_DATE.test(captureDate)) die('--date must be YYYY-MM-DD');
  return { kind: validKind, page, session: validSession, captureDate };
}

function write(path: string, head: Omit<FixtureHeader, 'sanitizerVersion'>, raw: unknown): boolean {
  const fixture = makeFixture(head, raw);
  if (fixture === undefined) {
    console.error(`  skipped ${path}: nothing on the allowlist was found in the capture`);
    return false;
  }
  const text = serializeFixture(fixture);
  const problems = checkFixtureText(text);
  if (problems.length > 0) {
    console.error(`  refused ${path}: the sanitised result does not pass the fixture check`);
    for (const problem of problems) console.error(`    ${problem.where}: ${problem.rule}`);
    return false;
  }
  if (existsSync(path) && !values.force) die(`${path} exists; pass --force to replace it`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  console.log(`  wrote ${path} (${text.length} bytes)`);
  return true;
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));

if (values.report !== undefined) {
  const outDir = values['out-dir'] ?? die('--report needs --out-dir');
  const report = readJson(values.report) as { fixtures?: unknown };
  if (!Array.isArray(report.fixtures)) die('the report has no "fixtures" list');
  let written = 0;
  for (const entry of report.fixtures as {
    name?: unknown;
    header?: Record<string, unknown>;
    data?: unknown;
  }[]) {
    if (typeof entry.name !== 'string' || !FIXTURE_NAME.test(entry.name)) {
      console.error('  skipped an entry with an invalid name');
      continue;
    }
    const head = header(
      entry.header?.kind,
      entry.header?.page,
      entry.header?.session,
      entry.header?.captureDate,
    );
    if (write(join(outDir, `${entry.name}.json`), head, entry.data)) written += 1;
  }
  console.log(`${written} of ${report.fixtures.length} fixture(s) written.`);
} else {
  const input = values.in ?? die('pass --in <raw capture> or --report <kit report>');
  const output = values.out ?? die('--in needs --out');
  const ok = write(output, header(values.kind, values.page, values.session, values.date), readJson(input));
  if (!ok) process.exit(1);
}
