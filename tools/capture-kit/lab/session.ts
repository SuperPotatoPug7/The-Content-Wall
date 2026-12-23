/**
 * Playwright plumbing shared by the kit's self-test (against the mock) and the lab's live run:
 * start Chromium with the kit loaded, run the kit, and probe the redirect rules.
 *
 * Everything returned from here is a shape: counts, flags, timings, and URLs reduced by `urlShape`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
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
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  return {
    context,
    extensionId,
    panel,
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
}

/** Starts a run from the kit's page and waits for it to end. */
export async function runKit(
  session: KitSession,
  mode: RunMode,
  options: { skip?: Phase[]; timeoutMs?: number; log?: (line: string) => void } = {},
): Promise<RunResult> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? 300_000;
  await session.panel.evaluate((message) => chrome.runtime.sendMessage(message), {
    type: 'start-run',
    mode,
    skip: options.skip ?? [],
  });
  let lastPhase = '';
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const stored = await readStorage(session);
    const phase = stored.run?.phase ?? (stored.report?.run.completed ? 'done' : 'none');
    if (phase !== lastPhase) {
      options.log?.(`  ${String(Math.round((Date.now() - started) / 1000)).padStart(3)}s  ${phase}`);
      lastPhase = phase;
    }
    const finished =
      stored.run === undefined &&
      stored.report !== undefined &&
      (stored.report.run.completed || Date.now() - started > 5000);
    const timedOut = Date.now() - started > timeoutMs;
    if (finished || timedOut) {
      return {
        report: stored.report,
        runStateLeft: stored.run !== undefined,
        timedOut: timedOut && !finished,
        seconds: Math.round((Date.now() - started) / 1000),
      };
    }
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
