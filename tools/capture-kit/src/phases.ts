/**
 * The scripted run. One tab walks through the pages the Milestone 0 spikes need, and each phase
 * writes sanitised fixtures and spike results (timings, counts, flags, names) to the report.
 *
 * The run survives full page loads: the phase to run next is kept in the kit's own storage, and the
 * content script of the next document picks it up. Every wait has a time limit and every phase is
 * wrapped, so a page that misbehaves costs one phase, not the run.
 */
import { probe, SELECTORS } from '../../../src/yt/adapters.ts';
import { sanitizeDom, type DomNode } from '../../sanitizer/dom.ts';
import type { Session } from '../../sanitizer/fixture.ts';
import { createContext } from '../../sanitizer/sanitize.ts';
import { SANITIZER_VERSION } from '../../sanitizer/synth.ts';
import { distribution, playerEndpoint, pool, watchHtml } from './bench.ts';
import {
  anchorChains,
  customElementsIn,
  describeElement,
  isDisplayed,
  isOnScreen,
  rawSkeleton,
  recordPageStrings,
} from './domtools.ts';
import {
  assertCurrent,
  describeError,
  loadReport,
  localDate,
  marker,
  note,
  rpc,
  RunStopped,
  saveRun,
  seen,
  sleep,
  StaleDocument,
  until,
  updateReport,
} from './env.ts';
import { guardedParts, isRefusal, RawStrings } from './guard.ts';
import {
  AD_HUNT_LIMIT,
  LAB_BENCH,
  nextPhase,
  SEARCH_PATH,
  STORAGE,
  type Phase,
  type ReportFixture,
  type RunState,
} from './protocol.ts';
import { adSummary, closeReport } from './report.ts';

interface Outcome {
  next: Phase;
  /** Continue in a new document at this URL. Without it the next phase runs in this document. */
  load?: string;
  priv?: RunState['priv'];
  attempts?: RunState['attempts'];
  idsFrom?: RunState['idsFrom'];
  adHunt?: number;
  autoplaySwitchedOn?: boolean;
  /** The same phase goes on with another video: its time limit starts again. */
  restartClock?: boolean;
  /** The phase had nothing to work with. The report says why, and does not list it among the steps that ran. */
  leftOut?: string;
}

interface PhaseContext {
  /** No phase has finished in this document yet. */
  fresh: boolean;
  /** This document exists because an in-page navigation turned into a full page load. */
  fellBack: boolean;
}

interface StepResult {
  fixtures: ReportFixture[];
  spikes: Record<string, unknown>;
}

type Info = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- loose JSON from the page world

const tally = (values: readonly unknown[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const value of values) counts[String(value)] = (counts[String(value)] ?? 0) + 1;
  return counts;
};
const count = (selector: string, scope: ParentNode = document): number => {
  try {
    return scope.querySelectorAll(selector).length;
  } catch {
    return -1;
  }
};
const mainVideo = (): HTMLVideoElement | null =>
  document.querySelector<HTMLVideoElement>(SELECTORS.mainVideo);
const watchId = (): string | null =>
  location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;
const watchUrl = (id: string, marked = false): string => `/watch?v=${id}${marked ? '&cw_src=shorts' : ''}`;
/** The kind of page the tab is on, never its address. */
const pageKind = (): string => {
  const path = location.pathname;
  if (path === '/') return 'home';
  if (path === '/watch') return 'watch';
  if (path === '/results') return 'results';
  if (path.startsWith('/feed/')) return 'feed';
  if (path.startsWith('/shorts')) return 'shorts';
  return 'other';
};

let session: Session | null = null;

async function detectSession(): Promise<Info> {
  // The page fills in its configuration a moment after the document starts: wait for it.
  const info = await rpc<Info>('page-info', { waitMs: 12_000 }, 25_000);
  if (info.loggedIn === true) session = 'logged-in';
  else if (info.loggedIn === false) session = 'logged-out';
  else if (document.querySelector('ytd-masthead #avatar-btn')) session = 'logged-in';
  else if (document.querySelector('ytd-masthead a[href*="ServiceLogin"]')) session = 'logged-out';
  await updateReport((report) => {
    if (session !== null) report.run.session = session;
  });
  return info;
}

/** Adds a step's fixtures and spike results to the report, under `key` (a phase name, as a rule). */
async function save(key: string, step: StepResult): Promise<void> {
  await updateReport((report) => {
    for (const fixture of step.fixtures) {
      report.fixtures = report.fixtures.filter((existing) => existing.name !== fixture.name);
      report.fixtures.push(fixture);
    }
    report.spikes[key] = { ...(report.spikes[key] as object | undefined), ...step.spikes };
  });
}

/** For the report: says that the guard refused a sample, next to whatever else was learned about it. */
const refusedSample = (sample: unknown): { sample?: unknown } => (isRefusal(sample) ? { sample } : {});

/** Wraps sanitised data as a named fixture. Without a known session a fixture cannot be labelled, so none is made. */
function fixture(
  step: StepResult,
  kind: ReportFixture['header']['kind'],
  pageLabel: string,
  data: unknown,
): void {
  if (session === null || data === null || data === undefined || typeof data !== 'object') return;
  if (isRefusal(data)) return;
  step.fixtures.push({
    name: `${pageLabel}.${session}.${kind}`,
    header: { kind, page: pageLabel, captureDate: localDate(), session, sanitizerVersion: SANITIZER_VERSION },
    data: data as ReportFixture['data'],
  });
}

function reload(run: RunState, phase: Phase, url: string): Outcome {
  const attempts = { ...run.attempts, [phase]: (run.attempts[phase] ?? 0) + 1 };
  if ((attempts[phase] ?? 0) > 2) throw new Error(`the page for this phase could not be reached`);
  return { next: phase, load: url, attempts };
}

// ---------------------------------------------------------------------------------------------
// Collectors shared by several phases.
// ---------------------------------------------------------------------------------------------

/** PRIVATE: the real ids a page named. `rowShortIds` are Shorts that the page lists as ordinary video rows. */
interface PageIds {
  shortIds: string[];
  longIds: string[];
  rowShortIds: string[];
}
const NO_IDS: PageIds = { shortIds: [], longIds: [], rowShortIds: [] };

/** Page data (`ytInitialData`, or the data of the last in-page navigation): fixture, shape, and the private ids. */
async function capturePageData(
  step: StepResult,
  label: string,
  source: 'page' | 'nav',
  waitMs = 12_000,
  /** For `nav`: only a navigation that finished at or after this time counts. */
  since = 0,
): Promise<PageIds> {
  const answer = await rpc<Info>('initial-data', { source, waitMs, since }, waitMs + 20_000);
  if (!answer.present) {
    step.spikes.pageData = { present: false };
    return NO_IDS;
  }
  fixture(step, 'initial-data', label, answer.export?.fixture);
  step.spikes.pageData = { present: true, ...answer.export?.shape, ...refusedSample(answer.export?.fixture) };
  return { ...NO_IDS, ...(answer.private as Partial<PageIds> | undefined) };
}

/**
 * The run's ids with the ordinary videos of one more page added at the end, so that the positions
 * of the ones already there stay what they were. A watch page lists thirty or more recommendations,
 * where a search may list two.
 */
function withMoreVideos(priv: RunState['priv'], found: readonly string[]): RunState['priv'] {
  const longIds = [...priv.longIds];
  for (const id of found)
    if (!longIds.includes(id) && !priv.shortIds.includes(id) && longIds.length < 24) longIds.push(id);
  return { shortIds: priv.shortIds, longIds };
}

