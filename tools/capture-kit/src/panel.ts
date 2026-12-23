/**
 * Capture kit, its own page: start a run, watch it, read the report, download it.
 *
 * The report is checked once more here before it can be downloaded: every fixture must pass the
 * same check that CI runs, and the rest of the report must match no forbidden pattern.
 */
import { checkFixtureText } from '../../sanitizer/check.ts';
import { serializeFixture } from '../../sanitizer/fixture.ts';
import { guardExport } from './guard.ts';
import {
  KIT_VERSION,
  PHASES,
  STORAGE,
  type BenchPlan,
  type KitReport,
  type Phase,
  type RunMode,
  type RunState,
} from './protocol.ts';

const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const statusBox = element<HTMLDivElement>('status');
const startButton = element<HTMLButtonElement>('start');
const stopButton = element<HTMLButtonElement>('stop');
const downloadButton = element<HTMLButtonElement>('download');
const clearButton = element<HTMLButtonElement>('clear');
const reportBox = element<HTMLPreElement>('report');

const hasRules =
  chrome.runtime.getManifest().permissions?.includes('declarativeNetRequestWithHostAccess') ?? false;
element('version').textContent = KIT_VERSION;
element('build').textContent = hasRules ? 'lab' : 'owner';

/** Problems that block the download, as rule names. Never a value from the report. */
export function finalCheck(report: KitReport): string[] {
  const problems: string[] = [];
  for (const fixture of report.fixtures) {
    const text = serializeFixture({ _fixture: fixture.header, data: fixture.data });
    for (const problem of checkFixtureText(text).slice(0, 5))
      problems.push(`${fixture.name}: ${problem.where}: ${problem.rule}`);
  }
  const rest = { kit: report.kit, run: report.run, spikes: report.spikes, errors: report.errors };
  for (const reason of guardExport(rest, null).reasons) problems.push(`report: ${reason}`);
  return problems;
}

function countRefusals(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((sum, entry) => sum + countRefusals(entry), 0);
  if (typeof value !== 'object' || value === null) return 0;
  let found = 'refusedByGuard' in value ? 1 : 0;
  for (const child of Object.values(value)) found += countRefusals(child);
  return found;
}

let current: KitReport | undefined;
let currentProblems: string[] = [];

function row(list: HTMLElement, name: string, value: string): void {
  const term = document.createElement('dt');
  term.textContent = name;
  const detail = document.createElement('dd');
  detail.textContent = value;
  list.append(term, detail);
}

async function render(): Promise<void> {
  const stored = await chrome.storage.local.get([STORAGE.run, STORAGE.report]);
  const run = stored[STORAGE.run] as RunState | undefined;
  const report = stored[STORAGE.report] as KitReport | undefined;
  current = report;
  currentProblems = report ? finalCheck(report) : [];

  statusBox.className = '';
  statusBox.replaceChildren();
  const headline = document.createElement('strong');
  const facts = document.createElement('dl');
  statusBox.append(headline, facts);

  if (run) {
    const step = PHASES.indexOf(run.phase) + 1;
    headline.textContent = `Running: step ${step} of ${PHASES.length - 1} (${run.phase}). Keep the YouTube tab in front.`;
  } else if (report?.run.completed) {
    headline.textContent =
      currentProblems.length === 0
        ? 'Finished. The report passed its final check.'
        : 'Finished, but the report did not pass its final check. Do not pass it on.';
    statusBox.className = currentProblems.length === 0 ? 'good' : 'bad';
  } else if (report) {
    headline.textContent = 'The last run stopped before the end. What it collected is below.';
  } else {
    headline.textContent = 'Ready.';
  }
  if (report) {
    row(facts, 'Session', report.run.session);
    row(facts, 'Capture date', report.run.captureDate);
    // A step that did not run and has no note was not needed: the search, when the home page had Shorts.
    const notNeeded = PHASES.filter(
      (phase) =>
        phase !== 'done' &&
        !report.run.phases.includes(phase) &&
        !report.errors.some((note) => note.startsWith(`${phase}:`)),
    );
    row(facts, 'Steps done', String(report.run.phases.length));
    if (report.run.completed && notNeeded.length > 0) row(facts, 'Steps not needed', notNeeded.join(', '));
    row(facts, 'Sanitised samples', String(report.fixtures.length));
    row(facts, 'Parts refused by the guard', String(countRefusals(report.spikes)));
    row(facts, 'Notes', report.errors.length === 0 ? 'none' : report.errors.join('\n'));
    if (currentProblems.length > 0) row(facts, 'Final check', currentProblems.slice(0, 8).join('; '));
  }

  startButton.disabled = run !== undefined;
  stopButton.hidden = run === undefined;
  downloadButton.disabled = report === undefined || run !== undefined || currentProblems.length > 0;
  clearButton.disabled = run !== undefined;
  reportBox.textContent = report ? JSON.stringify(report, null, 2) : 'No report yet.';
}

function start(mode: RunMode, skip: Phase[] = [], bench?: BenchPlan): void {
  startButton.disabled = true;
  void chrome.runtime.sendMessage({ type: 'start-run', mode, skip, ...(bench ? { bench } : {}) });
}

startButton.addEventListener('click', () => start(hasRules ? 'lab' : 'owner'));
stopButton.addEventListener('click', () => void chrome.runtime.sendMessage({ type: 'stop-run' }));
clearButton.addEventListener(
  'click',
  () => void chrome.storage.local.remove([STORAGE.run, STORAGE.report, STORAGE.ruleLog]),
);
downloadButton.addEventListener('click', () => {
  if (current === undefined || currentProblems.length > 0) return;
  const url = URL.createObjectURL(
    new Blob([`${JSON.stringify(current, null, 2)}\n`], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `content-wall-capture-${current.run.session}-${current.run.captureDate}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
});

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') void render();
});

chrome.runtime.onMessage.addListener((message: { type?: string }, _sender, sendResponse) => {
  if (message?.type !== 'focus-panel') return false;
  void chrome.tabs.getCurrent().then((tab) => {
    if (tab?.id !== undefined) void chrome.tabs.update(tab.id, { active: true });
    sendResponse(true);
  });
  return true;
});

void render().then(() => {
  // The lab's runner opens this page with `?autostart=lab` and, to repeat one part, `&skip=phase,phase`.
  const query = new URLSearchParams(location.search);
  const mode = query.get('autostart');
  if (mode !== 'lab' && mode !== 'owner') return;
  const skip = (query.get('skip') ?? '')
    .split(',')
    .filter((name): name is Phase => (PHASES as readonly string[]).includes(name));
  start(mode, skip);
});
