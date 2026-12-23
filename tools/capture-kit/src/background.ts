/**
 * Capture kit, background worker.
 *
 * It starts a run in a new tab, tells a content script which tab it is in, opens the kit's page,
 * and (lab build only) switches the redirect rules and keeps a log of which rule matched. It makes
 * no network request and reads no page.
 */
import { LAB_BENCH, OWNER_BENCH, STORAGE, type BackgroundRequest, type RunState } from './protocol.ts';
import { emptyReport } from './report.ts';
import { urlShape } from './urlshape.ts';

const RULESET = 'shorts';
const START_URL = 'https://www.youtube.com/';
const PANEL = 'panel.html';

async function startRun(
  request: Extract<BackgroundRequest, { type: 'start-run' }>,
): Promise<{ tabId: number | null }> {
  await chrome.storage.local.remove([STORAGE.run, STORAGE.report, STORAGE.ruleLog]);
  // The tab exists before the run state does, and the run state before YouTube loads, so the first
  // content script already finds its instructions.
  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  const tabId = tab.id ?? null;
  const run: RunState = {
    id: crypto.randomUUID(),
    mode: request.mode,
    tabId,
    phase: 'home',
    expectInApp: false,
    startedAt: Date.now(),
    bench: request.bench ?? (request.mode === 'lab' ? LAB_BENCH : OWNER_BENCH),
    skip: request.skip ?? [],
    attempts: {},
    priv: { shortIds: [], longIds: [] },
  };
  await chrome.storage.local.set({ [STORAGE.run]: run, [STORAGE.report]: emptyReport(request.mode) });
  if (tabId !== null) await chrome.tabs.update(tabId, { url: START_URL });
  return { tabId };
}

async function openPanel(): Promise<void> {
  // A kit page that is already open brings itself to the front. If none answers, open one.
  const answered = await chrome.runtime.sendMessage({ type: 'focus-panel' }).catch(() => false);
  if (answered !== true) await chrome.tabs.create({ url: chrome.runtime.getURL(PANEL), active: true });
}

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
    case 'open-panel':
      return answer(openPanel());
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