async function capturePlayer(
  step: StepResult,
  label: string,
  source: 'page' | 'nav',
  withFixture = true,
  since = 0,
): Promise<void> {
  const answer = await rpc<Info>('player-response', {
    source,
    waitMs: source === 'page' ? 4000 : 0,
    since,
  });
  if (!answer.present) {
    step.spikes.player = { present: false };
    return;
  }
  if (withFixture) fixture(step, 'player-response', label, answer.export?.fixture);
  step.spikes.player = { ...answer.export?.shape, ...refusedSample(answer.export?.fixture) };
}

interface PlaybackWait {
  contentPlaying: boolean;
  playing: boolean;
  adSeen: boolean;
  /** The kit called `play()` because nothing had started by itself: `started`, `refused` or null. */
  playCall: 'started' | 'refused' | null;
  waitedMs: number;
}

/** How long a step waits for the page's own video once an advertisement has been seen. */
const AD_WAIT_MS = 100_000;

/** Waits for the page's own video (not an ad) to play. Never clicks anything; calls `play()` once if nothing starts. */
async function waitForContent(since: number, timeoutMs: number): Promise<PlaybackWait> {
  const started = performance.now();
  const result: PlaybackWait = {
    contentPlaying: false,
    playing: false,
    adSeen: false,
    playCall: null,
    waitedMs: 0,
  };
  let limit = timeoutMs;
  for (;;) {
    const status = await rpc<Info>('status', { since }).catch(() => null);
    const elapsed = performance.now() - started;
    if (status) {
      result.playing = Boolean(status.playing);
      if (status.adNow && !result.adSeen) {
        result.adSeen = true;
        // An ad may run for a while, and the kit never skips one. What matters most is the moment it hands over to the video.
        limit = Math.max(limit, AD_WAIT_MS);
      }
      if (status.contentPlaying) {
        result.contentPlaying = true;
        break;
      }
      if (result.playCall === null && elapsed > 6000 && !status.playing && !status.adNow) {
        const video = mainVideo();
        if (video?.paused) {
          result.playCall = await video.play().then(
            () => 'started' as const,
            () => 'refused' as const,
          );
        }
      }
    }
    if (elapsed >= limit) break;
    await sleep(250);
  }
  result.waitedMs = Math.round(performance.now() - started);
  return result;
}

/**
 * Lets a page finish announcing itself before its timeline is read: the navigation event of a full
 * page load can come after the video has started, and a few events trail every navigation.
 */
async function settle(since: number): Promise<void> {
  await until(async () => (await rpc<Info>('status', { since })).navFinishes > 0, 8000, 200);
  await sleep(1200);
}

/** Turns the page world's timeline into fixtures for the navigation events and into playback timings. */
async function captureTimeline(
  step: StepResult,
  label: string,
  since: number,
  withFixtures = true,
): Promise<void> {
  const timeline = await rpc<Info>('timeline', { since }, 60_000);
  const navs = timeline.navs as Info[];
  const media = timeline.media as Info[];
  const first = (test: (record: Info) => boolean): number | null => media.find(test)?.t ?? null;
  const withoutAd = (record: Info): boolean => record.ev === 'playing' && !record.ad && !record.adInt;

  const navSummaries: unknown[] = [];
  const named = new Map<string, number>();
  for (const nav of navs) {
    navSummaries.push({
      type: nav.type,
      t: nav.t,
      hasPlayer: nav.hasPlayer,
      ...(nav.shape ? { shape: nav.shape } : {}),
      ...(nav.keys ? { keys: nav.keys } : {}),
      ...(nav.refusedByGuard ? { refusedByGuard: nav.refusedByGuard } : {}),
      ...refusedSample(nav.fixture),
    });
    if (
      withFixtures &&
      nav.fixture &&
      (nav.type === 'yt-navigate-start' || nav.type === 'yt-navigate-finish')
    ) {
      const short = nav.type === 'yt-navigate-start' ? 'nav-start' : 'nav-finish';
      const seenBefore = named.get(short) ?? 0;
      named.set(short, seenBefore + 1);
      if (seenBefore === 0) fixture(step, 'nav-detail', `${label}-${short}`, nav.fixture);
    }
  }
  const loadstart = first((record) => record.ev === 'loadstart');
  const finish = navs.find((nav) => nav.type === 'yt-navigate-finish');
  const start = navs.find((nav) => nav.type === 'yt-navigate-start');
  const classified = navs.find((nav) => nav.hasPlayer);
  step.spikes.timeline = {
    since,
    marks: timeline.marks,
    content: timeline.content,
    navStart: start?.t ?? null,
    navFinish: finish?.t ?? null,
    /** First event of this navigation that carried a player response, and which event it was. */
    firstEventWithPlayer: classified ? { type: classified.type, t: classified.t } : null,
    loadstart,
    loadedmetadata: first((record) => record.ev === 'loadedmetadata'),
    portraitAtMetadata: media.find((record) => record.ev === 'loadedmetadata')?.portrait ?? null,
    firstPlay: first((record) => record.ev === 'play'),
    firstPlaying: first((record) => record.ev === 'playing'),
    /** The first `playing` of the source that was loaded during this navigation, not of the page before it. */
    firstPlayingAfterLoadstart: first((record) => record.ev === 'playing' && record.t >= (loadstart ?? 0)),
    firstPlayingDuringAd: first((record) => record.ev === 'playing' && (record.ad || record.adInt)),
    firstPlayingWithoutAd: first(withoutAd),
    firstContentPlaying: first(
      (record) => withoutAd(record) && record.durDelta !== null && Math.abs(record.durDelta) <= 1.5,
    ),
    adSeen: media.some((record) => record.ad || record.adInt),
    ended: media.filter((record) => record.ev === 'ended').length,
    navs: navSummaries,
    media: media.slice(0, 160),
    mediaRecords: media.length,
  };
}

const sanitizeTree = (root: Element | null, kept: readonly (Element | null)[]): DomNode | undefined => {
  if (root === null) return undefined;
  const raw = rawSkeleton(
    root,
    kept.filter((element): element is Element => element !== null),
  );
  return raw === undefined ? undefined : sanitizeDom(raw, createContext());
};

/** Selector probe, link positions and a sanitised skeleton, all checked against the page's readable strings. */
function captureDom(
  step: StepResult,
  label: string,
  root: Element | null,
  kept: readonly (Element | null)[],
  extra: Record<string, unknown>,
  realIds: readonly string[],
  /** Without it only the counts are reported: the page is not what the sample's name would claim. */
  withFixture = true,
): void {
  const pageStrings = new RawStrings();
  recordPageStrings(root ?? document.body, pageStrings);
  // Each part is guarded on its own, so a refusal of one count does not cost the skeleton, or the other way round.
  const { skeleton, ...rest } = guardedParts(
    {
      skeleton: sanitizeTree(root, kept) ?? null,
      probe: probe(document),
      shortsLinks: anchorChains(document, SELECTORS.anyShortsLink),
      ...extra,
    },
    pageStrings,
    realIds,
  );
  if (withFixture) fixture(step, 'dom', label, skeleton);
  step.spikes.dom = {
    ...rest,
    ...refusedSample(skeleton),
    ...(withFixture ? {} : { sampleLeftOut: true }),
  };
}

/** The buttons of a shelf that are not part of an item, each with three ancestors: where "show more" lives. */
const shelfButtons = (shelf: Element, itemSelector: string): string[] =>
  [...shelf.querySelectorAll('button')]
    .filter((button) => button.closest(itemSelector) === null)
    .slice(0, 6)
    .map((button) =>
      [
        button,
        button.parentElement,
        button.parentElement?.parentElement,
        button.parentElement?.parentElement?.parentElement,
      ]
        .filter((element): element is HTMLElement => element instanceof HTMLElement)
        .map((element) => describeElement(element, true))
        .join(' < '),
    );

