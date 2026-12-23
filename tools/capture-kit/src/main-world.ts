/**
 * Capture kit, page world (`world: "MAIN"`, `document_start`).
 *
 * This is the only script that touches YouTube's own data: `ytInitialData`,
 * `ytInitialPlayerResponse`, `ytcfg`, the navigation events and the player. It answers requests
 * from the kit's isolated-world script. Raw page data never crosses that boundary: every answer is
 * either a sanitised fixture or a shape report (names, counts, booleans, timings), and each one is
 * passed through the export guard first.
 *
 * Two answers are private on purpose and are marked so: the ids of videos on the page, which the run
 * needs in order to navigate, and the page's own client context, which the benchmark needs in order
 * to ask YouTube the way the page does. The isolated script keeps both in memory or in the kit's own
 * storage for the length of the run and writes neither to the report.
 *
 * It adds listeners and reads. It defines no global and changes nothing on the page, except when
 * asked to navigate (the `navigate` request).
 */
import { isGuideShortsEntry, isVideoId, SELECTORS } from '../../../src/yt/adapters.ts';
import { createContext, sanitize } from '../../sanitizer/sanitize.ts';
import { keepEnum } from '../../sanitizer/synth.ts';
import { describeElement, isOnScreen } from './domtools.ts';
import { guarded, guardedParts, RawStrings } from './guard.ts';
import { CHANNEL, type MainOp, type MainRequest, type MainResponse } from './protocol.ts';
import {
  describeLengthFields,
  describePlayerResponse,
  describeShortsData,
  describeVideoRows,
  jsonLength,
  keyTree,
  longIdsIn,
  rowShortIdsIn,
  safeKeys,
  shortIdsIn,
} from './shape.ts';

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const page = window as unknown as Obj;

const now = (): number => Math.round(performance.now());
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function dig(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isObj(current)) return undefined;
    current = current[key];
  }
  return current;
}

// ---------------------------------------------------------------------------------------------
// Passive instrumentation, from document_start. Everything recorded here is a time or a flag.
// ---------------------------------------------------------------------------------------------

/** First time each thing was seen, in ms since the start of this document's navigation. */
const marks: Record<string, number> = { mainWorldStart: now() };
const mark = (name: string): void => {
  marks[name] ??= now();
};

/** The video this document is about, as far as the page has said. Used for the ad signals only. */
const content: { id: string | null; lengthSeconds: number | null; shortsEligible: boolean | null } = {
  id: null,
  lengthSeconds: null,
  shortsEligible: null,
};

function adoptContent(playerResponse: unknown): void {
  const id = dig(playerResponse, 'videoDetails', 'videoId');
  if (!isVideoId(id)) return;
  const length = Number(dig(playerResponse, 'videoDetails', 'lengthSeconds'));
  const eligible = dig(playerResponse, 'microformat', 'playerMicroformatRenderer', 'isShortsEligible');
  content.id = id;
  content.lengthSeconds = Number.isFinite(length) ? length : null;
  content.shortsEligible = typeof eligible === 'boolean' ? eligible : null;
}

function checkMarks(): boolean {
  if (page.ytInitialPlayerResponse) {
    mark('playerResponseDefined');
    if (content.id === null) adoptContent(page.ytInitialPlayerResponse);
  }
  if (page.ytInitialData) mark('initialDataDefined');
  if (typeof dig(page.ytcfg, 'get') === 'function') mark('ytcfgDefined');
  if (document.querySelector(SELECTORS.playerRoot)) mark('playerRootPresent');
  if (document.querySelector(SELECTORS.mainVideo)) mark('videoPresent');
  return [
    'playerResponseDefined',
    'initialDataDefined',
    'ytcfgDefined',
    'playerRootPresent',
    'videoPresent',
  ].every((name) => name in marks);
}

const markObserver = new MutationObserver(() => {
  if (checkMarks()) markObserver.disconnect();
});
markObserver.observe(document.documentElement ?? document, { childList: true, subtree: true });
setTimeout(() => markObserver.disconnect(), 60_000);

