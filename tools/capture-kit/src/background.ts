/**
 * Capture kit, background worker.
 *
 * It starts a run in a new, muted tab, tells a content script which tab it is in, opens the kit's
 * page, watches over the run (a step that cannot finish is given up), closes the run's tab when the
 * run is over, and (lab build only) switches the redirect rules and keeps a log of which rule
 * matched. It makes no network request and reads no page.
 */
import {
  idsPagePath,
  LAB_BENCH,
  nextPhase,
  OWNER_BENCH,
  PHASE_LIMIT_MS,
  STORAGE,
  type BackgroundRequest,
  type KitReport,
  type RunState,
} from './protocol.ts';
import { closeReport, emptyReport } from './report.ts';
import { urlShape } from './urlshape.ts';

const RULESET = 'shorts';
const ORIGIN = 'https://www.youtube.com';
const START_URL = `${ORIGIN}/`;
const PANEL = 'panel.html';
const WATCHDOG = 'cw-kit-watchdog';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function startRun(
  request: Extract<BackgroundRequest, { type: 'start-run' }>,
): Promise<{ tabId: number | null }> {
  await chrome.storage.local.remove([STORAGE.run, STORAGE.report, STORAGE.ruleLog]);
  // The tab exists before the run state does, and the run state before YouTube loads, so the first
  // content script already finds its instructions.
  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  const tabId = tab.id ?? null;
  // The videos of a run are there to be measured, not heard. Muting the tab is the browser's own
  // switch: the page and its player are not told, and no YouTube setting changes.
  if (tabId !== null) await chrome.tabs.update(tabId, { muted: true }).catch(() => undefined);
  const run: RunState = {
    id: crypto.randomUUID(),
    mode: request.mode,
    tabId,
    phase: 'home',
    phaseStartedAt: Date.now(),
    epoch: 0,
    idsFrom: null,
    adHunt: 0,
    autoplaySwitchedOn: false,
    expectInApp: false,
    startedAt: Date.now(),
    bench: request.bench ?? (request.mode === 'lab' ? LAB_BENCH : OWNER_BENCH),
    skip: request.skip ?? [],
    attempts: {},
    priv: { shortIds: [], longIds: [] },
  };
  await chrome.storage.local.set({ [STORAGE.run]: run, [STORAGE.report]: emptyReport(request.mode) });
  await chrome.alarms.create(WATCHDOG, { periodInMinutes: 0.5 });
  if (tabId !== null) await chrome.tabs.update(tabId, { url: START_URL });
  return { tabId };
}

async function openPanel(): Promise<void> {
  // A kit page that is already open brings itself to the front. If none answers, open one.
  const answered = await chrome.runtime.sendMessage({ type: 'focus-panel' }).catch(() => false);
  if (answered !== true) await chrome.tabs.create({ url: chrome.runtime.getURL(PANEL), active: true });
}

// --- Watching over the run ---------------------------------------------------------------------
//
// A step of the run can get stuck in two ways. Its page can leave YouTube: a redirect to a
// sign-in, consent or "unusual traffic" page of another site, where the kit has no script and no
// business. Or the step can simply never finish. In both cases the step is given up, the report
// says so, and the run goes on with the next step. The kit never touches the other site's page.

const loadRun = async (): Promise<RunState | undefined> =>
  (await chrome.storage.local.get(STORAGE.run))[STORAGE.run] as RunState | undefined;

async function editReport(edit: (report: KitReport) => void): Promise<void> {
  const report = (await chrome.storage.local.get(STORAGE.report))[STORAGE.report] as KitReport | undefined;
  if (report === undefined) return;
  edit(report);
  await chrome.storage.local.set({ [STORAGE.report]: report });
}

/**
 * The run's tab is the kit's own: it opened it, and it closes it when the run is over. Otherwise the
 * last video would go on playing there, and would go on counting as watched.
 */
async function closeRunTab(tabId: number | null | undefined): Promise<void> {
  if (typeof tabId === 'number') await chrome.tabs.remove(tabId).catch(() => undefined);
}

/** Ends the run from here: the private run state is deleted first, then the report is closed. */
async function endRun(tabId: number | null): Promise<void> {
  await chrome.storage.local.remove(STORAGE.run);
  await chrome.alarms.clear(WATCHDOG);
  await editReport(closeReport);
  await openPanel();
  await closeRunTab(tabId);
}

/** The "Stop" button: the run ends where it is. What it collected stays, as a report that is not completed. */
async function stopRun(): Promise<void> {
  const run = await loadRun();
  await chrome.storage.local.remove(STORAGE.run);
  await chrome.alarms.clear(WATCHDOG);
  await closeRunTab(run?.tabId);
}

async function skipPhase(run: RunState, why: string): Promise<void> {
  await editReport((report) => void report.errors.push(`${run.phase}: given up, ${why}`));
  const next = nextPhase(run.phase);
  if (next === 'done' || run.tabId === null) return endRun(run.tabId);
  const moved: RunState = {
    ...run,
    phase: next,
    phaseStartedAt: Date.now(),
    epoch: run.epoch + 1,
    expectInApp: false,
  };
  await chrome.storage.local.set({ [STORAGE.run]: moved });
  await chrome.tabs.update(run.tabId, { url: `${ORIGIN}${idsPagePath(run)}` });
}