function captureGridDom(step: StepResult, label: string, realIds: readonly string[]): void {
  const grid = document.querySelector(SELECTORS.homeGrid);
  const shelves = [...document.querySelectorAll(SELECTORS.homeShelf)].slice(0, 4);
  // The grid itself is kept too, so that a page without a feed still leaves a skeleton.
  const kept: Element[] = grid === null ? [...shelves] : [grid, ...shelves];
  for (const shelf of shelves) kept.push(...[...shelf.querySelectorAll('a[href^="/shorts"]')].slice(0, 12));
  const ordinary = [...(grid?.querySelectorAll('ytd-rich-item-renderer') ?? [])]
    .filter((item) => item.closest(SELECTORS.homeShelf) === null)
    .slice(0, 3);
  for (const item of ordinary) kept.push(item.querySelector('a[href^="/watch"]') ?? item);

  const shelfShapes = shelves.map((shelf) => {
    const items = [...shelf.querySelectorAll('ytd-rich-item-renderer')];
    return {
      element: describeElement(shelf),
      section: shelf.closest('ytd-rich-section-renderer') !== null,
      items: items.length,
      itemsDisplayed: items.filter(isDisplayed).length,
      itemsWithHiddenAttribute: items.filter((item) => item.hasAttribute('hidden')).length,
      tiles: count('ytm-shorts-lockup-view-model', shelf),
      tileLinks: count(SELECTORS.shortsTileLink, shelf),
      buttons: shelfButtons(shelf, 'ytd-rich-item-renderer'),
      customElements: customElementsIn(shelf, 30),
    };
  });
  const browse = grid?.closest('ytd-browse') ?? null;
  captureDom(
    step,
    label,
    browse ?? grid,
    kept,
    {
      shelves: shelfShapes,
      gridItems: count('ytd-rich-item-renderer', grid ?? document),
      // What the page is made of, by element name: a browser without watch history gets no feed.
      pageElements: customElementsIn(browse ?? grid ?? document.body, 40),
    },
    realIds,
  );
}

const SEARCH_TILE = 'ytm-shorts-lockup-view-model-v2, ytm-shorts-lockup-view-model';

/** The search page: its Shorts shelves, and the rows that list a Short as if it were a video. */
function captureSearchDom(step: StepResult, label: string, realIds: readonly string[]): void {
  const root =
    document.querySelector('ytd-search') ?? document.querySelector('ytd-two-column-search-results-renderer');
  const shelves = [...document.querySelectorAll(SELECTORS.searchShelf)].slice(0, 3);
  const kept: Element[] = [...shelves];
  for (const shelf of shelves) kept.push(...[...shelf.querySelectorAll('a[href^="/shorts"]')].slice(0, 8));
  const rows = [...document.querySelectorAll('ytd-video-renderer')];
  const isShortRow = (row: Element): boolean => row.querySelector('a[href^="/shorts/"]') !== null;
  const shortRows = rows.filter(isShortRow);
  const longRows = rows.filter((row) => !isShortRow(row));
  for (const row of [...longRows.slice(0, 2), ...shortRows.slice(0, 2)])
    kept.push(row.querySelector('a#thumbnail') ?? row);

  const shelfShapes = shelves.map((shelf) => {
    const tiles = [...shelf.querySelectorAll('ytm-shorts-lockup-view-model')];
    return {
      element: describeElement(shelf, true),
      inside: describeElement(shelf.parentElement ?? shelf),
      tiles: tiles.length,
      tilesDisplayed: tiles.filter(isDisplayed).length,
      tileLinks: count(SELECTORS.shortsTileLink, shelf),
      buttons: shelfButtons(shelf, SEARCH_TILE),
      customElements: customElementsIn(shelf, 30),
    };
  });
  captureDom(
    step,
    label,
    root,
    kept,
    {
      shelves: shelfShapes,
      videoRows: { total: rows.length, linkingToShorts: shortRows.length },
      reelShelves: count(SELECTORS.watchSidebarShelf),
    },
    realIds,
  );
}

/**
 * `loaded` is false when the navigation to the watch page never finished. The page then shows the
 * empty watch layout that YouTube keeps in every document, which is not a sample of a watch page.
 */
function captureWatchDom(step: StepResult, label: string, realIds: readonly string[], loaded = true): void {
  const sidebar = document.querySelector(SELECTORS.watchSidebar);
  const shortsLinks = [...(sidebar?.querySelectorAll('a[href^="/shorts"]') ?? [])];
  const kept: (Element | null)[] = [
    document.querySelector(SELECTORS.playerRoot),
    mainVideo(),
    sidebar,
    document.querySelector(SELECTORS.watchSidebarResults),
    ...[...document.querySelectorAll(SELECTORS.watchSidebarShelf)].slice(0, 2),
    ...shortsLinks.slice(0, 6),
    ...[...(sidebar?.querySelectorAll('a[href^="/watch?v="]') ?? [])].slice(0, 3),
  ];
  const root =
    document.querySelector('ytd-watch-flexy') ??
    document.querySelector('ytd-watch-grid') ??
    document.querySelector('#columns');
  captureDom(
    step,
    label,
    root,
    kept,
    {
      sidebar: {
        present: sidebar !== null,
        shortsLinks: shortsLinks.length,
        shelfElements: count(SELECTORS.watchSidebarShelf),
        customElements: sidebar ? customElementsIn(sidebar, 40) : [],
      },
      playerClasses: [...(document.querySelector(SELECTORS.playerRoot)?.classList ?? [])]
        .filter((name) => /^[a-z][a-z0-9-]{0,40}$/.test(name))
        .slice(0, 30),
    },
    realIds,
    loaded,
  );
}

// ---------------------------------------------------------------------------------------------
// Experiments.
// ---------------------------------------------------------------------------------------------

const browseRequests = (): number =>
  performance.getEntriesByType('resource').filter((entry) => entry.name.includes('/youtubei/v1/browse'))
    .length;

/** Section 7.1, "show more": are the extra items of a Shorts shelf already in the page, or fetched on demand? */
async function showMore(): Promise<unknown> {
  const shelf = document.querySelector(SELECTORS.homeShelf);
  if (shelf === null) return { shelf: false };
  const displayed = (): number =>
    [...shelf.querySelectorAll('ytd-rich-item-renderer')].filter(isDisplayed).length;
  const button = [...shelf.querySelectorAll('button')].find((candidate) => {
    if (candidate.closest('ytd-rich-item-renderer') !== null) return false;
    for (
      let current: Element | null = candidate;
      current !== null && current !== shelf;
      current = current.parentElement
    ) {
      if (
        /expand|show-more|more-button/i.test(
          `${current.id} ${typeof current.className === 'string' ? current.className : ''}`,
        )
      )
        return true;
    }
    return false;
  });
  const before = { displayed: displayed(), browseRequests: browseRequests() };
  if (button === undefined) return { shelf: true, button: false, before };
  button.click();
  await sleep(1200);
  const after = { displayed: displayed(), browseRequests: browseRequests() };
  if (after.displayed !== before.displayed) {
    button.click(); // put the shelf back the way it was
    await sleep(400);
  }
  return { shelf: true, button: true, before, after, restoredTo: displayed() };
}

const GUIDE_ENTRY = 'ytd-guide-entry-renderer';
const MINI_ENTRY = 'ytd-mini-guide-entry-renderer';
const onScreenCount = (selector: string): number =>
  [...document.querySelectorAll(selector)].filter(isOnScreen).length;

