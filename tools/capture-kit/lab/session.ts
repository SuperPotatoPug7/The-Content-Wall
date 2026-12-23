/**
 * Playwright plumbing shared by the kit's self-test (against the mock) and the lab's live run:
 * start Chromium with the kit loaded, run the kit, and probe the redirect rules.
 *
 * Everything returned from here is a shape: counts, flags, timings, and URLs reduced by `urlShape`.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import {
  CHANNEL,
  STORAGE,
  type KitReport,
  type Phase,
  type RunMode,
  type RunState,
} from '../src/protocol.ts';
import { urlShape } from '../src/urlshape.ts';

export interface KitSession {
  context: BrowserContext;
  extensionId: string;
  /** The kit's own page, kept open: it can read the kit's storage and talk to its background worker. */
  panel: Page;
  /** The kit opened that page itself when it was loaded, as it does for the owner. */
  openedByItself: boolean;
  /** Origins of the requests made by any page, except images. */
  origins: Set<string>;
  close: () => Promise<void>;
}

export interface LaunchOptions {
  extensionDir: string;
  args?: string[];
  proxy?: { server: string; bypass?: string };
  ignoreHTTPSErrors?: boolean;
  /** The browser's language, for example `de-DE`: a fresh profile gets YouTube's interface in it. */
  locale?: string;
}