/** Where the run's tab is. Without a host permission for a page its address is not visible, which is the answer. */
async function tabState(tabId: number): Promise<'gone' | 'loading' | 'youtube' | 'elsewhere'> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab === undefined) return 'gone';
  if (tab.status !== 'complete') return 'loading';
  return (tab.url ?? '').startsWith(`${ORIGIN}/`) ? 'youtube' : 'elsewhere';
}

async function watchRun(): Promise<void> {
  const run = await loadRun();
  if (run === undefined) {
    await chrome.alarms.clear(WATCHDOG);
    return;
  }
  if (run.tabId === null) return;
  const state = await tabState(run.tabId);
  if (state === 'gone') {
    await chrome.storage.local.remove(STORAGE.run);
    await chrome.alarms.clear(WATCHDOG);
    return;
  }
  if (Date.now() - run.phaseStartedAt > PHASE_LIMIT_MS) return skipPhase(run, 'it did not finish in time');
  if (state !== 'elsewhere') return;
  // A redirect chain, or the kit's own next page, may still be on its way: look again in a moment.
  await sleep(Math.max(1500, 3000 - (Date.now() - run.phaseStartedAt)));
  const now = await loadRun();
  if (now === undefined || now.id !== run.id || now.epoch !== run.epoch || now.phase !== run.phase) return;
  if ((await tabState(run.tabId)) === 'elsewhere') await skipPhase(now, 'its page left www.youtube.com');
}

// One check at a time, so that two events cannot give up the same step twice.
let watchQueue: Promise<void> = Promise.resolve();
const queueWatch = (): void => {
  watchQueue = watchQueue.then(watchRun).catch(() => undefined);
};
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WATCHDOG) queueWatch();
});
chrome.tabs.onUpdated.addListener((_tabId, change) => {
  if (change.status === 'complete') queueWatch();
});

// --- Redirect rules (lab build). The owner build has neither the permission nor the rules. ---

const rules = (): typeof chrome.declarativeNetRequest | undefined =>
  (chrome as { declarativeNetRequest?: typeof chrome.declarativeNetRequest }).declarativeNetRequest;

async function setRules(enable: boolean): Promise<{ available: boolean; enabled: boolean }> {
  const api = rules();
  if (api === undefined) return { available: false, enabled: false };
  await api.updateEnabledRulesets(
    enable ? { enableRulesetIds: [RULESET] } : { disableRulesetIds: [RULESET] },
  );
  return { available: true, enabled: (await api.getEnabledRulesets()).includes(RULESET) };
}

interface RuleLogEntry {
  /** ms since the worker first logged a match. */
  t: number;
  ruleId: number;
  /** Chrome's resource type: `main_frame` for a navigation, `xmlhttprequest` for a service worker's own fetch. */
  type: string;
  method: string;
  url: string;
  inRunTab: boolean | null;
}

let logStart: number | null = null;
let logQueue: Promise<void> = Promise.resolve();

rules()?.onRuleMatchedDebug?.addListener((info) => {
  logStart ??= Date.now();
  const entry: Omit<RuleLogEntry, 'inRunTab'> = {
    t: Date.now() - logStart,
    ruleId: info.rule.ruleId,
    type: String(info.request.type),
    method: info.request.method,
    url: urlShape(info.request.url),
  };
  const tabId = info.request.tabId;
  logQueue = logQueue
    .then(async () => {
      const stored = await chrome.storage.local.get([STORAGE.ruleLog, STORAGE.run]);
      const log = (stored[STORAGE.ruleLog] as RuleLogEntry[] | undefined) ?? [];
      const run = stored[STORAGE.run] as RunState | undefined;
      if (log.length >= 200) return;
      log.push({ ...entry, inRunTab: run ? run.tabId === tabId : null });
      await chrome.storage.local.set({ [STORAGE.ruleLog]: log });
    })
    .catch(() => undefined);
});

chrome.runtime.onMessage.addListener((message: BackgroundRequest, sender, sendResponse) => {
  const answer = (work: Promise<unknown>): true => {
    work.then(sendResponse, () => sendResponse(null));
    return true; // the answer comes later
  };
  switch (message?.type) {
    case 'whoami':
      sendResponse({ tabId: sender.tab?.id ?? null });
      return false;
    case 'start-run':
      return answer(startRun(message));
    case 'rules':
      return answer(setRules(message.enable));
    case 'rule-log':
      return answer(
        logQueue.then(async () => (await chrome.storage.local.get(STORAGE.ruleLog))[STORAGE.ruleLog] ?? []),
      );
    case 'run-finished':
      // The kit's page comes to the front first, so that closing the run's tab does not show another one.
      return answer(openPanel().then(() => closeRunTab(sender.tab?.id)));
    case 'stop-run':
      return answer(stopRun());
    default:
      return false;
  }
});

// A run whose tab is closed is over. Its private state (the ids of the videos it opened) is deleted.
chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.local.get(STORAGE.run).then((stored) => {
    const run = stored[STORAGE.run] as RunState | undefined;
    if (run?.tabId === tabId) return chrome.storage.local.remove(STORAGE.run);
    return undefined;
  });
});

chrome.action.onClicked.addListener(() => void openPanel());
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') void openPanel();
});
