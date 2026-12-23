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
  rawSkeleton,
  recordPageStrings,
} from './domtools.ts';
import {
  describeError,
  loadRun,
  localDate,
  marker,
  note,
  rpc,
  RunStopped,
  saveRun,
  seen,
  sleep,
  until,
  updateReport,
} from './env.ts';
import { guarded, RawStrings } from './guard.ts';
import { PHASES, STORAGE, type Phase, type ReportFixture, type RunState } from './protocol.ts';

interface Outcome {
  next: Phase;
  /** Continue in a new document at this URL. Without it the next phase runs in this document. */
  load?: string;
  priv?: RunState['priv'];
  attempts?: RunState['attempts'];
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

const nextOf = (phase: Phase): Phase =>
  PHASES[Math.min(PHASES.indexOf(phase) + 1, PHASES.length - 1)] ?? 'done';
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

let session: Session | null = null;

async function detectSession(): Promise<Info> {
  const info = await rpc<Info>('page-info');
  if (info.loggedIn === true) session = 'logged-in';
  else if (info.loggedIn === false) session = 'logged-out';
  else if (document.querySelector('ytd-masthead #avatar-btn')) session = 'logged-in';
  else if (document.querySelector('ytd-masthead a[href*="ServiceLogin"]')) session = 'logged-out';
  await updateReport((report) => {
    if (session !== null) report.run.session = session;
  });
  return info;
}

async function save(phase: Phase, step: StepResult): Promise<void> {
  await updateReport((report) => {
    for (const fixture of step.fixtures) {
      report.fixtures = report.fixtures.filter((existing) => existing.name !== fixture.name);
      report.fixtures.push(fixture);
    }
    report.spikes[phase] = { ...(report.spikes[phase] as object | undefined), ...step.spikes };
  });
}

/** Wraps sanitised data as a named fixture. Without a known session a fixture cannot be labelled, so none is made. */
function fixture(
  step: StepResult,
  kind: ReportFixture['header']['kind'],
  pageLabel: string,
  data: unknown,
): void {
  if (session === null || data === null || data === undefined || typeof data !== 'object') return;
  if ('refusedByGuard' in (data as object)) return;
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

/** Page data (`ytInitialData`, or the data of the last in-page navigation): fixture, shape, and the private ids. */
async function capturePageData(
  step: StepResult,
  label: string,
  source: 'page' | 'nav',
  waitMs = 12_000,
): Promise<RunState['priv']> {
  const answer = await rpc<Info>('initial-data', { source, waitMs }, waitMs + 20_000);
  if (!answer.present) {
    step.spikes.pageData = { present: false };
    return { shortIds: [], longIds: [] };
  }
  fixture(step, 'initial-data', label, answer.export?.fixture);
  step.spikes.pageData = answer.export?.refusedByGuard
    ? { refusedByGuard: answer.export.refusedByGuard }
    : { present: true, ...answer.export?.shape };
  return answer.private ?? { shortIds: [], longIds: [] };
}

async function capturePlayer(step: StepResult, label: string, source: 'page' | 'nav'): Promise<void> {
  const answer = await rpc<Info>('player-response', { source, waitMs: source === 'page' ? 4000 : 0 });
  if (!answer.present) {
    step.spikes.player = { present: false };
    return;
  }
  fixture(step, 'player-response', label, answer.export?.fixture);
  step.spikes.player = answer.export?.refusedByGuard
    ? { refusedByGuard: answer.export.refusedByGuard }
    : answer.export?.shape;
}

interface PlaybackWait {
  contentPlaying: boolean;
  playing: boolean;
  adSeen: boolean;
  /** The kit called `play()` because nothing had started by itself: `started`, `refused` or null. */
  playCall: 'started' | 'refused' | null;
  waitedMs: number;
}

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
        limit = Math.max(limit, 60_000); // an ad may run for a while; it is never skipped by the kit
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
async function captureTimeline(step: StepResult, label: string, since: number): Promise<void> {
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
    });
    if (nav.fixture && (nav.type === 'yt-navigate-start' || nav.type === 'yt-navigate-finish')) {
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
): void {
  const pageStrings = new RawStrings();
  recordPageStrings(root ?? document.body, pageStrings);
  const exported = guarded(
    {
      skeleton: sanitizeTree(root, kept) ?? null,
      probe: probe(document),
      shortsLinks: anchorChains(document, SELECTORS.anyShortsLink),
      ...extra,
    },
    pageStrings,
    realIds,
  );
  if ('refusedByGuard' in exported) {
    step.spikes.dom = exported;
    return;
  }
  fixture(step, 'dom', label, exported.skeleton);
  const { skeleton: _skeleton, ...rest } = exported;
  step.spikes.dom = rest;
}

function captureGridDom(step: StepResult, label: string, realIds: readonly string[]): void {
  const grid = document.querySelector(SELECTORS.homeGrid);
  const shelves = [...document.querySelectorAll(SELECTORS.homeShelf)].slice(0, 4);
  const kept: Element[] = [...shelves];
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
      buttons: [...shelf.querySelectorAll('button')]
        .filter((button) => button.closest('ytd-rich-item-renderer') === null)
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
        ),
      customElements: customElementsIn(shelf, 30),
    };
  });
  captureDom(
    step,
    label,
    grid?.closest('ytd-browse') ?? grid,
    kept,
    { shelves: shelfShapes, gridItems: count('ytd-rich-item-renderer', grid ?? document) },
    realIds,
  );
}