interface NavRecord {
  type: string;
  t: number;
  /** The event carried a player response, so the video could be classified at this moment. */
  hasPlayer: boolean;
  /** The event's own detail. It stays in page memory; only its sanitised form is ever reported. */
  detail: unknown;
  /** For the other events: the key names of the detail, two levels deep. */
  keys: unknown;
}

const isPlain = (value: unknown): value is Obj =>
  isObj(value) && Object.getPrototypeOf(value) === Object.prototype;

/** A player response anywhere in the first levels of an event's detail, wherever YouTube put it. */
function findPlayer(detail: unknown, depth = 3): unknown {
  if (!isPlain(detail)) return undefined;
  if (isVideoId(dig(detail.playerResponse, 'videoDetails', 'videoId'))) return detail.playerResponse;
  if (depth === 0) return undefined;
  for (const child of Object.values(detail).slice(0, 40)) {
    const found = findPlayer(child, depth - 1);
    if (found !== undefined) return found;
  }
  return undefined;
}
let navs: NavRecord[] = [];
const NAV_WITH_DETAIL = new Set(['yt-navigate-start', 'yt-navigate-finish']);
const NAV_EVENTS = [
  'yt-navigate-start',
  'yt-navigate-finish',
  'yt-navigate-error',
  'yt-navigate-redirect',
  'yt-navigate-cache',
  'yt-page-data-fetched',
  'yt-page-data-updated',
  'yt-player-updated',
];
for (const type of NAV_EVENTS) {
  window.addEventListener(
    type,
    (event) => {
      const detail = (event as CustomEvent).detail as unknown;
      const player = findPlayer(detail);
      if (type === 'yt-navigate-finish') {
        const target =
          dig(detail, 'endpoint', 'watchEndpoint', 'videoId') ??
          dig(detail, 'endpoint', 'reelWatchEndpoint', 'videoId');
        if (isVideoId(dig(player, 'videoDetails', 'videoId'))) {
          adoptContent(player);
        } else if (target !== content.id) {
          // Another page, and it did not say what its video is: forget the previous one.
          content.id = null;
          content.lengthSeconds = null;
          content.shortsEligible = null;
        }
      }
      if (navs.length < 200) {
        const keep = NAV_WITH_DETAIL.has(type);
        navs.push({
          type,
          t: now(),
          hasPlayer: isObj(player),
          detail: keep ? detail : null,
          keys: keep ? null : keyTree(detail, 2),
        });
      }
    },
    true,
  );
}

interface MediaRecord {
  t: number;
  ev: string;
  /** Position in the video, in seconds. */
  ct: number | null;
  paused: boolean;
  loop: boolean;
  portrait: boolean | null;
  /** Player root carries `ad-showing` / `ad-interrupting`. */
  ad: boolean;
  adInt: boolean;
  /** The ad module has children. */
  adMod: boolean;
  /** The player's own state and ad state, when it exposes them. */
  state: number | null;
  adState: number | null;
  /** The player says it is on the page's own video. */
  idMatch: boolean | null;
  /** `video.duration` minus the content's `lengthSeconds`, when within five seconds; else null. */
  durDelta: number | null;
  /** `video.duration` is known but more than five seconds away from the content's length. */
  durOther: boolean;
}
let media: MediaRecord[] = [];
let lastSampleKey = '';

const playerRoot = (): Element | null => document.querySelector(SELECTORS.playerRoot);
const mainVideo = (): HTMLVideoElement | null =>
  document.querySelector<HTMLVideoElement>(SELECTORS.mainVideo);

function call(target: unknown, method: string): unknown {
  try {
    const fn = dig(target, method);
    return typeof fn === 'function' ? (fn as () => unknown).call(target) : undefined;
  } catch {
    return undefined;
  }
}

