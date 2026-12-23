/**
 * A local stand-in for www.youtube.com, for rehearsing the capture kit without reaching YouTube.
 *
 * Nothing here was copied from YouTube. The pages follow the structure recorded in ARCHITECTURE.md
 * section 7, and every value in them comes from test/helpers/raw-samples.ts: planted "private"
 * values that the self-test then looks for in the kit's report. If one turns up, the kit leaks.
 *
 * The browser is pointed here with a host-resolver rule, so the kit sees `https://www.youtube.com`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CANARY,
  PLANTED,
  rawEmptyHomeData,
  rawHomeInitialData,
  rawId,
  rawPlayerResponse,
  rawSearchData,
  rawShortsShelf,
  rawWatchNextData,
} from '../../../test/helpers/raw-samples.ts';

const here = dirname(fileURLToPath(import.meta.url));

export const SHORT_SECONDS = 8;
export const LONG_SECONDS = 14;
export const AD_SECONDS = 4;

/** Videos below 60 are Shorts. Ordinary videos with an odd number start with an ad on a full page load. */
const numberOf = (id: string): number => Number(/^RAW-vid_([0-9]{2})Z$/.exec(id)?.[1] ?? Number.NaN);
const isShort = (n: number): boolean => n < 60;
const hasAd = (n: number): boolean => !isShort(n) && n % 2 === 1;

export interface MockOptions {
  session: 'logged-out' | 'logged-in';
  /**
   * `feed`: a home page with videos and Shorts shelves. `empty`: the home page of a browser without
   * watch history, which shows no feed (seen on live YouTube on 2026-12-23).
   */
  home?: 'feed' | 'empty';
  /**
   * `classic`: the narrow guide is shown and the wide one opens over it; both link to `/shorts/`.
   * `wide`: the wide guide is shown, its Shorts entry has no link target, and the narrow guide only
   * exists once the guide button has been pressed (the layout seen on live YouTube at 1600 px).
   */
  guide?: 'classic' | 'wide';
  /**
   * Full loads of a watch page are answered with a redirect to another site, the way YouTube answers
   * a network it takes for a robot. Navigation inside the app keeps working.
   */
  watchRedirect?: boolean;
  /**
   * `shelves`: the results hold three Shorts shelves. `rows`: no shelf at all; eighteen Shorts are
   * listed as ordinary rows, with two ordinary videos (seen on live YouTube on 2026-12-23, signed out).
   */
  search?: 'shelves' | 'rows';
  /** Where the player's Autoplay switch stands when the browser first opens a video. */
  autoplay?: 'on' | 'off';
  /**
   * The browser blocks ads the way the common blockers do: no ad plays, and a script has put itself
   * in the place of the three ad fields of every page's player data.
   */
  adBlock?: boolean;
}

/** The "other site" of `watchRedirect`. It resolves to this server too, so nothing leaves the machine. */
export const OFFSITE_HOST = 'offsite.test';

export interface Mock {
  port: number;
  /** Chromium arguments that point the YouTube hosts at this server. */
  browserArgs: string[];
  /** `METHOD host path` of every request served, in order. */
  requests: string[];
  close: () => Promise<void>;
}

type Obj = Record<string, unknown>;

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
/** JSON for an inline script: `<` is escaped so that no value can close the script element. */
const inlineJson = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

function playerResponse(n: number): Obj {
  return rawPlayerResponse({
    id: n,
    lengthSeconds: isShort(n) ? SHORT_SECONDS : LONG_SECONDS,
    shortsEligible: isShort(n),
    vertical: isShort(n),
    ads: hasAd(n),
  });
}

function withoutAdFields(player: Obj): Obj {
  const { adPlacements: _placements, playerAds: _ads, adSlots: _slots, ...rest } = player;
  return rest;
}