/** One look at the guide as it is now: counts, selector matches, YouTube's own data for the entries, skeletons. */
async function guideSnapshot(pageStrings: RawStrings): Promise<Info> {
  const data = await rpc<Info>('guide').catch((error: unknown) => ({ error: describeError(error) }) as Info);
  const expanded = [...document.querySelectorAll(GUIDE_ENTRY)];
  const mini = [...document.querySelectorAll(MINI_ENTRY)];
  // The Shorts entries: by link target, and by the position the page world reported for the Shorts icon.
  const shortsAmong = (tag: string, entries: Element[]): Element[] => {
    const found = new Set(entries.filter((entry) => entry.querySelector('a[href^="/shorts"]') !== null));
    for (const described of Array.isArray(data.shorts) ? (data.shorts as Info[]) : []) {
      const entry =
        described.tag === tag && Number.isInteger(described.index) ? entries[described.index] : undefined;
      if (entry !== undefined) found.add(entry);
    }
    return [...found];
  };
  const tree = (rootSelector: string, entries: Element[], shorts: Element[]): DomNode | null => {
    const root = document.querySelector(rootSelector);
    if (root !== null) recordPageStrings(root, pageStrings);
    // Only the first entries and the Shorts entry are kept: the rest of the guide lists an account's subscriptions.
    const kept = [...entries.slice(0, 3), ...shorts].flatMap((entry) => [entry, entry.querySelector('a')]);
    return sanitizeTree(root, kept) ?? null;
  };
  const expandedShorts = shortsAmong(GUIDE_ENTRY, expanded);
  const miniShorts = shortsAmong(MINI_ENTRY, mini);
  return {
    expandedEntries: expanded.length,
    expandedDisplayed: expanded.filter(isOnScreen).length,
    miniEntries: mini.length,
    miniDisplayed: mini.filter(isOnScreen).length,
    selectorMatches: {
      guideShortsEntry: count(SELECTORS.guideShortsEntry),
      miniGuideShortsEntry: count(SELECTORS.miniGuideShortsEntry),
    },
    shortsEntries: {
      expanded: expandedShorts.map((entry) => describeElement(entry, true)),
      mini: miniShorts.map((entry) => describeElement(entry, true)),
    },
    links: anchorChains(
      document,
      'ytd-guide-renderer a[href^="/shorts"], ytd-mini-guide-renderer a[href^="/shorts"]',
      6,
    ),
    data,
    expandedTree: tree('ytd-guide-renderer', expanded, expandedShorts),
    miniTree: tree('ytd-mini-guide-renderer', mini, miniShorts),
  };
}

/**
 * Section 7.2, guide entries. The guide is looked at as it is found, then once more after one press
 * of its button (which swaps the wide guide and the narrow one), and the button is pressed again to
 * leave the guide as it was.
 */
async function guideProbe(step: StepResult): Promise<void> {
  const pageStrings = new RawStrings();
  const toggle = document.querySelector<HTMLElement>(
    'ytd-masthead #guide-button button, ytd-masthead #guide-button',
  );
  const shown = (): string => `${onScreenCount(GUIDE_ENTRY) > 0} ${onScreenCount(MINI_ENTRY) > 0}`;
  const initial = await guideSnapshot(pageStrings);
  let afterToggle: Info | null = null;
  let toggled = false;
  let restored: boolean | null = null;
  if (toggle !== null) {
    const before = shown();
    toggle.click();
    toggled = await until(() => shown() !== before, 4000);
    await sleep(600);
    afterToggle = await guideSnapshot(pageStrings);
    toggle.click(); // leave the guide as it was found
    restored = await until(() => shown() === before, 4000);
    await sleep(300);
  }
  const states = afterToggle === null ? [initial] : [initial, afterToggle];
  // The skeleton of each guide comes from the state that shows it, when one does.
  const pick = (
    tree: 'expandedTree' | 'miniTree',
    displayed: 'expandedDisplayed' | 'miniDisplayed',
  ): unknown =>
    (states.find((state) => state[displayed] > 0 && state[tree] !== null) ??
      states.find((state) => state[tree] !== null))?.[tree] ?? null;
  const withoutTrees = ({ expandedTree: _expanded, miniTree: _mini, ...rest }: Info): Info => rest;
  const { expandedTree, miniTree, ...rest } = guardedParts(
    {
      expandedTree: pick('expandedTree', 'expandedDisplayed'),
      miniTree: pick('miniTree', 'miniDisplayed'),
      toggleFound: toggle !== null,
      toggledByKit: toggled,
      restored,
      initial: withoutTrees(initial),
      afterToggle: afterToggle === null ? null : withoutTrees(afterToggle),
    },
    pageStrings,
  );
  fixture(step, 'dom', 'guide-expanded', expandedTree);
  fixture(step, 'dom', 'guide-mini', miniTree);
  step.spikes.guide = {
    ...rest,
    ...(isRefusal(expandedTree) ? { expandedSample: expandedTree } : {}),
    ...(isRefusal(miniTree) ? { miniSample: miniTree } : {}),
  };
}

/** Decision D5: both duration sources, from this content script, with the page's own client context. */
async function benchmark(run: RunState, shortIds: readonly string[]): Promise<unknown> {
  const answer = await rpc<Info>('client-context');
  const context: unknown = answer.private?.context;
  if (context === null || typeof context !== 'object') return { skipped: 'no-client-context' };
  if (shortIds.length === 0) return { skipped: 'no-shorts-on-the-page' };

  const plan = session === 'logged-out' ? LAB_BENCH : run.bench;
  const forward = [...shortIds];
  const backward = [...shortIds].reverse();
  const endpoint: unknown[] = [];
  // PRIVATE: real lengths by id, compared in the page with the items' own fields and then dropped.
  const lengths: Record<string, number> = {};
  for (const round of plan.endpoint) {
    const ids = forward.splice(0, round.ids);
    if (ids.length === 0) break;
    const { results, wallMs } = await pool(ids, round.concurrency, (id) => playerEndpoint(id, context, 8000));
    results.forEach((sample, index) => {
      const id = ids[index];
      if (id !== undefined && sample.length !== null) lengths[id] = sample.length;
    });
    endpoint.push({
      concurrency: round.concurrency,
      requests: ids.length,
      wallMs,
      ok: results.filter((sample) => sample.ok).length,
      ms: distribution(results.map((sample) => sample.ms)),
      msHeaders: distribution(results.map((sample) => sample.msHeaders)),
      chars: distribution(results.map((sample) => sample.chars)),
      status: tally(results.map((sample) => sample.status)),
      type: tally(results.map((sample) => sample.type)),
      playability: tally(results.map((sample) => sample.playability)),
      shortsFlag: tally(results.map((sample) => sample.shortsFlag)),
      errors: tally(results.map((sample) => sample.error).filter((error) => error !== null)),
    });
    await sleep(400);
  }
  const html: unknown[] = [];
  for (const round of plan.html) {
    const ids = backward.splice(0, round.ids);
    if (ids.length === 0) break;
    const { results, wallMs } = await pool(ids, round.concurrency, (id) => watchHtml(id, true, 12_000));
    html.push({
      concurrency: round.concurrency,
      requests: ids.length,
      wallMs,
      ok: results.filter((sample) => sample.ok).length,
      msMatch: distribution(results.map((sample) => sample.msMatch)),
      msHeaders: distribution(results.map((sample) => sample.msHeaders)),
      charsAtMatch: distribution(results.map((sample) => sample.charsAtMatch)),
      status: tally(results.map((sample) => sample.status)),
      type: tally(results.map((sample) => sample.type)),
      errors: tally(results.map((sample) => sample.error).filter((error) => error !== null)),
    });
    await sleep(400);
  }
  let htmlFull: unknown = null;
  const fullId = backward[0] ?? shortIds[0];
  if (plan.htmlFull && fullId !== undefined) {
    const sample = await watchHtml(fullId, false, 20_000);
    htmlFull = {
      ...sample,
      matchAt:
        sample.charsAtMatch !== null && sample.chars > 0
          ? Math.round((sample.charsAtMatch / sample.chars) * 100) / 100
          : null,
      flagAt:
        sample.charsAtFlag !== null && sample.chars > 0
          ? Math.round((sample.charsAtFlag / sample.chars) * 100) / 100
          : null,
    };
  }
  const fields = await rpc<Info>('length-fields', { lengths }).catch(() => null);
  const lengthFieldsInItems: unknown = fields?.export ?? null;
  return { shortsOnPage: shortIds.length, endpoint, html, htmlFull, lengthFieldsInItems };
}