function sample(ev: string, video: HTMLVideoElement | null): void {
  const root = playerRoot();
  if (root === null && video === null) return;
  const duration = video?.duration ?? Number.NaN;
  const delta =
    content.lengthSeconds !== null && Number.isFinite(duration) ? duration - content.lengthSeconds : null;
  const state = call(root, 'getPlayerState');
  const adState = call(root, 'getAdState');
  const playing = dig(call(root, 'getVideoData'), 'video_id');
  const record: MediaRecord = {
    t: now(),
    ev,
    ct: video ? Math.round(video.currentTime * 10) / 10 : null,
    paused: video?.paused ?? true,
    loop: video?.loop ?? false,
    portrait:
      video && video.videoWidth > 0 && video.videoHeight > 0 ? video.videoHeight > video.videoWidth : null,
    ad: root?.classList.contains('ad-showing') ?? false,
    adInt: root?.classList.contains('ad-interrupting') ?? false,
    adMod: (root?.querySelector('.ytp-ad-module')?.childElementCount ?? 0) > 0,
    state: typeof state === 'number' ? state : null,
    adState: typeof adState === 'number' ? adState : null,
    idMatch: typeof playing === 'string' && content.id !== null ? playing === content.id : null,
    durDelta: delta !== null && Math.abs(delta) <= 5 ? Math.round(delta * 100) / 100 : null,
    durOther: delta !== null && Math.abs(delta) > 5,
  };
  // A poll is recorded only when something other than the clock and the position changed.
  const key = JSON.stringify({ ...record, t: 0, ct: 0, ev: '' });
  if (ev === 'poll' && key === lastSampleKey) return;
  lastSampleKey = key;
  if (media.length < 800) media.push(record);
}

const MEDIA_EVENTS = [
  'loadstart',
  'loadedmetadata',
  'loadeddata',
  'canplay',
  'play',
  'playing',
  'pause',
  'waiting',
  'seeking',
  'seeked',
  'ended',
  'emptied',
  'durationchange',
];
for (const type of MEDIA_EVENTS) {
  window.addEventListener(
    type,
    (event) => {
      const target = event.target;
      if (target instanceof HTMLVideoElement && target.closest(SELECTORS.playerRoot) !== null)
        sample(type, target);
    },
    true,
  );
}
setInterval(() => {
  if (playerRoot() !== null) sample('poll', mainVideo());
}, 200);

// ---------------------------------------------------------------------------------------------
// Requests from the isolated world.
// ---------------------------------------------------------------------------------------------

const ytcfgGet = (key: string): unknown => {
  try {
    const get = dig(page.ytcfg, 'get');
    return typeof get === 'function' ? (get as (name: string) => unknown).call(page.ytcfg, key) : undefined;
  } catch {
    return undefined;
  }
};

async function waitForGlobal(name: string, waitMs: number): Promise<unknown> {
  const deadline = performance.now() + waitMs;
  while (!page[name] && performance.now() < deadline) await sleep(50);
  return page[name];
}

/** The last `yt-navigate-finish` at or after `since`: the data of this navigation, never of an earlier one. */
const finishSince = (since: unknown): NavRecord | undefined =>
  navs.findLast((nav) => nav.type === 'yt-navigate-finish' && nav.t >= Number(since ?? 0));