export async function launchKit(options: LaunchOptions): Promise<KitSession> {
  const profile = mkdtempSync(join(tmpdir(), 'cw-kit-profile-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1600, height: 900 },
    ignoreHTTPSErrors: options.ignoreHTTPSErrors ?? false,
    ...(options.proxy ? { proxy: options.proxy } : {}),
    ...(options.locale ? { locale: options.locale } : {}),
    args: [
      `--disable-extensions-except=${options.extensionDir}`,
      `--load-extension=${options.extensionDir}`,
      '--autoplay-policy=no-user-gesture-required',
      ...(options.locale ? [`--lang=${options.locale}`] : []),
      ...(options.args ?? []),
    ],
  });
  const origins = new Set<string>();
  context.on('request', (request) => {
    if (request.resourceType() === 'image') return;
    try {
      const url = new URL(request.url());
      if (url.protocol === 'https:' || url.protocol === 'http:') origins.add(url.origin);
    } catch {
      // not a network URL
    }
  });
  const worker =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 20_000 }));
  const extensionId = new URL(worker.url()).host;
  // The kit opens its page when it is loaded. That page is the one to use: a second one, opened from
  // here first, would only keep the kit from opening its own.
  const panelUrl = `chrome-extension://${extensionId}/panel.html`;
  const ownPage = (): Page | undefined => context.pages().find((page) => page.url().startsWith(panelUrl));
  for (let waited = 0; waited < 10_000 && ownPage() === undefined; waited += 200)
    await new Promise((resolve) => setTimeout(resolve, 200));
  const openedByItself = ownPage() !== undefined;
  const panel = ownPage() ?? (await context.newPage());
  if (openedByItself) await panel.waitForLoadState('load');
  else await panel.goto(panelUrl);
  return {
    context,
    extensionId,
    panel,
    openedByItself,
    origins,
    close: async () => {
      await context.close().catch(() => undefined);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

interface KitStorage {
  run?: RunState;
  report?: KitReport;
}

const readStorage = (session: KitSession): Promise<KitStorage> =>
  session.panel.evaluate(
    (keys) => chrome.storage.local.get(keys),
    [STORAGE.run, STORAGE.report],
  ) as Promise<KitStorage>;

export interface RunResult {
  report: KitReport | undefined;
  /** The private run state was still stored when the wait ended. It must not be. */
  runStateLeft: boolean;
  timedOut: boolean;
  seconds: number;
  /** The run's tab was muted every time it was looked at. `null` if it was never seen. */
  tabMuted: boolean | null;
  /** The run's tab was gone a moment after the run ended. `null` if it was never seen. */
  tabClosed: boolean | null;
}

/** `true` or `false` for a tab that exists, `null` for one that is gone. */
const tabMuted = (session: KitSession, tabId: number): Promise<boolean | null> =>
  session.panel.evaluate(
    (id) =>
      chrome.tabs.get(id).then(
        (tab) => tab.mutedInfo?.muted === true,
        () => null,
      ),
    tabId,
  );

/** How long a report without its run state may stay open before the run counts as stopped early. */
const STOPPED_EARLY_MS = 3000;

/**
 * Starts a run from the kit's page and waits for it to end. With `pressStart` the run is started the
 * way the owner starts it, with the "Start capture" button, and the build decides the mode. With
 * `stopAfterMs` the "Stop" button is pressed once, that long after the start.
 */
export async function runKit(
  session: KitSession,
  mode: RunMode,
  options: {
    skip?: Phase[];
    timeoutMs?: number;
    log?: (line: string) => void;
    pressStart?: boolean;
    stopAfterMs?: number;
  } = {},
): Promise<RunResult> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? 300_000;
  if (options.pressStart) await session.panel.click('#start');
  else
    await session.panel.evaluate((message) => chrome.runtime.sendMessage(message), {
      type: 'start-run',
      mode,
      skip: options.skip ?? [],
    });
  let lastPhase = '';
  // The kit ends a run in two steps: it deletes its private run state, then marks the report as
  // completed. A look between the two sees a report that is still open. Such a report counts as a
  // run that stopped early only once it has stayed open for a while.
  let openSince: number | null = null;
  let tabId: number | null = null;
  let muted: boolean | null = null;
  let stopPressed = false;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (options.stopAfterMs !== undefined && !stopPressed && Date.now() - started >= options.stopAfterMs) {
      stopPressed = true;
      await session.panel.click('#stop');
    }
    const stored = await readStorage(session);
    if (typeof stored.run?.tabId === 'number') {
      tabId = stored.run.tabId;
      const now = await tabMuted(session, tabId);
      if (now !== null) muted = (muted ?? true) && now;
    }
    const phase = stored.run?.phase ?? (stored.report?.run.completed ? 'done' : 'none');
    if (phase !== lastPhase) {
      options.log?.(`  ${String(Math.round((Date.now() - started) / 1000)).padStart(3)}s  ${phase}`);
      lastPhase = phase;
    }
    const over = stored.run === undefined && stored.report !== undefined;
    const completed = over && stored.report?.run.completed === true;
    openSince = over && !completed ? (openSince ?? Date.now()) : null;
    const stoppedEarly =
      openSince !== null && Date.now() - openSince >= STOPPED_EARLY_MS && Date.now() - started > 5000;
    const finished = completed || stoppedEarly;
    const timedOut = Date.now() - started > timeoutMs;
    if (finished || timedOut) {
      // The kit closes the run's tab right after it has closed the report.
      let closed: boolean | null = null;
      if (tabId !== null && finished) {
        for (let waited = 0; waited <= 5000 && closed !== true; waited += 250) {
          closed = (await tabMuted(session, tabId)) === null;
          if (!closed) await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
      return {
        report: stored.report,
        runStateLeft: stored.run !== undefined,
        timedOut: timedOut && !finished,
        seconds: Math.round((Date.now() - started) / 1000),
        tabMuted: muted,
        tabClosed: closed,
      };
    }
  }
}

export interface KitPageState {
  /** The first line of the kit page's status box. */
  headline: string;
  downloadDisabled: boolean;
  /** The kit's page is the tab in front. During a run it is the run's own tab. */
  kitPageInFront: boolean;
}

/**
 * What the owner sees on the kit's page once a run is over. Waits a moment for the page to catch up:
 * until it shows a finished run in front, or, with `headline`, until its status starts with that.
 */
export async function kitPageState(session: KitSession, headline?: string): Promise<KitPageState> {
  const read = async (): Promise<KitPageState> => ({
    headline: (await session.panel.textContent('#status strong')) ?? '',
    downloadDisabled: await session.panel.isDisabled('#download'),
    kitPageInFront: await session.panel.evaluate(async () => {
      const own = (await chrome.tabs.getCurrent())?.id;
      const front = (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
      return own !== undefined && own === front;
    }),
  });
  const settled = (state: KitPageState): boolean =>
    headline === undefined
      ? state.kitPageInFront && state.headline.startsWith('Finished')
      : state.headline.startsWith(headline);
  let state = await read();
  for (let waited = 0; waited < 5000 && !settled(state); waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    state = await read();
  }
  return state;
}

/** Presses "Download report" on the kit's page and returns the file the owner would get. */
export async function downloadReport(session: KitSession): Promise<{ name: string; text: string }> {
  const [download] = await Promise.all([
    session.panel.waitForEvent('download', { timeout: 15_000 }),
    session.panel.click('#download'),
  ]);
  return { name: download.suggestedFilename(), text: readFileSync(await download.path(), 'utf8') };
}

/** Objects with their keys in order, so that two copies of a report compare equal whatever their key order. */
const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : typeof value === 'object' && value !== null
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, child]) => [key, canonical(child)]),
        )
      : value;

/** The downloaded file holds exactly the report the kit stored. */
export function sameReport(fileText: string, report: KitReport | undefined): boolean {
  if (report === undefined) return false;
  try {
    return JSON.stringify(canonical(JSON.parse(fileText))) === JSON.stringify(canonical(report));
  } catch {
    return false;
  }
}