function ytcfg(options: MockOptions): Obj {
  return {
    INNERTUBE_API_KEY: PLANTED.apiKey,
    INNERTUBE_CONTEXT: {
      client: {
        hl: 'en',
        gl: 'CA',
        remoteHost: PLANTED.remoteHost,
        visitorData: PLANTED.visitorData,
        userAgent: `${CANARY} user agent`,
        clientName: 'WEB',
        clientVersion: '2.20261222.00.00',
        deviceExperimentId: `${CANARY}deviceExperiment`,
        rolloutToken: `${CANARY}rollout`,
      },
      user: { lockedSafetyMode: false },
      request: { useSsl: true },
      clickTracking: { clickTrackingParams: PLANTED.trackingParams },
    },
    LOGGED_IN: options.session === 'logged-in',
    HL: 'en',
    DELEGATED_SESSION_ID: `${CANARY}delegated`,
  };
}

// --- Page fragments --------------------------------------------------------------------------

function shortsTile(n: number, hidden: boolean): string {
  const id = rawId(n);
  const title = `${CANARY} title ${n}`;
  return `<ytd-rich-item-renderer is-slim-media${hidden ? ' hidden' : ''} items-per-row="5"><div id="content">
    <ytm-shorts-lockup-view-model-v2 class="shortsLockupViewModelHost"><ytm-shorts-lockup-view-model class="shortsLockupViewModelHost">
      <a class="shortsLockupViewModelHostEndpoint reel-item-endpoint" href="/shorts/${id}" title="${title}" aria-label="${title}, 2.6 million views - play Short">
        <img alt="${title}" src="/mock/thumb/${id}.jpg?sqp=${CANARY}sqp">
      </a>
      <div class="shortsLockupViewModelHostMetadata"><h3 title="${title}"><a class="shortsLockupViewModelHostEndpoint" href="/shorts/${id}"><span>${title}</span></a></h3>
        <div>2.6M ${CANARY} views</div></div>
    </ytm-shorts-lockup-view-model></ytm-shorts-lockup-view-model-v2></div></ytd-rich-item-renderer>`;
}

function videoTile(n: number): string {
  const id = rawId(n);
  const title = `${CANARY} long video ${n}`;
  return `<ytd-rich-item-renderer items-per-row="3"><div id="content"><ytd-rich-grid-media><div id="dismissible">
    <a id="thumbnail" class="yt-simple-endpoint" href="/watch?v=${id}"><img alt="" src="/mock/thumb/${id}.jpg?sqp=${CANARY}sqp"></a>
    <div id="details"><a id="avatar-link" href="/${PLANTED.handle}" title="${CANARY} Channel"><img alt="" src="${escapeHtml(PLANTED.avatarUrl)}"></a>
      <h3><a id="video-title-link" class="yt-simple-endpoint" href="/watch?v=${id}" title="${title}" aria-label="${title} by ${CANARY} Channel 1,234,567 views">${title}</a></h3>
      <a class="yt-simple-endpoint" href="/${PLANTED.handle}">${CANARY} Channel</a><span>1.2M ${CANARY} views</span></div>
  </div></ytd-rich-grid-media></div></ytd-rich-item-renderer>`;
}

function shortsShelf(first: number, count: number): string {
  const tiles = Array.from({ length: count }, (_, i) => shortsTile(first + i, i >= 5)).join('\n');
  return `<ytd-rich-section-renderer><div id="content"><ytd-rich-shelf-renderer is-shorts elements-per-row="5"><div id="dismissible">
    <div id="rich-shelf-header"><h2><span id="title">${CANARY} Shorts shelf title</span></h2></div>
    <div id="contents">${tiles}</div>
    <div class="expand-collapse-button"><div id="show-more-button"><button class="yt-spec-button-shape-next" aria-label="${CANARY} Show more"></button></div></div>
  </div></ytd-rich-shelf-renderer></div></ytd-rich-section-renderer>`;
}