async function pageInfo(args: Obj): Promise<unknown> {
  // The page fills its configuration in a moment after the script that defines it has run.
  const deadline = performance.now() + Number(args.waitMs ?? 0);
  while (typeof ytcfgGet('LOGGED_IN') !== 'boolean' && performance.now() < deadline) await sleep(100);
  checkMarks();
  const context = ytcfgGet('INNERTUBE_CONTEXT');
  const loggedIn = ytcfgGet('LOGGED_IN');
  const language = ytcfgGet('HL');
  const registrations = await navigator.serviceWorker.getRegistrations().then(
    (list) => list.length,
    () => -1,
  );
  const autonav = document.querySelector('.ytp-autonav-toggle-button')?.getAttribute('aria-checked');
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  return {
    loggedIn: typeof loggedIn === 'boolean' ? loggedIn : null,
    ytcfg: typeof dig(page.ytcfg, 'get') === 'function',
    contextKeys: isObj(context) ? safeKeys(Object.keys(context)) : [],
    clientKeys: isObj(dig(context, 'client')) ? safeKeys(Object.keys(dig(context, 'client') as Obj)) : [],
    apiKeyPresent: typeof ytcfgGet('INNERTUBE_API_KEY') === 'string',
    englishUi: typeof language === 'string' ? /^en\b/i.test(language) : null,
    serviceWorkerControlsPage: Boolean(navigator.serviceWorker?.controller),
    serviceWorkerRegistrations: registrations,
    autoplayToggle: autonav === 'true' ? true : autonav === 'false' ? false : null,
    navigationType: typeof navigation?.type === 'string' ? navigation.type : null,
    globals: {
      ytInitialData: Boolean(page.ytInitialData),
      ytInitialPlayerResponse: Boolean(page.ytInitialPlayerResponse),
    },
    marks: { ...marks },
  };
}

async function initialData(args: Obj): Promise<unknown> {
  const fromNav = args.source === 'nav';
  const raw = fromNav
    ? dig(finishSince(args.since)?.detail, 'response', 'response')
    : await waitForGlobal('ytInitialData', Number(args.waitMs ?? 0));
  if (!isObj(raw)) return { present: false };
  const shortIds = shortIdsIn(raw);
  const rowShortIds = rowShortIdsIn(raw);
  const longIds = longIdsIn(raw);
  const seen = new RawStrings();
  seen.addDocument(raw);
  const exported = {
    fixture: sanitize('initial-data', raw, createContext()) ?? null,
    shape: { ...describeShortsData(raw), videoRows: describeVideoRows(raw) },
  };
  return {
    present: true,
    export: guardedParts(exported, seen, [...shortIds, ...rowShortIds, ...longIds]),
    // PRIVATE: needed to navigate and to benchmark. Never written to the report.
    private: { shortIds, rowShortIds, longIds },
  };
}

/**
 * Whether a duration-like field inside this page's Shorts items is the real length. The lengths
 * that the benchmark looked up come in, counts go out, and nothing is kept.
 */
async function lengthFields(args: Obj): Promise<unknown> {
  const raw = await waitForGlobal('ytInitialData', 0);
  if (!isObj(raw)) return { present: false };
  const lengths = isObj(args.lengths) ? args.lengths : {};
  return { present: true, export: guarded(describeLengthFields(raw, lengths), null) };
}

async function playerResponse(args: Obj): Promise<unknown> {
  const fromNav = args.source === 'nav';
  const raw = fromNav
    ? dig(finishSince(args.since)?.detail, 'response', 'playerResponse')
    : await waitForGlobal('ytInitialPlayerResponse', Number(args.waitMs ?? 0));
  if (!isObj(raw)) return { present: false };
  const id = dig(raw, 'videoDetails', 'videoId');
  const seen = new RawStrings();
  seen.addDocument(raw);
  const urlId = new URLSearchParams(location.search).get('v');
  const exported = {
    fixture: sanitize('player-response', raw, createContext()) ?? null,
    shape: { ...describePlayerResponse(raw), idMatchesUrl: typeof id === 'string' && id === urlId },
  };
  return { present: true, export: guardedParts(exported, seen, isVideoId(id) ? [id] : []) };
}