const AUTOPLAY_SWITCH = '.ytp-autonav-toggle-button';
const autoplayState = (): boolean | null => {
  const checked = document.querySelector(AUTOPLAY_SWITCH)?.getAttribute('aria-checked');
  return checked === 'true' ? true : checked === 'false' ? false : null;
};

/** Presses the player's Autoplay switch once if it does not show `wanted`. Says whether it shows it afterwards. */
async function pressAutoplay(wanted: boolean): Promise<boolean> {
  if (autoplayState() === wanted) return true;
  document.querySelector<HTMLElement>(AUTOPLAY_SWITCH)?.click();
  return until(() => autoplayState() === wanted, 2500, 100);
}

interface AutoplayForTest {
  before: boolean | null;
  switchedOnByKit: boolean;
  during: boolean | null;
}

/**
 * The looping test and its control only mean something with Autoplay on, which is YouTube's default.
 * In a browser that is not signed in the kit switches it on when it finds it off, and back off after
 * the control (`restoreAutoplay`). Signed in it leaves the switch alone: that one is the owner's.
 */
async function autoplayForTest(): Promise<AutoplayForTest> {
  const before = autoplayState();
  const switchedOnByKit = session === 'logged-out' && before === false && (await pressAutoplay(true));
  return { before, switchedOnByKit, during: autoplayState() };
}

async function restoreAutoplay(): Promise<{ restored: boolean; after: boolean | null }> {
  const restored = await pressAutoplay(false);
  return { restored, after: autoplayState() };
}

/** Decision D6 and the open risk in section 15: does `loop` alone keep a Short's page from advancing? */
async function loopTest(holdMs: number, autoplay: AutoplayForTest): Promise<unknown> {
  const video = mainVideo();
  const info = await rpc<Info>('page-info');
  if (video === null) return { skipped: 'no-video', autoplay };
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration < 5)
    return { skipped: 'duration-unknown-or-too-short', autoplayToggle: info.autoplayToggle, autoplay };
  const status = await rpc<Info>('status');
  if (status.adNow) return { skipped: 'ad-showing', autoplayToggle: info.autoplayToggle, autoplay };
  const since = status.now as number;

  const events: Record<string, number> = {};
  const watched = ['ended', 'seeking', 'seeked', 'pause', 'play', 'playing', 'loadstart', 'emptied'];
  const listener = (event: Event): void => {
    events[event.type] = (events[event.type] ?? 0) + 1;
  };
  for (const type of watched) video.addEventListener(type, listener);
  const navStartsBefore = seen.navStarts;
  const urlBefore = location.href;
  const started = performance.now();

  video.loop = true;
  video.currentTime = Math.max(0, duration - 2.5);
  let playCall: string | null = null;
  if (video.paused)
    playCall = await video.play().then(
      () => 'started',
      () => 'refused',
    );
  let reachedEnd = false;
  let wrappedAtMs: number | null = null;
  const wrapped = await until(
    () => {
      if (video.currentTime >= duration - 1.2) reachedEnd = true;
      if (reachedEnd && video.currentTime < 1.5 && wrappedAtMs === null)
        wrappedAtMs = Math.round(performance.now() - started);
      return wrappedAtMs !== null || (events.ended ?? 0) > 0 || seen.navStarts > navStartsBefore;
    },
    9000,
    50,
  );
  // Stay on the page a little longer: an advance would come some seconds after the end.
  await sleep(holdMs);
  for (const type of watched) video.removeEventListener(type, listener);
  const during = await rpc<Info>('status', { since }).catch(() => null);
  return {
    autoplayToggle: info.autoplayToggle,
    autoplay,
    /** The player's own states while the test ran. State 0 is "ended", the state an advance starts from. */
    playerStates: during?.playerStates ?? null,
    adDuringTest: during?.adSeen ?? null,
    playCall,
    reachedEnd,
    wrapped: wrapped && wrappedAtMs !== null,
    wrappedAtMs,
    endedEvents: events.ended ?? 0,
    navigationStarted: seen.navStarts > navStartsBefore,
    urlChanged: location.href !== urlBefore,
    loopStillSet: video.loop,
    pausedAfter: video.paused,
    sameVideoElement: mainVideo() === video,
    heldMs: holdMs,
    events,
  };
}

/**
 * The same ending without `loop`, to show that the loop test would notice an advance. The video that
 * YouTube moves on to is one nobody chose, so this runs only where there is no account to see it:
 * in the lab, and in a browser that is not signed in.
 */