export const setRules = (
  session: KitSession,
  enable: boolean,
): Promise<{ available: boolean; enabled: boolean }> =>
  session.panel.evaluate((message) => chrome.runtime.sendMessage(message), {
    type: 'rules',
    enable,
  }) as Promise<{ available: boolean; enabled: boolean }>;

export const ruleLog = (
  session: KitSession,
): Promise<{ t: number; ruleId: number; type: string; method: string; url: string }[]> =>
  session.panel.evaluate((message) => chrome.runtime.sendMessage(message), { type: 'rule-log' }) as Promise<
    { t: number; ruleId: number; type: string; method: string; url: string }[]
  >;

export interface ProbeResult {
  /** What was asked for, as a shape. */
  asked: string;
  error: string | null;
  /** The main document's request chain, first request first: shape and HTTP status. */
  chain: { url: string; status: number }[];
  finalUrl: string;
  /** The address the document was loaded with still carried the marker (the server saw it). */
  loadedWithMarker: boolean | null;
  /** The address bar still carries the marker after the kit's `document_start` script ran. */
  markerLeft: boolean | null;
  shortsPlayerElements: number | null;
  watchPlayer: boolean | null;
  /** The watch page is about the video that was asked for. */
  videoMatches: boolean | null;
  serviceWorkerControls: boolean | null;
  /** From the kit's page-world script: navigation events and playback seen in this document. */
  kit: {
    navStarts: number;
    navFinishes: number;
    playing: boolean;
    contentPlaying: boolean;
    adNow: boolean;
  } | null;
  rulesMatched: { ruleId: number; type: string; url: string }[];
}

/** Loads one URL in a new tab and reports where it ended up and how. */
export async function probeUrl(
  session: KitSession,
  url: string,
  videoId: string | null,
  settleMs = 4000,
): Promise<ProbeResult> {
  const before = (await ruleLog(session)).length;
  const page = await session.context.newPage();
  const result: ProbeResult = {
    asked: urlShape(url),
    error: null,
    chain: [],
    finalUrl: '',
    loadedWithMarker: null,
    markerLeft: null,
    shortsPlayerElements: null,
    watchPlayer: null,
    videoMatches: null,
    serviceWorkerControls: null,
    kit: null,
    rulesMatched: [],
  };
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const chain: { url: string; status: number }[] = [];
    for (let request = response?.request() ?? null; request !== null; request = request.redirectedFrom()) {
      const answer = await request.response();
      chain.unshift({ url: urlShape(request.url()), status: answer?.status() ?? 0 });
    }
    result.chain = chain;
    await page.waitForTimeout(settleMs);
    result.finalUrl = urlShape(page.url());
    const seen = await page.evaluate(
      async ({ channel, id }) => {
        const kit = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(null), 3000);
          window.addEventListener('message', (event) => {
            if (event.data?.[channel] !== 'res' || event.data.id !== 987_654) return;
            clearTimeout(timer);
            resolve(event.data.ok ? event.data.result : null);
          });
          window.postMessage({ [channel]: 'req', id: 987_654, op: 'status', args: {} }, location.origin);
        });
        const navigation = performance.getEntriesByType('navigation')[0];
        const player = (
          window as unknown as { ytInitialPlayerResponse?: { videoDetails?: { videoId?: string } } }
        ).ytInitialPlayerResponse;
        return {
          loadedWithMarker: navigation ? navigation.name.includes('cw_src=') : null,
          markerLeft: location.search.includes('cw_src'),
          shortsPlayerElements: document.querySelectorAll('ytd-shorts, ytd-reel-video-renderer').length,
          watchPlayer: document.querySelector('#movie_player') !== null,
          videoMatches: id === null ? null : player?.videoDetails?.videoId === id,
          serviceWorkerControls: Boolean(navigator.serviceWorker?.controller),
          kit,
        };
      },
      { channel: CHANNEL, id: videoId },
    );
    const kit = seen.kit as ProbeResult['kit'];
    Object.assign(result, seen, {
      kit: kit
        ? {
            navStarts: kit.navStarts,
            navFinishes: kit.navFinishes,
            playing: kit.playing,
            contentPlaying: kit.contentPlaying,
            adNow: kit.adNow,
          }
        : null,
    });
  } catch (error) {
    result.error = error instanceof Error ? error.name : 'Error';
  } finally {
    await page.close().catch(() => undefined);
  }
  result.rulesMatched = (await ruleLog(session))
    .slice(before)
    .map(({ ruleId, type, url: shape }) => ({ ruleId, type, url: shape }));
  return result;
}