function describeNav(nav: NavRecord): unknown {
  const detail = nav.detail;
  if (!isObj(detail)) {
    const plain = { type: nav.type, t: nav.t, hasPlayer: nav.hasPlayer };
    const withKeys = guarded({ ...plain, keys: nav.keys }, null);
    return 'refusedByGuard' in withKeys ? { ...plain, refusedByGuard: withKeys.refusedByGuard } : withKeys;
  }
  const player = findPlayer(detail);
  const data = dig(detail, 'response', 'response');
  // Null when the detail cannot be cloned, which is also when an isolated-world script cannot read it.
  const cloneMs = ((): number | null => {
    try {
      const started = performance.now();
      structuredClone(detail);
      return Math.round((performance.now() - started) * 10) / 10;
    } catch {
      return null;
    }
  })();
  const cloneable = cloneMs !== null;
  const url = dig(detail, 'url') ?? dig(detail, 'response', 'url');
  const ids = [
    dig(detail, 'endpoint', 'watchEndpoint', 'videoId'),
    dig(detail, 'endpoint', 'reelWatchEndpoint', 'videoId'),
    dig(player, 'videoDetails', 'videoId'),
  ].filter(isVideoId);
  const seen = new RawStrings();
  seen.addDocument(detail);
  const exported = {
    fixture: sanitize('nav-detail', detail, createContext()) ?? null,
    shape: {
      keys: keyTree(detail, 2),
      pageType: keepEnum('pageType', detail.pageType) ?? null,
      fromHistory: typeof detail.fromHistory === 'boolean' ? detail.fromHistory : null,
      jsonChars: jsonLength(detail),
      cloneable,
      cloneMs,
      urlHasMarker: typeof url === 'string' && url.includes('cw_src='),
      player: isObj(player) ? describePlayerResponse(player) : null,
      pageData: isObj(data) ? describeShortsData(data) : null,
    },
  };
  // The sample and the shape are guarded apart: a refusal of one still leaves the other, and when the event happened.
  return {
    type: nav.type,
    t: nav.t,
    hasPlayer: nav.hasPlayer,
    ...guardedParts(exported, seen, [
      ...ids,
      ...shortIdsIn(data),
      ...rowShortIdsIn(data),
      ...longIdsIn(data),
    ]),
  };
}

function timeline(args: Obj): unknown {
  checkMarks();
  const since = Number(args.since ?? 0);
  return {
    marks: { ...marks },
    content: {
      known: content.id !== null,
      lengthKnown: content.lengthSeconds !== null,
      shortsEligible: content.shortsEligible,
    },
    navs: navs.filter((nav) => nav.t >= since).map(describeNav),
    media: media.filter((record) => record.t >= since),
  };
}

const ATTRIBUTE_NAME = /^[a-z][a-z0-9_-]{0,30}$/;
const attributeNames = (element: Element | null): string[] =>
  element === null
    ? []
    : [
        ...new Set(element.getAttributeNames().map((name) => (ATTRIBUTE_NAME.test(name) ? name : '?'))),
      ].sort();

function hrefShape(element: Element | null): string {
  const href = element?.getAttribute('href');
  if (href === null || href === undefined) return 'none';
  if (/^\/shorts\/?$/.test(href)) return '/shorts/';
  if (/^\/shorts\/[A-Za-z0-9_-]{11}$/.test(href)) return '/shorts/{id}';
  if (href.startsWith('/shorts')) return '/shorts...';
  return 'other';
}

/**
 * The guide entries, read through the data YouTube's own elements hold, to find the Shorts entry
 * without its label. Only entries that carry a system icon are described or counted: the others
 * are an account's subscriptions.
 */