async function advanceControl(autoplay: AutoplayForTest): Promise<unknown> {
  const video = mainVideo();
  if (video === null || !Number.isFinite(video.duration) || video.duration < 5)
    return { skipped: 'no-video', autoplay };
  const info = await rpc<Info>('page-info');
  // Never while an ad is on: moving to the end of the video would skip it.
  if ((await rpc<Info>('status')).adNow)
    return { skipped: 'ad-showing', autoplayToggle: info.autoplayToggle, autoplay };
  const since = (await rpc<Info>('status')).now as number;
  const navStartsBefore = seen.navStarts;
  let ended = 0;
  const listener = (): void => {
    ended += 1;
  };
  video.addEventListener('ended', listener);
  video.loop = false;
  video.currentTime = Math.max(0, video.duration - 2.5);
  if (video.paused) await video.play().catch(() => undefined);
  const started = performance.now();
  const navigated = await until(() => seen.navStarts > navStartsBefore, 30_000, 100);
  video.removeEventListener('ended', listener);
  const during = await rpc<Info>('status', { since }).catch(() => null);
  return {
    autoplayToggle: info.autoplayToggle,
    autoplay,
    endedEvents: ended,
    navigationStarted: navigated,
    afterMs: navigated ? Math.round(performance.now() - started) : null,
    playerStates: during?.playerStates ?? null,
    /** An advertisement after the video would hold the advance back: the control then says nothing. */
    adDuringTest: during?.adSeen ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Phases.
// ---------------------------------------------------------------------------------------------

async function runBenchmark(key: string, run: RunState, shortIds: readonly string[]): Promise<void> {
  const bench: StepResult = { fixtures: [], spikes: {} };
  bench.spikes.benchmark = await benchmark(run, shortIds).catch((error: unknown) => ({
    error: describeError(error),
  }));
  await save(key, bench);
}

async function home(run: RunState): Promise<Outcome> {
  if (location.pathname !== '/') return reload(run, 'home', '/');
  const step: StepResult = { fixtures: [], spikes: {} };
  const info = await detectSession();
  step.spikes.info = info;
  const priv = await capturePageData(step, 'home', 'page', 15_000);
  const hasShorts = priv.shortIds.length > 0;
  // A browser without watch history gets a home page without a feed: no long wait for a shelf then.
  const hasShelf = await until(
    () => document.querySelector(SELECTORS.homeShelf) !== null,
    hasShorts ? 12_000 : 4000,
  );
  step.spikes.shelfAppeared = hasShelf;
  await sleep(1500);
  const realIds = [...priv.shortIds, ...priv.longIds];
  captureGridDom(step, 'home-grid', realIds);
  await save('home', step);

  const more: StepResult = { fixtures: [], spikes: {} };
  more.spikes.showMore = await showMore().catch((error: unknown) => ({ error: describeError(error) }));
  await guideProbe(more).catch((error: unknown) => {
    more.spikes.guide = { error: describeError(error) };
  });
  await save('home', more);

  if (hasShorts) await runBenchmark('home', run, priv.shortIds);
  return {
    next: 'subscriptions',
    load: '/feed/subscriptions',
    priv,
    idsFrom: hasShorts ? 'home' : null,
  };
}

async function subscriptions(run: RunState): Promise<Outcome> {
  if (location.pathname !== '/feed/subscriptions') return reload(run, 'subscriptions', '/feed/subscriptions');
  const step: StepResult = { fixtures: [], spikes: {} };
  step.spikes.info = await detectSession();
  const priv = await capturePageData(step, 'subscriptions', 'page', 12_000);
  await until(
    () => document.querySelector(SELECTORS.homeShelf) !== null,
    session === 'logged-in' ? 8000 : 2500,
  );
  await sleep(1000);
  captureGridDom(step, 'subscriptions-grid', [...priv.shortIds, ...priv.longIds, ...run.priv.shortIds]);
  await save('subscriptions', step);
  const first = run.priv.shortIds[0];
  // The search is made only when the home page showed no Shorts. The lab's throwaway profile always makes it.
  if (first === undefined || run.mode === 'lab') return { next: 'search', load: SEARCH_PATH };
  return { next: 'watch-short', load: watchUrl(first, true) };
}

/** One search, for a page with Shorts on it when the home page has none. */
async function search(run: RunState): Promise<Outcome> {
  if (location.pathname !== '/results') return reload(run, 'search', SEARCH_PATH);
  const step: StepResult = { fixtures: [], spikes: {} };
  step.spikes.info = await detectSession();
  const found = await capturePageData(step, 'search', 'page', 15_000);
  step.spikes.shelfAppeared = await until(
    () => document.querySelector(SELECTORS.searchShelf) !== null,
    found.shortIds.length > 0 ? 12_000 : 4000,
  );
  await sleep(1500);
  captureSearchDom(step, 'search-results', [
    ...found.shortIds,
    ...found.rowShortIds,
    ...found.longIds,
    ...run.priv.shortIds,
    ...run.priv.longIds,
  ]);

  // The home page's videos are used when it had any. Otherwise the run goes on with what the search found:
  // the Shorts of its shelves, or, on a page without a shelf, the Shorts it lists as ordinary rows.
  const fromHome = run.priv.shortIds.length > 0;
  const fromRows = found.shortIds.length === 0 && found.rowShortIds.length > 0;
  const searched = { shortIds: fromRows ? found.rowShortIds : found.shortIds, longIds: found.longIds };
  const priv = fromHome ? run.priv : searched;
  step.spikes.shortsTakenFrom = fromHome
    ? 'home'
    : fromRows
      ? 'rows'
      : searched.shortIds.length > 0
        ? 'shelves'
        : null;
  await save('search', step);

  if (!fromHome && searched.shortIds.length > 0) await runBenchmark('search', run, searched.shortIds);
  const idsFrom = fromHome ? 'home' : searched.shortIds.length > 0 ? 'search' : null;
  const first = priv.shortIds[0];
  if (first === undefined) {
    await note('no Shorts were found on the home page or by the search, so the Shorts steps were left out');
    const long = priv.longIds[1] ?? priv.longIds[0];
    return long === undefined
      ? { next: 'done', priv, idsFrom }
      : { next: 'cold-long', load: watchUrl(long), priv, idsFrom };
  }
  return { next: 'watch-short', load: watchUrl(first, true), priv, idsFrom };
}

/**
 * How long the looping test stays after the video has wrapped. With Autoplay on, an advance comes
 * some seconds after the end (YouTube counts down first), so a signed-out run waits longer.
 */
const loopHoldMs = (run: RunState): number =>
  run.mode === 'lab' ? 9000 : session === 'logged-out' ? 12_000 : 6000;

const NO_SHORT = 'the pages before it named no Short to open';
const NO_ORDINARY_VIDEO = 'the pages before it named no ordinary video to open';

async function watchShort(run: RunState): Promise<Outcome> {
  const id = run.priv.shortIds[0];
  if (id === undefined) return { next: 'cold-long', leftOut: NO_SHORT };
  if (watchId() !== id) return reload(run, 'watch-short', watchUrl(id, true));
  const step: StepResult = { fixtures: [], spikes: {} };
  await detectSession();
  step.spikes.playback = await waitForContent(0, 30_000);
  await settle(0);
  await captureTimeline(step, 'watch-short', 0);
  step.spikes.marker = {
    ...marker,
    searchHasMarkerAfterLoad: location.search.includes('cw_src'),
    navigationsNobodyAskedFor: Math.max(0, seen.navStarts),
    documentWasReloaded: (await rpc<Info>('page-info')).navigationType === 'reload',
  };
  await save('watch-short', step);

  const data: StepResult = { fixtures: [], spikes: {} };
  await capturePlayer(data, 'watch-short', 'page');
  const priv = await capturePageData(data, 'watch-short', 'page', 6000);
  const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '';
  data.spikes.canonical = /\/shorts\/[A-Za-z0-9_-]{11}$/.test(canonical)
    ? '/shorts/{id}'
    : /\/watch\?v=/.test(canonical)
      ? '/watch?v={id}'
      : canonical === ''
        ? 'none'
        : 'other';
  captureWatchDom(data, 'watch-short-page', [
    ...run.priv.shortIds,
    ...run.priv.longIds,
    ...priv.shortIds,
    ...priv.longIds,
  ]);
  await save('watch-short', data);

  const loop: StepResult = { fixtures: [], spikes: {} };
  const autoplay = await autoplayForTest();
  loop.spikes.loop = await loopTest(loopHoldMs(run), autoplay).catch((error: unknown) => ({
    error: describeError(error),
  }));
  await save('watch-short', loop);
  return {
    next: 'inapp-long',
    // The recommendations next to this video are more ordinary videos for the steps that need one.
    priv: withMoreVideos(run.priv, priv.longIds),
    autoplaySwitchedOn: run.autoplaySwitchedOn || autoplay.switchedOnByKit,
  };
}

/** Waits for an in-page navigation to finish, or notices that it never started. */
async function inPageNavigation(
  run: RunState,
  phase: Phase,
  act: () => unknown,
): Promise<{ since: number; finished: boolean; action: unknown }> {
  const since = (await rpc<Info>('status')).now as number;
  await saveRun({ ...run, phase, expectInApp: true });
  const action = await act();
  const finished = await until(
    async () => (await rpc<Info>('status', { since })).navFinishes > 0,
    15_000,
    200,
  );
  await saveRun({ ...run, phase, expectInApp: false });
  return { since, finished, action };
}

/**
 * The in-page steps normally follow one another in one document. After a step that had to be given
 * up they start in a new one, and wait for YouTube's app to announce its first page.
 */
async function appReady(context: PhaseContext): Promise<boolean> {
  if (!context.fresh) return true;
  const ready = await until(() => seen.navFinishes > 0 && document.querySelector('ytd-app') !== null, 12_000);
  await sleep(800);
  return ready;
}

const AD_CONTAINERS =
  'ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-video-renderer, ytd-promoted-sparkles-web-renderer, ytd-search-pyv-renderer, ytd-display-ad-renderer, ytd-companion-slot-renderer, #player-ads';

/** A link to an ordinary video that a person could click here: a recommendation next to the player, else any. */
function ordinaryVideoLink(): { anchor: HTMLAnchorElement; where: string } | undefined {
  // Never a playlist, and never anything inside an advertisement.
  const usable = (candidate: HTMLAnchorElement): boolean =>
    !(candidate.getAttribute('href') ?? '').includes('list=') &&
    candidate.closest(AD_CONTAINERS) === null &&
    isDisplayed(candidate);
  const first = (selector: string): HTMLAnchorElement | undefined =>
    [...document.querySelectorAll<HTMLAnchorElement>(selector)].find(usable);
  const recommended = first(`${SELECTORS.watchSidebar} a[href^="/watch?v="]`);
  if (recommended) return { anchor: recommended, where: 'clicked-a-recommendation' };
  const listed =
    first('ytd-page-manager ytd-video-renderer a#thumbnail[href^="/watch?v="]') ??
    first('ytd-page-manager a[href^="/watch?v="]');
  return listed ? { anchor: listed, where: 'clicked-a-video-link' } : undefined;
}

async function inappLong(run: RunState, context: PhaseContext): Promise<Outcome> {
  const step: StepResult = { fixtures: [], spikes: {} };
  if (context.fellBack) {
    step.spikes.arrivedByFullLoad = true;
    step.spikes.playback = await waitForContent(0, 30_000);
    await settle(0);
    await captureTimeline(step, 'inapp-long', 0);
    await save('inapp-long', step);
    return { next: 'inapp-back' };
  }
  step.spikes.startedOn = pageKind();
  step.spikes.appReady = await appReady(context);
  const before = mainVideo();
  const loopBefore = before?.loop ?? null;
  await until(() => ordinaryVideoLink() !== undefined, 8000);
  const link = ordinaryVideoLink();
  const fallbackId = run.priv.longIds[0];
  const { since, finished, action } = await inPageNavigation(run, 'inapp-long', () => {
    if (link) {
      link.anchor.click();
      return link.where;
    }
    return fallbackId === undefined ? 'nothing-to-click' : rpc<Info>('navigate', { videoId: fallbackId });
  });
  step.spikes.action = action;
  step.spikes.finished = finished;
  step.spikes.onWatchPage = watchId() !== null;
  step.spikes.playback = finished ? await waitForContent(since, 30_000) : null;
  const after = mainVideo();
  step.spikes.videoElement = {
    sameElement: before !== null && after === before,
    loopBeforeNavigation: loopBefore,
    loopAfterNavigation: after?.loop ?? null,
  };
  if (after) after.loop = false; // the product resets it here (section 4.6)
  await sleep(1200);
  await captureTimeline(step, 'inapp-long', since);
  await save('inapp-long', step);

  const data: StepResult = { fixtures: [], spikes: {} };
  await capturePlayer(data, 'watch-long-inapp', 'nav', true, since);
  const priv = await capturePageData(data, 'watch-long-inapp', 'nav', 0, since);
  await sleep(1500);
  captureWatchDom(
    data,
    'watch-long-page',
    [...run.priv.shortIds, ...run.priv.longIds, ...priv.shortIds, ...priv.longIds],
    finished,
  );
  await save('inapp-long', data);
  return { next: 'inapp-back' };
}

async function inappBack(run: RunState, context: PhaseContext): Promise<Outcome> {
  const step: StepResult = { fixtures: [], spikes: {} };
  if (context.fellBack || context.fresh) {
    // Back only makes sense in the document that the step before it navigated in.
    step.spikes.arrivedByFullLoad = true;
    await save('inapp-back', step);
    return { next: 'inapp-short' };
  }
  const { since, finished } = await inPageNavigation(run, 'inapp-back', () => history.back());
  step.spikes.finished = finished;
  step.spikes.returnedTo = pageKind();
  step.spikes.backOnTheShort = watchId() !== null && watchId() === run.priv.shortIds[0];
  step.spikes.searchHasMarker = location.search.includes('cw_src');
  step.spikes.restoredFromCache = seen.restoredFromCache;
  step.spikes.playback = finished && watchId() !== null ? await waitForContent(since, 30_000) : null;
  step.spikes.loopAfterReturn = mainVideo()?.loop ?? null;
  await sleep(1200);
  await captureTimeline(step, 'inapp-back', since);
  await save('inapp-back', step);
  return { next: 'inapp-short' };
}

async function inappShort(run: RunState, context: PhaseContext): Promise<Outcome> {
  const step: StepResult = { fixtures: [], spikes: {} };
  const target = run.priv.shortIds[1];
  if (context.fellBack || target === undefined) {
    step.spikes.skipped = target === undefined ? 'no-second-short' : 'arrived-by-full-load';
    if (context.fellBack) {
      step.spikes.playback = await waitForContent(0, 30_000);
      await settle(0);
      await captureTimeline(step, 'inapp-short', 0);
    }
    await save('inapp-short', step);
    return context.fellBack
      ? { next: 'inapp-home' }
      : { next: 'inapp-home', leftOut: 'the pages before it named no second Short to open' };
  }
  step.spikes.startedOn = pageKind();
  step.spikes.appReady = await appReady(context);
  const { since, finished, action } = await inPageNavigation(run, 'inapp-short', () =>
    rpc<Info>('navigate', { videoId: target }),
  );
  step.spikes.action = action;
  step.spikes.finished = finished;
  step.spikes.onTheShort = watchId() === target;
  step.spikes.playback = finished ? await waitForContent(since, 30_000) : null;
  await sleep(1200);
  await captureTimeline(step, 'inapp-short', since);
  await save('inapp-short', step);

  // The same Short page as a full load gives, reached inside the app: what the navigation carried.
  const data: StepResult = { fixtures: [], spikes: {} };
  await capturePlayer(data, 'watch-short-inapp', 'nav', true, since);
  const priv = await capturePageData(data, 'watch-short-inapp', 'nav', 0, since);
  await sleep(1000);
  captureWatchDom(
    data,
    'watch-short-inapp-page',
    [...run.priv.shortIds, ...run.priv.longIds, ...priv.shortIds, ...priv.longIds],
    finished,
  );
  await save('inapp-short', data);
  return { next: 'inapp-home' };
}

async function inappHome(run: RunState, context: PhaseContext): Promise<Outcome> {
  const step: StepResult = { fixtures: [], spikes: {} };
  const third = run.priv.shortIds[2] ?? run.priv.shortIds[0];
  const onward: Outcome =
    third === undefined ? { next: 'cold-long' } : { next: 'cold-short', load: watchUrl(third) };
  if (context.fellBack) {
    step.spikes.arrivedByFullLoad = true;
    await save('inapp-home', step);
    return onward;
  }
  step.spikes.startedOn = pageKind();
  step.spikes.appReady = await appReady(context);
  const logo = document.querySelector<HTMLElement>('ytd-masthead a#logo, ytd-topbar-logo-renderer a, a#logo');
  const { since, finished, action } = await inPageNavigation(run, 'inapp-home', () => {
    if (logo === null) return 'no-logo-link';
    logo.click();
    return 'clicked-the-logo';
  });
  step.spikes.action = action;
  step.spikes.finished = finished;
  step.spikes.onHome = location.pathname === '/';
  await sleep(1200);
  await captureTimeline(step, 'inapp-home', since);
  const priv = await capturePageData(step, 'home-inapp', 'nav', 0, since);
  step.spikes.shelfAppeared = await until(
    () => document.querySelector(SELECTORS.homeShelf) !== null,
    priv.shortIds.length > 0 ? 8000 : 2000,
  );
  await sleep(1000);
  step.spikes.probe = probe(document);
  step.spikes.shelvesDisplayed = [...document.querySelectorAll(SELECTORS.homeShelf)].filter(
    isDisplayed,
  ).length;
  step.spikes.shortsInPageData = priv.shortIds.length;
  await save('inapp-home', step);
  return onward;
}

async function coldShort(run: RunState): Promise<Outcome> {
  const id = run.priv.shortIds[2] ?? run.priv.shortIds[0];
  const long = run.priv.longIds[1] ?? run.priv.longIds[0];
  const onward: Outcome = long === undefined ? { next: 'done' } : { next: 'cold-long', load: watchUrl(long) };
  if (id === undefined) return { ...onward, leftOut: NO_SHORT };
  if (watchId() !== id) return reload(run, 'cold-short', watchUrl(id));
  const step: StepResult = { fixtures: [], spikes: {} };
  await detectSession();
  step.spikes.playback = await waitForContent(0, 30_000);
  await settle(0);
  await captureTimeline(step, 'cold-short', 0);
  await capturePlayer(step, 'watch-short-unmarked', 'page');
  step.spikes.navigationsNobodyAskedFor = seen.navStarts;
  await save('cold-short', step);
  let switchedOn = run.autoplaySwitchedOn;
  // The loop test belongs to the first Short. If an ad or a slow start kept it from running there, it runs here.
  const first = (await loadReport()).spikes['watch-short'] as { loop?: { wrapped?: unknown } } | undefined;
  if (typeof first?.loop?.wrapped !== 'boolean') {
    const loop: StepResult = { fixtures: [], spikes: {} };
    const autoplay = await autoplayForTest();
    switchedOn ||= autoplay.switchedOnByKit;
    loop.spikes.loop = await loopTest(loopHoldMs(run), autoplay).catch((error: unknown) => ({
      error: describeError(error),
    }));
    await save('cold-short', loop);
  }
  if (run.mode === 'lab' || session === 'logged-out') {
    const control: StepResult = { fixtures: [], spikes: {} };
    const autoplay = await autoplayForTest();
    switchedOn ||= autoplay.switchedOnByKit;
    control.spikes.advanceWithoutLoop = await advanceControl(autoplay).catch((error: unknown) => ({
      error: describeError(error),
    }));
    if (switchedOn) {
      // Both tests are done: the switch goes back to where the kit found it.
      const putBack = await restoreAutoplay();
      control.spikes.autoplayPutBack = putBack;
      switchedOn = !putBack.restored;
    }
    await save('cold-short', control);
  }
  return { ...onward, autoplaySwitchedOn: switchedOn };
}

/**
 * An ordinary video, loaded cold. A signed-out run that has seen no advertisement by then opens up
 * to AD_HUNT_LIMIT more, because the ad signals (section 7.3) can only be read off a real ad.
 */
async function coldLong(run: RunState): Promise<Outcome> {
  // The first ordinary video is left to the in-page step, which may have had to use it.
  const candidatesOf = (priv: RunState['priv']): string[] =>
    [priv.longIds[1] ?? priv.longIds[0], ...priv.longIds.slice(2)].filter(
      (candidate): candidate is string => candidate !== undefined,
    );
  const id = candidatesOf(run.priv)[run.adHunt];
  if (id === undefined)
    return run.adHunt === 0 ? { next: 'done', leftOut: NO_ORDINARY_VIDEO } : { next: 'done' };
  if (watchId() !== id) return reload(run, 'cold-long', watchUrl(id));
  const first = run.adHunt === 0;
  const key = first ? 'cold-long' : `cold-long-${run.adHunt + 1}`;
  const step: StepResult = { fixtures: [], spikes: {} };
  await detectSession();
  const playback = await waitForContent(0, 35_000);
  step.spikes.playback = playback;
  await settle(0);
  await captureTimeline(step, 'cold-long', 0, first);
  await capturePlayer(step, 'watch-long', 'page', first);
  let priv = run.priv;
  if (first) {
    const found = await capturePageData(step, 'watch-long', 'page', 6000);
    await sleep(1000);
    captureWatchDom(step, 'watch-long-cold-page', [
      ...run.priv.shortIds,
      ...run.priv.longIds,
      ...found.shortIds,
      ...found.longIds,
    ]);
    step.spikes.loopOnLongForm = mainVideo()?.loop ?? null;
    // The recommendations next to this video are further videos to look for an advertisement on.
    priv = withMoreVideos(run.priv, found.longIds);
  }
  await save(key, step);

  const ads = adSummary(await loadReport());
  const another = candidatesOf(priv)[run.adHunt + 1];
  // A script that stands where an ad field was is an ad blocker's: no further video would show an ad either.
  const blocked = ads.adFieldsReplaced > 0;
  if (
    session === 'logged-out' &&
    ads.withAd === 0 &&
    !blocked &&
    run.adHunt < AD_HUNT_LIMIT &&
    another !== undefined
  ) {
    return {
      next: 'cold-long',
      load: watchUrl(another),
      adHunt: run.adHunt + 1,
      attempts: { ...run.attempts, 'cold-long': 0 },
      restartClock: true,
      priv,
    };
  }
  return { next: 'done', priv };
}

const PHASE_FUNCTIONS: Record<
  Exclude<Phase, 'done'>,
  (run: RunState, context: PhaseContext) => Promise<Outcome>
> = {
  home,
  subscriptions,
  search,
  'watch-short': watchShort,
  'inapp-long': inappLong,
  'inapp-back': inappBack,
  'inapp-short': inappShort,
  'inapp-home': inappHome,
  'cold-short': coldShort,
  'cold-long': coldLong,
};

async function finish(run: RunState): Promise<void> {
  // A run that was cut short between the looping test and its control still puts the switch back.
  if (run.autoplaySwitchedOn && autoplayState() === true) await restoreAutoplay().catch(() => undefined);
  // The private run state (real video ids) goes first. Only the sanitised report stays.
  await chrome.storage.local.remove(STORAGE.run);
  await updateReport(closeReport);
  // The background worker brings the kit's page to the front and closes this tab.
  await chrome.runtime.sendMessage({ type: 'run-finished' }).catch(() => undefined);
}

/** Runs phases from `initial.phase` until the run ends or a phase asks for a new document. */
export async function drive(initial: RunState): Promise<void> {
  let run = initial;
  let fresh = true;
  const fellBack = run.expectInApp;
  if (fellBack) {
    await note(`${run.phase}: the in-page navigation became a full page load`);
    run = { ...run, expectInApp: false };
    await saveRun(run);
  }
  for (;;) {
    await assertCurrent(run);
    const phase = run.phase;
    if (phase === 'done') {
      await finish(run);
      return;
    }
    let outcome: Outcome;
    try {
      // Every document has to learn the session for itself: without it no sample can be labelled.
      if (session === null && !run.skip.includes(phase)) await detectSession();
      outcome = run.skip.includes(phase)
        ? { next: nextPhase(phase), leftOut: 'the run was started without it' }
        : await PHASE_FUNCTIONS[phase](run, { fresh, fellBack: fresh && fellBack });
    } catch (error) {
      // A document that was overtaken or restored has nothing more to say.
      if (error instanceof RunStopped || error instanceof StaleDocument) throw error;
      await note(`${phase}: ${describeError(error)}`);
      outcome = { next: nextPhase(phase) };
    }
    const repeated = outcome.next === phase;
    run = {
      ...run,
      phase: outcome.next,
      phaseStartedAt: repeated && outcome.restartClock !== true ? run.phaseStartedAt : Date.now(),
      expectInApp: false,
      priv: outcome.priv ?? run.priv,
      attempts: outcome.attempts ?? run.attempts,
      idsFrom: outcome.idsFrom === undefined ? run.idsFrom : outcome.idsFrom,
      adHunt: outcome.adHunt ?? run.adHunt,
      autoplaySwitchedOn: outcome.autoplaySwitchedOn ?? run.autoplaySwitchedOn,
    };
    await saveRun(run);
    if (outcome.leftOut !== undefined) await note(`${phase}: left out, ${outcome.leftOut}`);
    else if (!repeated) await updateReport((report) => void report.run.phases.push(phase));
    if (outcome.load !== undefined) {
      location.assign(outcome.load);
      return; // the next document's content script continues from the saved phase
    }
    fresh = false;
  }
}