/** The grid of the home page, in the same order as `rawHomeInitialData`. */
function homeGrid(shelves: number[]): string {
  const parts: string[] = [];
  let video = 60;
  let short = 1;
  for (const count of shelves) {
    parts.push(videoTile(video++), videoTile(video++), videoTile(video++));
    parts.push(shortsShelf(short, count));
    short += count;
  }
  parts.push(`<ytd-rich-section-renderer><div id="content"><ytd-rich-shelf-renderer><div id="dismissible">
    <h2><span id="title">${CANARY} breaking news</span></h2><div id="contents">${videoTile(video)}${videoTile(video + 1)}</div></div></ytd-rich-shelf-renderer></div></ytd-rich-section-renderer>`);
  return `<ytd-browse page-subtype="home" role="main"><ytd-two-column-browse-results-renderer><div id="primary">
    <ytd-rich-grid-renderer><div id="contents">${parts.join('\n')}</div></ytd-rich-grid-renderer></div></ytd-two-column-browse-results-renderer></ytd-browse>`;
}

/** What the home page shows a browser without watch history: a prompt, and no item. */
function emptyHome(): string {
  return `<ytd-browse page-subtype="home" role="main"><ytd-two-column-browse-results-renderer><div id="primary">
    <ytd-rich-grid-renderer><div id="contents"><ytd-rich-section-renderer><div id="content">
      <ytd-feed-nudge-renderer><div id="title">${CANARY} try searching to get started</div></ytd-feed-nudge-renderer>
    </div></ytd-rich-section-renderer></div></ytd-rich-grid-renderer></div></ytd-two-column-browse-results-renderer></ytd-browse>`;
}

const SEARCH_WITH_SHELVES = { shelves: [5, 5, 5], videos: [60, 62, 63, 64, 65, 66], shortRows: [55, 56, 57] };
const SEARCH_ROWS_ONLY = {
  shelves: [] as number[],
  videos: [60, 62],
  shortRows: Array.from({ length: 18 }, (_, i) => i + 1),
};
const searchOf = (options: MockOptions): typeof SEARCH_WITH_SHELVES =>
  options.search === 'rows' ? SEARCH_ROWS_ONLY : SEARCH_WITH_SHELVES;

function searchRow(n: number, short: boolean): string {
  const id = rawId(n);
  const href = short ? `/shorts/${id}` : `/watch?v=${id}&pp=${CANARY}pp`;
  const title = `${CANARY} search result ${n}`;
  return `<ytd-video-renderer><div id="dismissible">
    <a id="thumbnail" class="yt-simple-endpoint" href="${href}"><img alt="" src="/mock/thumb/${id}.jpg?sqp=${CANARY}sqp"></a>
    <div class="text-wrapper"><h3><a id="video-title" class="yt-simple-endpoint" href="${href}" title="${title}" aria-label="${title} by ${CANARY} Channel">${title}</a></h3>
      <a class="yt-simple-endpoint" href="/${PLANTED.handle}">${CANARY} Channel</a><span>1.2M ${CANARY} views</span></div>
  </div></ytd-video-renderer>`;
}

function searchShelf(first: number, count: number): string {
  const tiles = Array.from({ length: count }, (_, i) => {
    const id = rawId(first + i);
    const title = `${CANARY} title ${first + i}`;
    return `<div class="ytGridShelfViewModelGridShelfItem"><ytm-shorts-lockup-view-model-v2 class="shortsLockupViewModelHost"><ytm-shorts-lockup-view-model class="shortsLockupViewModelHost">
      <a class="shortsLockupViewModelHostEndpoint reel-item-endpoint" href="/shorts/${id}" title="${title}"><img alt="${title}" src="/mock/thumb/${id}.jpg"></a>
      <h3 title="${title}"><a class="shortsLockupViewModelHostEndpoint" href="/shorts/${id}"><span>${title}</span></a></h3>
    </ytm-shorts-lockup-view-model></ytm-shorts-lockup-view-model-v2></div>`;
  }).join('\n');
  return `<grid-shelf-view-model class="ytGridShelfViewModelHost"><div class="ytGridShelfViewModelHeader"><h2><span>${CANARY} Shorts</span></h2></div>
    <div class="ytGridShelfViewModelGridShelfRow">${tiles}</div>
    <div class="ytGridShelfViewModelGridShelfBottomButton"><button class="yt-spec-button-shape-next" aria-label="${CANARY} Show more"></button></div>
  </grid-shelf-view-model>`;
}