function guide(): unknown {
  const entries = [...document.querySelectorAll(SELECTORS.guideEntries)];
  const shown: Record<string, boolean> = {};
  const icons: Record<string, string[]> = {};
  // Entries whose anchor is not a link, by icon. If the Shorts entry were the only one, a style rule could find it.
  const linkless: Record<string, string[]> = {};
  const linklessWithoutIcon: Record<string, number> = {};
  const positions: Record<string, number> = {};
  const shorts: unknown[] = [];
  let reference: unknown = null;
  for (const entry of entries) {
    const tag = entry.localName;
    // The entry's place among the elements of its kind: how the isolated world finds the same element.
    const index = positions[tag] ?? 0;
    positions[tag] = index + 1;
    const displayed = isOnScreen(entry);
    shown[tag] = (shown[tag] ?? false) || displayed;
    const data = (entry as unknown as Obj).data;
    // A link entry carries a navigation endpoint. The wide guide's Shorts entry carries a service endpoint.
    const endpointKey = isObj(dig(data, 'navigationEndpoint'))
      ? 'navigationEndpoint'
      : isObj(dig(data, 'serviceEndpoint'))
        ? 'serviceEndpoint'
        : null;
    const endpoint = endpointKey === null ? undefined : dig(data, endpointKey);
    const url = dig(endpoint, 'commandMetadata', 'webCommandMetadata', 'url');
    const iconType = keepEnum('iconType', dig(data, 'icon', 'iconType')) ?? null;
    const anchor = entry.querySelector('a');
    const isLink = anchor !== null && anchor.hasAttribute('href');
    if (iconType === null) {
      if (!isLink) linklessWithoutIcon[tag] = (linklessWithoutIcon[tag] ?? 0) + 1;
      continue;
    }
    const list = (icons[tag] ??= []);
    if (list.length < 14) list.push(iconType);
    if (!isLink) {
      const without = (linkless[tag] ??= []);
      if (without.length < 14) without.push(iconType);
    }
    const isShorts = isGuideShortsEntry(data) || hrefShape(anchor).startsWith('/shorts');
    const describe = (): unknown => ({
      tag,
      index,
      displayed,
      iconType,
      positionAmongIcons: list.length,
      adapterSaysShorts: isGuideShortsEntry(data),
      endpointKey,
      reelWatchEndpoint: isObj(dig(endpoint, 'reelWatchEndpoint')),
      webPageType:
        keepEnum('webPageType', dig(endpoint, 'commandMetadata', 'webCommandMetadata', 'webPageType')) ??
        null,
      dataUrlShape:
        typeof url === 'string'
          ? /^\/shorts\/?$/.test(url)
            ? '/shorts/'
            : url.startsWith('/shorts/')
              ? '/shorts/{id}'
              : 'other'
          : 'none',
      dataKeys: keyTree(data, 4),
      anchorHref: hrefShape(anchor),
      anchorAttributes: attributeNames(anchor),
      entryAttributes: attributeNames(entry),
      element: describeElement(entry, true),
      inside: [...entry.querySelectorAll('*')].slice(0, 24).map((child) => describeElement(child, true)),
      matchesSelector: entry.matches(
        tag === 'ytd-guide-entry-renderer' ? SELECTORS.guideShortsEntry : SELECTORS.miniGuideShortsEntry,
      ),
    });
    if (isShorts && shorts.length < 6) shorts.push(describe());
    else if (!isShorts && reference === null && tag === 'ytd-guide-entry-renderer') reference = describe();
  }
  return { shown, icons, linkless, linklessWithoutIcon, shorts, reference };
}

/** Asks YouTube's own router for an in-page navigation to a watch page, the way a click inside the app does. */
async function navigate(args: Obj): Promise<unknown> {
  const videoId = args.videoId;
  if (!isVideoId(videoId)) return { strategy: 'none', reason: 'no-id' };
  const before = navs.filter((nav) => nav.type === 'yt-navigate-start').length;
  const started = async (): Promise<boolean> => {
    for (let i = 0; i < 25; i += 1) {
      if (navs.filter((nav) => nav.type === 'yt-navigate-start').length > before) return true;
      await sleep(100);
    }
    return false;
  };
  const url = `/watch?v=${videoId}`;
  const app = document.querySelector('ytd-app');
  if (app !== null) {
    const endpoint = {
      commandMetadata: { webCommandMetadata: { url, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
      watchEndpoint: { videoId },
    };
    app.dispatchEvent(
      new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint } }),
    );
    if (await started()) return { strategy: 'yt-navigate' };
  }
  // Second way: a history entry plus the event the browser fires for Back and Forward.
  history.pushState(null, '', url);
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  if (await started()) return { strategy: 'popstate' };
  return { strategy: 'none', reason: 'router-did-not-react' };
}