function captureWatchDom(step: StepResult, label: string, realIds: readonly string[]): void {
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

/** Section 7.2, guide entries: collapsed and expanded, found by link target and by YouTube's own data. */
async function guideProbe(step: StepResult): Promise<void> {
  const displayedEntries = (): number =>
    [...document.querySelectorAll('ytd-guide-entry-renderer')].filter(isDisplayed).length;
  const before = {
    expandedEntries: count('ytd-guide-entry-renderer'),
    expandedDisplayed: displayedEntries(),
    miniEntries: count('ytd-mini-guide-entry-renderer'),
  };
  let toggled = false;
  const toggle = document.querySelector<HTMLElement>(
    'ytd-masthead #guide-button button, ytd-masthead #guide-button',
  );
  if (before.expandedDisplayed === 0 && toggle !== null) {
    toggle.click();
    toggled = await until(() => displayedEntries() > 0, 4000);
    await sleep(400);
  }
  const data = await rpc<Info>('guide').catch((error: unknown) => ({ error: describeError(error) }));
  const expanded = [...document.querySelectorAll('ytd-guide-entry-renderer')];
  const mini = [...document.querySelectorAll('ytd-mini-guide-entry-renderer')];
  const withShorts = (entries: Element[]): Element[] =>
    entries.filter((entry) => entry.querySelector('a[href^="/shorts"]') !== null);
  const pageStrings = new RawStrings();
  for (const root of [
    document.querySelector('ytd-guide-renderer'),
    document.querySelector('ytd-mini-guide-renderer'),
  ])
    if (root) recordPageStrings(root, pageStrings);
  // Only the first entries and the Shorts entry are kept: the rest of the guide lists an account's subscriptions.
  const expandedTree = sanitizeTree(
    document.querySelector('ytd-guide-renderer'),
    [...expanded.slice(0, 3), ...withShorts(expanded)].flatMap((entry) => [entry, entry.querySelector('a')]),
  );
  const miniTree = sanitizeTree(
    document.querySelector('ytd-mini-guide-renderer'),
    [...mini.slice(0, 3), ...withShorts(mini)].flatMap((entry) => [entry, entry.querySelector('a')]),
  );
  const exported = guarded(
    {
      expandedTree: expandedTree ?? null,
      miniTree: miniTree ?? null,
      before,
      openedByKit: toggled,
      after: { expandedEntries: expanded.length, expandedDisplayed: displayedEntries() },
      selectorMatches: {
        guideShortsEntry: count(SELECTORS.guideShortsEntry),
        miniGuideShortsEntry: count(SELECTORS.miniGuideShortsEntry),
      },
      expandedShortsEntries: withShorts(expanded).map((entry) => describeElement(entry)),
      links: anchorChains(
        document,
        'ytd-guide-renderer a[href^="/shorts"], ytd-mini-guide-renderer a[href^="/shorts"]',
        6,
      ),
      data,
    },
    pageStrings,
  );
  if (toggled && toggle !== null) {
    toggle.click(); // leave the guide as it was found
    await sleep(300);
  }
  if ('refusedByGuard' in exported) {
    step.spikes.guide = exported;
    return;
  }
  fixture(step, 'dom', 'guide-expanded', exported.expandedTree);
  fixture(step, 'dom', 'guide-mini', exported.miniTree);
  const { expandedTree: _expanded, miniTree: _mini, ...rest } = exported;
  step.spikes.guide = rest;
}

/** Decision D5: both duration sources, from this content script, with the page's own client context. */
async function benchmark(run: RunState, shortIds: readonly string[]): Promise<unknown> {
  const answer = await rpc<Info>('client-context');
  const context: unknown = answer.private?.context;
  if (context === null || typeof context !== 'object') return { skipped: 'no-client-context' };
  if (shortIds.length === 0) return { skipped: 'no-shorts-on-the-page' };

  const forward = [...shortIds];
  const backward = [...shortIds].reverse();
  const endpoint: unknown[] = [];
  for (const round of run.bench.endpoint) {
    const ids = forward.splice(0, round.ids);
    if (ids.length === 0) break;
    const { results, wallMs } = await pool(ids, round.concurrency, (id) => playerEndpoint(id, context, 8000));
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
  for (const round of run.bench.html) {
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
  if (run.bench.htmlFull && fullId !== undefined) {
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
  return { shortsOnPage: shortIds.length, endpoint, html, htmlFull };
}

/** Decision D6 and the open risk in section 15: does `loop` alone keep a Short's page from advancing? */
async function loopTest(holdMs: number): Promise<unknown> {
  const video = mainVideo();
  const info = await rpc<Info>('page-info');
  if (video === null) return { skipped: 'no-video' };
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration < 5)
    return { skipped: 'duration-unknown-or-too-short', autoplayToggle: info.autoplayToggle };
  const status = await rpc<Info>('status');
  if (status.adNow) return { skipped: 'ad-showing', autoplayToggle: info.autoplayToggle };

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
  return {
    autoplayToggle: info.autoplayToggle,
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

/** Lab only: the same ending without `loop`, to show that the test would notice an advance. */
async function advanceControl(): Promise<unknown> {
  const video = mainVideo();
  if (video === null || !Number.isFinite(video.duration) || video.duration < 5)
    return { skipped: 'no-video' };
  const info = await rpc<Info>('page-info');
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
  const navigated = await until(() => seen.navStarts > navStartsBefore, 20_000, 100);
  video.removeEventListener('ended', listener);
  return {
    autoplayToggle: info.autoplayToggle,
    endedEvents: ended,
    navigationStarted: navigated,
    afterMs: navigated ? Math.round(performance.now() - started) : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Phases.
// ---------------------------------------------------------------------------------------------

async function home(run: RunState): Promise<Outcome> {
  if (location.pathname !== '/') return reload(run, 'home', '/');
  const step: StepResult = { fixtures: [], spikes: {} };
  const info = await detectSession();
  step.spikes.info = info;
  const priv = await capturePageData(step, 'home', 'page', 15_000);
  const hasShelf = await until(() => document.querySelector(SELECTORS.homeShelf) !== null, 12_000);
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

  const bench: StepResult = { fixtures: [], spikes: {} };
  bench.spikes.benchmark = await benchmark(run, priv.shortIds).catch((error: unknown) => ({
    error: describeError(error),
  }));
  await save('home', bench);
  return { next: 'subscriptions', load: '/feed/subscriptions', priv };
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
  if (first === undefined) {
    await note('no Shorts were found on the home page, so the Shorts phases were skipped');
    const long = run.priv.longIds[0];
    return long === undefined ? { next: 'done' } : { next: 'cold-long', load: `/watch?v=${long}` };
  }
  return { next: 'watch-short', load: `/watch?v=${first}&cw_src=shorts` };
}

async function watchShort(run: RunState): Promise<Outcome> {
  const id = run.priv.shortIds[0];
  if (id === undefined) return { next: 'cold-long' };
  if (watchId() !== id) return reload(run, 'watch-short', `/watch?v=${id}&cw_src=shorts`);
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
  loop.spikes.loop = await loopTest(run.mode === 'lab' ? 9000 : 6000).catch((error: unknown) => ({
    error: describeError(error),
  }));
  await save('watch-short', loop);
  return { next: 'inapp-long' };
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

async function inappLong(run: RunState, context: PhaseContext): Promise<Outcome> {
  const step: StepResult = { fixtures: [], spikes: {} };
  if (context.fellBack || context.fresh) {
    step.spikes.arrivedByFullLoad = true;
    step.spikes.playback = await waitForContent(0, 30_000);
    await settle(0);
    await captureTimeline(step, 'inapp-long', 0);
    await save('inapp-long', step);
    return { next: 'inapp-back' };
  }
  const before = mainVideo();
  const loopBefore = before?.loop ?? null;
  await until(() => document.querySelector(`${SELECTORS.watchSidebar} a[href^="/watch?v="]`) !== null, 8000);
  const anchor = [
    ...document.querySelectorAll<HTMLAnchorElement>(`${SELECTORS.watchSidebar} a[href^="/watch?v="]`),
  ].find((candidate) => !(candidate.getAttribute('href') ?? '').includes('list=') && isDisplayed(candidate));
  const fallbackId = run.priv.longIds[0];
  const { since, finished, action } = await inPageNavigation(run, 'inapp-long', () => {
    if (anchor) {
      anchor.click();
      return 'clicked-a-recommendation';
    }
    return fallbackId === undefined ? 'nothing-to-click' : rpc<Info>('navigate', { videoId: fallbackId });
  });
  step.spikes.action = action;
  step.spikes.finished = finished;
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
  const priv = await capturePageData(data, 'watch-long-inapp', 'nav', 0);
  await sleep(1500);
  captureWatchDom(data, 'watch-long-page', [
    ...run.priv.shortIds,
    ...run.priv.longIds,
    ...priv.shortIds,
    ...priv.longIds,
  ]);
  await save('inapp-long', data);
  return { next: 'inapp-back' };
}

async function inappBack(run: RunState, context: PhaseContext): Promise<Outcome> {
  const step: StepResult = { fixtures: [], spikes: {} };
  if (context.fellBack || context.fresh) {
    step.spikes.arrivedByFullLoad = true;
    await save('inapp-back', step);
    return { next: 'inapp-short' };
  }
  const { since, finished } = await inPageNavigation(run, 'inapp-back', () => history.back());
  step.spikes.finished = finished;
  step.spikes.backOnTheShort = watchId() === run.priv.shortIds[0];
  step.spikes.searchHasMarker = location.search.includes('cw_src');
  step.spikes.restoredFromCache = seen.restoredFromCache;
  step.spikes.playback = finished ? await waitForContent(since, 30_000) : null;
  step.spikes.loopAfterReturn = mainVideo()?.loop ?? null;
  await sleep(1200);
  await captureTimeline(step, 'inapp-back', since);
  await save('inapp-back', step);
  return { next: 'inapp-short' };
}

async function inappShort(run: RunState, context: PhaseContext): Promise<Outcome> {
  const step: StepResult = { fixtures: [], spikes: {} };
  const target = run.priv.shortIds[1];
  if (context.fellBack || context.fresh || target === undefined) {
    step.spikes.skipped = target === undefined ? 'no-second-short' : 'arrived-by-full-load';
    if (context.fellBack) {
      step.spikes.playback = await waitForContent(0, 30_000);
      await settle(0);
      await captureTimeline(step, 'inapp-short', 0);
    }
    await save('inapp-short', step);
    return { next: 'inapp-home' };
  }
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
  return { next: 'inapp-home' };
}

async function inappHome(run: RunState, context: PhaseContext): Promise<Outcome> {
  const step: StepResult = { fixtures: [], spikes: {} };
  const third = run.priv.shortIds[2] ?? run.priv.shortIds[0];
  const onward: Outcome =
    third === undefined ? { next: 'cold-long' } : { next: 'cold-short', load: `/watch?v=${third}` };
  if (context.fellBack || context.fresh) {
    step.spikes.arrivedByFullLoad = true;
    await save('inapp-home', step);
    return onward;
  }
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
  const priv = await capturePageData(step, 'home-inapp', 'nav', 0);
  step.spikes.shelfAppeared = await until(() => document.querySelector(SELECTORS.homeShelf) !== null, 8000);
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
  const onward: Outcome =
    long === undefined ? { next: 'done' } : { next: 'cold-long', load: `/watch?v=${long}` };
  if (id === undefined) return onward;
  if (watchId() !== id) return reload(run, 'cold-short', `/watch?v=${id}`);
  const step: StepResult = { fixtures: [], spikes: {} };
  await detectSession();
  step.spikes.playback = await waitForContent(0, 30_000);
  await settle(0);
  await captureTimeline(step, 'cold-short', 0);
  await capturePlayer(step, 'watch-short-unmarked', 'page');
  step.spikes.navigationsNobodyAskedFor = seen.navStarts;
  await save('cold-short', step);
  if (run.mode === 'lab') {
    const control: StepResult = { fixtures: [], spikes: {} };
    control.spikes.advanceWithoutLoop = await advanceControl().catch((error: unknown) => ({
      error: describeError(error),
    }));
    await save('cold-short', control);
  }
  return onward;
}

async function coldLong(run: RunState): Promise<Outcome> {
  const id = run.priv.longIds[1] ?? run.priv.longIds[0];
  if (id === undefined) return { next: 'done' };
  if (watchId() !== id) return reload(run, 'cold-long', `/watch?v=${id}`);
  const step: StepResult = { fixtures: [], spikes: {} };
  await detectSession();
  step.spikes.playback = await waitForContent(0, 35_000);
  await settle(0);
  await captureTimeline(step, 'cold-long', 0);
  await capturePlayer(step, 'watch-long', 'page');
  const priv = await capturePageData(step, 'watch-long', 'page', 6000);
  await sleep(1000);
  captureWatchDom(step, 'watch-long-cold-page', [
    ...run.priv.shortIds,
    ...run.priv.longIds,
    ...priv.shortIds,
    ...priv.longIds,
  ]);
  step.spikes.loopOnLongForm = mainVideo()?.loop ?? null;
  await save('cold-long', step);
  return { next: 'done' };
}

const PHASE_FUNCTIONS: Record<
  Exclude<Phase, 'done'>,
  (run: RunState, context: PhaseContext) => Promise<Outcome>
> = {
  home,
  subscriptions,
  'watch-short': watchShort,
  'inapp-long': inappLong,
  'inapp-back': inappBack,
  'inapp-short': inappShort,
  'inapp-home': inappHome,
  'cold-short': coldShort,
  'cold-long': coldLong,
};

async function finish(): Promise<void> {
  // The private run state (real video ids) goes first. Only the sanitised report stays.
  await chrome.storage.local.remove(STORAGE.run);
  await updateReport((report) => {
    report.run.completed = true;
  });
  await chrome.runtime.sendMessage({ type: 'open-panel' }).catch(() => undefined);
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
    if ((await loadRun())?.id !== run.id) throw new RunStopped();
    const phase = run.phase;
    if (phase === 'done') {
      await finish();
      return;
    }
    let outcome: Outcome;
    try {
      outcome = run.skip.includes(phase)
        ? { next: nextOf(phase) }
        : await PHASE_FUNCTIONS[phase](run, { fresh, fellBack: fresh && fellBack });
    } catch (error) {
      await note(`${phase}: ${describeError(error)}`);
      outcome = { next: nextOf(phase) };
    }
    const repeated = outcome.next === phase;
    run = {
      ...run,
      phase: outcome.next,
      expectInApp: false,
      priv: outcome.priv ?? run.priv,
      attempts: outcome.attempts ?? run.attempts,
    };
    await saveRun(run);
    if (!repeated) await updateReport((report) => void report.run.phases.push(phase));
    if (outcome.load !== undefined) {
      location.assign(outcome.load);
      return; // the next document's content script continues from the saved phase
    }
    fresh = false;
  }
}