/** The results list, in the same order as `rawSearchData`. */
function searchPage(options: MockOptions): string {
  const search = searchOf(options);
  const videos = [...search.videos];
  const shortRows = [...search.shortRows];
  const parts: string[] = [];
  let short = 1;
  for (const count of search.shelves) {
    for (const n of videos.splice(0, 2)) parts.push(searchRow(n, false));
    parts.push(searchShelf(short, count));
    short += count;
    const row = shortRows.shift();
    if (row !== undefined) parts.push(searchRow(row, true));
  }
  for (const n of shortRows) parts.push(searchRow(n, true));
  for (const n of videos) parts.push(searchRow(n, false));
  return `<ytd-search role="main"><ytd-two-column-search-results-renderer><div id="primary">
    <ytd-section-list-renderer><div id="contents"><ytd-item-section-renderer><div id="contents">${parts.join('\n')}</div></ytd-item-section-renderer></div></ytd-section-list-renderer>
  </div></ytd-two-column-search-results-renderer></ytd-search>`;
}

const HOME_SHELVES = [9, 9];
const SUBSCRIPTION_SHORTS = { first: 40, count: 6 };

function subscriptionsData(options: MockOptions): Obj {
  if (options.session === 'logged-out') {
    return {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  sectionListRenderer: {
                    contents: [
                      {
                        itemSectionRenderer: {
                          contents: [
                            {
                              backgroundPromoRenderer: {
                                title: { runs: [{ text: `${CANARY} sign in prompt` }] },
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
      trackingParams: PLANTED.trackingParams,
    };
  }
  const home = rawHomeInitialData({ shelves: [] }) as {
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: { tabRenderer: { content: { richGridRenderer: { contents: unknown[] } } } }[];
      };
    };
  };
  const grid = home.contents.twoColumnBrowseResultsRenderer.tabs[0]?.tabRenderer.content.richGridRenderer;
  grid?.contents.unshift(rawShortsShelf(SUBSCRIPTION_SHORTS.first, SUBSCRIPTION_SHORTS.count));
  return home;
}

function subscriptionsPage(options: MockOptions): string {
  if (options.session === 'logged-out') {
    return `<ytd-browse page-subtype="subscriptions" role="main"><ytd-background-promo-renderer><div class="promo-title">${CANARY} sign in prompt</div>
      <a href="https://accounts.google.com/ServiceLogin?continue=${CANARY}">Sign in</a></ytd-background-promo-renderer></ytd-browse>`;
  }
  return `<ytd-browse page-subtype="subscriptions" role="main"><ytd-two-column-browse-results-renderer><div id="primary">
    <ytd-rich-grid-renderer><div id="contents">${shortsShelf(SUBSCRIPTION_SHORTS.first, SUBSCRIPTION_SHORTS.count)}${videoTile(68)}${videoTile(69)}</div></ytd-rich-grid-renderer></div></ytd-two-column-browse-results-renderer></ytd-browse>`;
}

function recommendation(n: number): string {
  const id = rawId(n);
  const title = `${CANARY} recommendation ${n}`;
  return `<yt-lockup-view-model class="ytd-item-section-renderer lockup"><div class="yt-lockup-view-model">
    <a class="yt-lockup-view-model__content-image" href="/watch?v=${id}"><img alt="" src="/mock/thumb/${id}.jpg"></a>
    <div class="yt-lockup-view-model__metadata"><h3 title="${title}"><a class="yt-lockup-metadata-view-model__title" href="/watch?v=${id}" aria-label="${title} 12 minutes"><span>${title}</span></a></h3>
      <a href="/${PLANTED.handle}">${CANARY} Channel</a></div></div></yt-lockup-view-model>`;
}

function sidebar(): string {
  const shorts = Array.from({ length: 4 }, (_, i) => {
    const id = rawId(30 + i);
    const title = `${CANARY} title ${30 + i}`;
    return `<ytm-shorts-lockup-view-model-v2><ytm-shorts-lockup-view-model class="shortsLockupViewModelHost">
      <a class="shortsLockupViewModelHostEndpoint reel-item-endpoint" href="/shorts/${id}" title="${title}"><img alt="${title}" src="/mock/thumb/${id}.jpg"></a>
      <h3 title="${title}"><a href="/shorts/${id}"><span>${title}</span></a></h3></ytm-shorts-lockup-view-model></ytm-shorts-lockup-view-model-v2>`;
  }).join('\n');
  return `<ytd-watch-next-secondary-results-renderer><div id="items">
    ${recommendation(80)}${recommendation(81)}
    <ytd-reel-shelf-renderer><div id="title-container"><h2><span id="title">${CANARY} sidebar Shorts</span></h2></div><div id="items">${shorts}</div></ytd-reel-shelf-renderer>
    ${recommendation(82)}
  </div></ytd-watch-next-secondary-results-renderer>`;
}

function watchPage(n: number, withAd: boolean, options: MockOptions): string {
  const id = rawId(n);
  const clip = withAd ? 'ad' : isShort(n) ? 'short' : 'long';
  return `<ytd-watch-flexy role="main" video-id="${id}" flexy><div id="columns">
    <div id="primary"><div id="primary-inner"><div id="player"><div id="player-container">
      <div id="movie_player" class="html5-video-player ytp-large-width-mode${withAd ? ' ad-showing ad-interrupting' : ''}" aria-label="${CANARY} video player">
        <div class="html5-video-container"><video class="video-stream html5-main-video" src="/media/${clip}.webm" muted playsinline data-title="${CANARY} video title"></video></div>
        <div class="ytp-ad-module">${withAd ? `<div class="ytp-ad-player-overlay-layout"><span>${CANARY} advertiser</span></div>` : ''}</div>
        <div class="ytp-chrome-bottom"><div class="ytp-right-controls"><button class="ytp-button" aria-label="${CANARY} Autoplay"><div class="ytp-autonav-toggle-button-container"><div class="ytp-autonav-toggle-button" aria-checked="${options.autoplay === 'off' ? 'false' : 'true'}"></div></div></button></div></div>
      </div></div></div>
      <div id="below"><h1><yt-formatted-string title="${CANARY} video title">${CANARY} video title</yt-formatted-string></h1>
        <a href="/${PLANTED.handle}">${CANARY} Channel</a><div id="description">${CANARY} description with ${PLANTED.email}</div></div>
    </div></div>
    <div id="secondary"><div id="secondary-inner"><div id="related">${sidebar()}</div></div></div>
  </div></ytd-watch-flexy>`;
}

function guideEntries(tag: string, options: MockOptions): string {
  const entry = (href: string | null, label: string, extra = ''): string =>
    `<${tag}${extra}><a id="endpoint" class="yt-simple-endpoint"${href === null ? ' role="link" tabindex="0"' : ` href="${href}"`} title="${label}"><yt-icon class="guide-icon"></yt-icon><span class="title">${label}</span></a></${tag}>`;
  const subscriptions =
    tag === 'ytd-guide-entry-renderer' && options.session === 'logged-in'
      ? `<ytd-guide-section-renderer><h3>${CANARY} Subscriptions</h3>${entry(`/${PLANTED.handle}`, `${CANARY} subscribed channel one`)}${entry(`/channel/${PLANTED.channelId}`, `${CANARY} subscribed channel two`)}</ytd-guide-section-renderer>`
      : '';
  // In the wide layout the Shorts entry of the wide guide is not a link: it has no target to match.
  const shortsTarget = options.guide === 'wide' && tag === 'ytd-guide-entry-renderer' ? null : '/shorts/';
  return `${entry('/', 'Home', ' active')}${entry(shortsTarget, 'Shorts', ' data-mock-shorts')}${entry('/feed/subscriptions', 'Subscriptions')}${subscriptions}`;
}

function guides(options: MockOptions): string {
  const wideGuide = (hidden: boolean): string =>
    `<tp-yt-app-drawer id="guide"${hidden ? ' hidden' : ' opened'}><div id="guide-content"><ytd-guide-renderer><div id="sections"><ytd-guide-section-renderer><div id="items">${guideEntries('ytd-guide-entry-renderer', options)}</div></ytd-guide-section-renderer></div></ytd-guide-renderer></div></tp-yt-app-drawer>`;
  const narrowEntries = guideEntries('ytd-mini-guide-entry-renderer', options);
  if (options.guide === 'wide') {
    return `<ytd-mini-guide-renderer hidden><div id="items"></div></ytd-mini-guide-renderer>
  <template id="mock-mini-guide">${narrowEntries}</template>
  ${wideGuide(false)}`;
  }
  return `<ytd-mini-guide-renderer><div id="items">${narrowEntries}</div></ytd-mini-guide-renderer>
  ${wideGuide(true)}`;
}

function shell(options: MockOptions, head: string, page: string): string {
  const account =
    options.session === 'logged-in'
      ? `<button id="avatar-btn" aria-label="${CANARY} Person account menu"><img alt="${CANARY} avatar" src="${escapeHtml(PLANTED.avatarUrl)}"></button><span id="account-name">${CANARY} Person ${PLANTED.email}</span>`
      : `<a href="https://accounts.google.com/ServiceLogin?continue=${CANARY}">Sign in</a>`;
  return `<!doctype html>
<html lang="en" data-mock-guide="${options.guide ?? 'classic'}"><head><meta charset="utf-8"><title>${CANARY} mock YouTube</title>
<style>
  ytd-app *:not(script):not(style):not(span):not(a):not(img) { display: block; }
  ytd-app [hidden] { display: none !important; }
  ytd-app a { display: inline-block; min-width: 4px; min-height: 4px; }
  #movie_player { width: 320px; height: 240px; }
  video { width: 100%; height: 100%; }
</style>
<script>window.ytcfg = { data_: ${inlineJson(ytcfg(options))}, get(key) { return this.data_[key]; }, set() {} };</script>
${head}
</head><body>
<ytd-app>
  <div id="masthead-container"><ytd-masthead id="masthead"><div id="container">
    <div id="start"><yt-icon-button id="guide-button"><button aria-label="${CANARY} Guide"></button></yt-icon-button>
      <ytd-topbar-logo-renderer><a id="logo" class="yt-simple-endpoint" href="/" title="${CANARY} YouTube Home"><span>mock</span></a></ytd-topbar-logo-renderer></div>
    <div id="end">${account}</div>
  </div></ytd-masthead></div>
  ${guides(options)}
  <ytd-page-manager id="page-manager">${page}</ytd-page-manager>
</ytd-app>
<script src="/mock/app.js"></script>
</body></html>`;
}

// --- Page data, for full loads and for the mock's own in-page navigation -----------------------

interface PageData {
  kind: 'home' | 'subscriptions' | 'search' | 'watch';
  url: string;
  html: string;
  data: Obj;
  player?: Obj;
  videoId?: string;
  seconds?: number;
  clip?: string;
  ad?: boolean;
}

function pageFor(pathAndQuery: string, options: MockOptions, fullLoad: boolean): PageData | undefined {
  const url = new URL(pathAndQuery, 'https://www.youtube.com');
  if (url.pathname === '/')
    return options.home === 'empty'
      ? { kind: 'home', url: '/', html: emptyHome(), data: rawEmptyHomeData() }
      : {
          kind: 'home',
          url: '/',
          html: homeGrid(HOME_SHELVES),
          data: rawHomeInitialData({ shelves: HOME_SHELVES }),
        };
  if (url.pathname === '/results')
    return {
      kind: 'search',
      url: `${url.pathname}${url.search}`,
      html: searchPage(options),
      data: rawSearchData(searchOf(options)),
    };
  if (url.pathname === '/feed/subscriptions')
    return {
      kind: 'subscriptions',
      url: url.pathname,
      html: subscriptionsPage(options),
      data: subscriptionsData(options),
    };
  if (url.pathname === '/watch') {
    const id = url.searchParams.get('v') ?? '';
    const n = numberOf(id);
    if (Number.isNaN(n)) return undefined;
    const ad = fullLoad && hasAd(n) && options.adBlock !== true;
    return {
      kind: 'watch',
      url: `/watch?v=${id}`,
      html: watchPage(n, ad, options),
      data: rawWatchNextData(),
      // Inside the app a blocker cuts the ad fields out of the answer before the page reads it.
      player: options.adBlock === true && !fullLoad ? withoutAdFields(playerResponse(n)) : playerResponse(n),
      videoId: id,
      seconds: isShort(n) ? SHORT_SECONDS : LONG_SECONDS,
      clip: isShort(n) ? 'short' : 'long',
      ad,
    };
  }
  return undefined;
}

function documentFor(page: PageData, options: MockOptions, requestUrl: string): string {
  const head: string[] = [];
  if (page.kind === 'watch' && page.videoId !== undefined) {
    const n = numberOf(page.videoId);
    // The server echoes the URL it was asked for, marker included, the way a real page embeds its own address.
    head.push(
      `<link rel="canonical" href="https://www.youtube.com/${isShort(n) ? `shorts/${page.videoId}` : `watch?v=${page.videoId}`}">`,
    );
    head.push(`<meta name="mock-requested-url" content="${escapeHtml(requestUrl)}">`);
    head.push(`<script>var ytInitialPlayerResponse = ${inlineJson(page.player)};</script>`);
    // What a blocker's script leaves behind: each ad field is now read through a function that says "nothing".
    if (options.adBlock === true)
      head.push(
        `<script>for (const field of ['adPlacements', 'playerAds', 'adSlots']) Object.defineProperty(ytInitialPlayerResponse, field, { configurable: true, get() { return undefined; }, set() {} });</script>`,
      );
  }
  head.push(`<script>var ytInitialData = ${inlineJson(page.data)};</script>`);
  head.push(
    `<script>window.__mockPage = ${inlineJson({ kind: page.kind, url: page.url, videoId: page.videoId ?? null, seconds: page.seconds ?? null, clip: page.clip ?? null, ad: page.ad ?? false })};</script>`,
  );
  return shell(options, head.join('\n'), page.html);
}

// --- Server ------------------------------------------------------------------------------------

function selfSignedCertificate(): { key: Buffer; cert: Buffer; dispose: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'cw-mock-cert-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(dir, 'key.pem'),
      '-out',
      join(dir, 'cert.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=www.youtube.com',
      '-addext',
      `subjectAltName=DNS:www.youtube.com,DNS:youtube.com,DNS:m.youtube.com,DNS:${OFFSITE_HOST}`,
    ],
    { stdio: 'ignore' },
  );
  const result = { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) };
  return { ...result, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

const MEDIA = new Map(
  ['short', 'long', 'ad'].map((name) => [
    `/media/${name}.webm`,
    readFileSync(join(here, `media/${name}.webm`)),
  ]),
);
const APP_JS = readFileSync(join(here, 'mock-app.js'));

function send(
  response: ServerResponse,
  status: number,
  type: string,
  body: string | Buffer,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
  response.end(body);
}

function sendMedia(request: IncomingMessage, response: ServerResponse, body: Buffer): void {
  const range = /^bytes=([0-9]*)-([0-9]*)$/.exec(request.headers.range ?? '');
  if (range === null) {
    send(response, 200, 'video/webm', body, { 'accept-ranges': 'bytes' });
    return;
  }
  const start = range[1] === '' ? 0 : Number(range[1]);
  const end = range[2] === '' ? body.length - 1 : Math.min(Number(range[2]), body.length - 1);
  if (start > end || start >= body.length) {
    send(response, 416, 'text/plain', '', { 'content-range': `bytes */${body.length}` });
    return;
  }
  send(response, 206, 'video/webm', body.subarray(start, end + 1), {
    'accept-ranges': 'bytes',
    'content-range': `bytes ${start}-${end}/${body.length}`,
  });
}

const readBody = (request: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });

export async function startMock(options: MockOptions): Promise<Mock> {
  const certificate = selfSignedCertificate();
  const requests: string[] = [];

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const host = (request.headers.host ?? '').replace(/:[0-9]+$/, '');
    const url = new URL(request.url ?? '/', 'https://www.youtube.com');
    requests.push(`${request.method ?? '?'} ${host} ${url.pathname}`);

    // Another site altogether: where a redirected watch page ends up. The kit has no business here.
    if (host === OFFSITE_HOST)
      return send(response, 200, 'text/html', '<!doctype html><title>mock: another site</title><p>mock</p>');
    // The bare and mobile hosts answer the way the plan assumes YouTube does: a redirect to www.
    if (host !== 'www.youtube.com') {
      send(response, 301, 'text/plain', '', {
        location: `https://www.youtube.com${url.pathname}${url.search}`,
      });
      return;
    }
    const media = MEDIA.get(url.pathname);
    if (media !== undefined) return sendMedia(request, response, media);
    if (url.pathname === '/mock/app.js') return send(response, 200, 'text/javascript', APP_JS);

    if (url.pathname === '/mock/page') {
      const page = pageFor(url.searchParams.get('url') ?? '/', options, false);
      if (page === undefined) return send(response, 404, 'application/json', '{}');
      return send(response, 200, 'application/json', JSON.stringify(page));
    }
    if (url.pathname === '/youtubei/v1/player' && request.method === 'POST') {
      const body = JSON.parse((await readBody(request)) || '{}') as { videoId?: unknown; context?: unknown };
      const n = typeof body.videoId === 'string' ? numberOf(body.videoId) : Number.NaN;
      if (Number.isNaN(n) || typeof body.context !== 'object')
        return send(response, 400, 'application/json', '{"error":{"code":400}}');
      await new Promise((resolve) => setTimeout(resolve, 15));
      return send(response, 200, 'application/json', JSON.stringify(playerResponse(n)));
    }
    if (/^\/shorts\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
      // The Shorts player, which the redirect rules are there to prevent. Reaching it is a finding.
      return send(
        response,
        200,
        'text/html',
        `<!doctype html><title>${CANARY} mock Shorts player</title><ytd-app><ytd-shorts><ytd-reel-video-renderer></ytd-reel-video-renderer></ytd-shorts></ytd-app>`,
      );
    }
    if (options.watchRedirect === true && url.pathname === '/watch' && request.method === 'GET')
      return send(response, 302, 'text/plain', '', { location: `https://${OFFSITE_HOST}/sorry/index` });
    const page =
      request.method === 'GET' ? pageFor(`${url.pathname}${url.search}`, options, true) : undefined;
    if (page === undefined)
      return send(response, 404, 'text/html', '<!doctype html><title>mock: not found</title>');
    return send(
      response,
      200,
      'text/html; charset=utf-8',
      documentFor(page, options, `${url.pathname}${url.search}`),
    );
  };

  const server: Server = createServer(
    { key: certificate.key, cert: certificate.cert },
    (request, response) => {
      handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const map = ['www.youtube.com', 'youtube.com', 'm.youtube.com', OFFSITE_HOST]
    .map((name) => `MAP ${name} 127.0.0.1:${port}`)
    .join(', ');

  return {
    port,
    browserArgs: [`--host-resolver-rules=${map}`, '--ignore-certificate-errors', '--no-proxy-server'],
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        certificate.dispose();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