/** A cheap answer for the isolated script to poll while it waits for navigation or playback. */
function status(args: Obj): unknown {
  const since = Number(args.since ?? 0);
  const recent = media.filter((record) => record.t >= since);
  const count = (type: string): number => navs.filter((nav) => nav.type === type && nav.t >= since).length;
  const withoutAd = (record: MediaRecord): boolean => record.ev === 'playing' && !record.ad && !record.adInt;
  const root = playerRoot();
  const video = mainVideo();
  const adNow =
    root !== null && (root.classList.contains('ad-showing') || root.classList.contains('ad-interrupting'));
  // Judged on the video as it is now: during an in-page navigation `playing` can come before the page says what its video is.
  const lengthMatches =
    video !== null &&
    content.lengthSeconds !== null &&
    Number.isFinite(video.duration) &&
    Math.abs(video.duration - content.lengthSeconds) <= 1.5;
  // The player's own states since then (YouTube's numbers: 0 ended, 1 playing, 2 paused, 3 buffering).
  const playerStates: Record<string, number> = {};
  for (const record of recent) {
    if (record.state === null) continue;
    playerStates[String(record.state)] = (playerStates[String(record.state)] ?? 0) + 1;
  }
  return {
    now: now(),
    navStarts: count('yt-navigate-start'),
    navFinishes: count('yt-navigate-finish'),
    playing: recent.some((record) => record.ev === 'playing'),
    playingWithoutAd: recent.some(withoutAd),
    contentPlaying: recent.some(withoutAd) && !adNow && video !== null && !video.paused && lengthMatches,
    adNow,
    adSeen: adNow || recent.some((record) => record.ad || record.adInt),
    playerStates,
    contentKnown: content.id !== null,
    videoPresent: video !== null,
  };
}

async function handle(op: MainOp, args: Obj): Promise<unknown> {
  switch (op) {
    case 'status':
      return status(args);
    case 'page-info':
      return pageInfo(args);
    case 'initial-data':
      return initialData(args);
    case 'player-response':
      return playerResponse(args);
    case 'timeline':
      return timeline(args);
    case 'guide':
      return guide();
    case 'navigate':
      return navigate(args);
    case 'client-context':
      // PRIVATE: the page's own request context, for same-origin requests made by the benchmark. Never stored.
      return { private: { context: ytcfgGet('INNERTUBE_CONTEXT') ?? null } };
    case 'length-fields':
      return lengthFields(args);
    case 'reset-timeline':
      navs = [];
      media = [];
      lastSampleKey = '';
      return undefined;
  }
}

/** Error text for the report: the kind of error and a message reduced to plain words. */
const describeError = (error: unknown): string => {
  const name = error instanceof Error ? error.name : 'Error';
  const message = error instanceof Error ? error.message : String(error);
  return `${name}: ${message.replace(/[^A-Za-z0-9 _.,:()'-]/g, '?').slice(0, 160)}`;
};

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const message = event.data as Partial<MainRequest> | null;
  if (
    !isObj(message) ||
    message[CHANNEL] !== 'req' ||
    typeof message.id !== 'number' ||
    typeof message.op !== 'string'
  )
    return;
  const id = message.id;
  const reply = (response: Omit<MainResponse, typeof CHANNEL | 'id'>): void => {
    try {
      window.postMessage({ [CHANNEL]: 'res', id, ...response }, location.origin);
    } catch (error) {
      window.postMessage({ [CHANNEL]: 'res', id, ok: false, error: describeError(error) }, location.origin);
    }
  };
  handle(message.op as MainOp, isObj(message.args) ? message.args : {}).then(
    (result) => reply({ ok: true, result }),
    (error: unknown) => reply({ ok: false, error: describeError(error) }),
  );
});
