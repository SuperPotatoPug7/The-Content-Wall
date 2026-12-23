/**
 * Everything this extension knows about YouTube's page: selectors, JSON keys, URL shapes and the
 * ad check (ARCHITECTURE.md section 7). Nothing outside this file may hard-code any of them, so a
 * YouTube change is fixed here and pinned by the fixtures in test/fixtures.
 *
 * FIRST DRAFT (Milestone 0). Each entry says how it was checked; `probe()` reports which selectors
 * match on the page in front of it.
 *
 * Pure: the JSON functions take parsed data, the DOM functions take the elements they read.
 */
import { findAll, findAllOf } from '../shared/parse/findAll.ts';

// ---------------------------------------------------------------------------------------------
// Selectors (section 7.2). Never matched on visible text, `title` or `aria-label`: those are translated.
// ---------------------------------------------------------------------------------------------

export const SELECTORS = {
  /**
   * The page element of a browse page, by kind. Each kind has an element of its own: when the tab
   * moves on in-app, the old one stays in the document, not displayed, and the other one is shown
   * (verified 2026-12-23). A stylesheet rule can be tied to one kind of page without any script.
   */
  homePage: 'ytd-browse[page-subtype="home"]',
  subscriptionsPage: 'ytd-browse[page-subtype="subscriptions"]',
  /** A Shorts shelf on a grid page with its section wrapper: the wall's mount slot and the hide rule. */
  homeShelfSection: 'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
  homeShelf: 'ytd-rich-shelf-renderer[is-shorts]',
  /** Fallback mount point when no shelf slot appears. */
  homeGrid: 'ytd-rich-grid-renderer',
  /**
   * The link on a Shorts tile's picture. A tile has a second link, on its title, to the same Short.
   * A shelf renders fewer tiles than its data holds (five of nine on 2026-12-23), so the wall is
   * filled from the data and never from the tiles.
   */
  shortsTileLink: 'ytm-shorts-lockup-view-model a.reel-item-endpoint[href^="/shorts/"]',
  /** A shelf of Shorts on the search page. Search is a later surface; the selector is kept for the fixtures. */
  searchShelf: 'grid-shelf-view-model',
  watchSidebar: '#secondary #secondary-inner',
  watchSidebarResults: 'ytd-watch-next-secondary-results-renderer',
  /**
   * A Shorts shelf in the recommendations of a watch page. None was served on 2026-12-23, signed in
   * or out, so this is the element YouTube has used for such a shelf, unconfirmed.
   */
  watchSidebarShelf: 'ytd-reel-shelf-renderer',
  /**
   * Every Shorts item in the recommendations, whatever holds it: the tile verified on the home and
   * search pages, and an ordinary row whose link leads to a Short. The hide rule that does not
   * depend on an element nobody has seen.
   */
  watchSidebarShorts:
    '#secondary :is(ytm-shorts-lockup-view-model-v2, ytm-shorts-lockup-view-model, yt-lockup-view-model:has(a[href^="/shorts/"]))',
  miniGuideShortsEntry: 'ytd-mini-guide-entry-renderer:has(a[href^="/shorts"])',
  /**
   * Matches only where the wide guide's Shorts entry is a link. On 2026-12-23 it was not: its anchor
   * had no `href`. The entry is found through its data instead: see `isGuideShortsEntry`.
   */
  guideShortsEntry: 'ytd-guide-entry-renderer:has(a[href^="/shorts"])',
  /** Every guide entry, wide and narrow: the elements whose data `isGuideShortsEntry` reads. */
  guideEntries: 'ytd-guide-entry-renderer, ytd-mini-guide-entry-renderer',
  playerRoot: '#movie_player',
  mainVideo: '#movie_player video.html5-main-video',
  anyShortsLink: 'a[href^="/shorts"], a[href*="youtube.com/shorts"]',
} as const;

export type SelectorName = keyof typeof SELECTORS;

/** How many elements each selector matches under `root`; -1 when the browser rejects the selector. */
export function probe(root: ParentNode): Record<SelectorName, number> {
  const result = {} as Record<SelectorName, number>;
  for (const name of Object.keys(SELECTORS) as SelectorName[]) {
    try {
      result[name] = root.querySelectorAll(SELECTORS[name]).length;
    } catch {
      result[name] = -1;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Page data (section 7.1). Parsers search for keys; they do not walk fixed paths.
// ---------------------------------------------------------------------------------------------

export const KEYS = {
  shortsItem: 'shortsLockupViewModel',
  /** Renderers that hold a row of Shorts items, on home, subscriptions, search and the watch sidebar. */
  shelfContainers: ['richShelfRenderer', 'reelShelfRenderer', 'gridShelfViewModel'],
  /** How a Shorts shelf is recognised without reading its (translated) title. */
  shortsShelfIcon: 'YOUTUBE_SHORTS_BRAND_24',
  /** The icon of the guide's Shorts entry: `TAB_SHORTS_CAIRO` on 2026-12-23. The name without a suffix is accepted too. */
  guideShortsIcon: /^TAB_SHORTS(?:_|$)/,
} as const;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const isVideoId = (value: unknown): value is string =>
  typeof value === 'string' && VIDEO_ID.test(value);

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function dig(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isObj(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

/** One Short on the wall (storage schema, section 9). */
export interface ShelfItem {
  videoId: string;
  title: string;
  /** Missing more often than not: no item on the home page or the search page carried one on 2026-12-23. */
  viewsText?: string;
  thumbnail: { url: string; width: number; height: number }[];
}

function thumbnails(lockup: unknown): ShelfItem['thumbnail'] {
  const sources =
    dig(lockup, 'thumbnailViewModel', 'thumbnailViewModel', 'image', 'sources') ??
    dig(lockup, 'thumbnail', 'sources');
  if (!Array.isArray(sources)) return [];
  const out: ShelfItem['thumbnail'] = [];
  for (const source of sources) {
    const url = dig(source, 'url');
    const width = dig(source, 'width');
    const height = dig(source, 'height');
    if (typeof url === 'string' && typeof width === 'number' && typeof height === 'number')
      out.push({ url, width, height });
  }
  return out;
}

/** A `shortsLockupViewModel` as a wall item, or null when it has no usable video id. */
export function lockupToShelfItem(lockup: unknown): ShelfItem | null {
  const videoId = dig(lockup, 'onTap', 'innertubeCommand', 'reelWatchEndpoint', 'videoId');
  if (!isVideoId(videoId)) return null;
  const title =
    text(dig(lockup, 'overlayMetadata', 'primaryText', 'content')) ??
    text(dig(lockup, 'accessibilityText')) ??
    '';
  const viewsText = text(dig(lockup, 'overlayMetadata', 'secondaryText', 'content'));
  return { videoId, title, ...(viewsText === undefined ? {} : { viewsText }), thumbnail: thumbnails(lockup) };
}

/**
 * Whether a guide entry's own data describes the Shorts entry. The data is the `data` property of
 * `ytd-guide-entry-renderer` and `ytd-mini-guide-entry-renderer`, which only the page's world can
 * read. It is needed because the wide guide's Shorts entry is not a link (verified 2026-12-23): it
 * has no target for a selector to match, and its label is translated.
 */
export function isGuideShortsEntry(data: unknown): boolean {
  const icon = dig(data, 'icon', 'iconType');
  if (typeof icon === 'string' && KEYS.guideShortsIcon.test(icon)) return true;
  for (const key of ['navigationEndpoint', 'serviceEndpoint']) {
    const endpoint = dig(data, key);
    if (isObj(dig(endpoint, 'reelWatchEndpoint'))) return true;
    const url = dig(endpoint, 'commandMetadata', 'webCommandMetadata', 'url');
    if (typeof url === 'string' && /^\/shorts(?:\/|$)/.test(url)) return true;
  }
  return false;
}

export interface ShortsShelf {
  /** The renderer key the shelf was found under. */
  container: string;
  /** True when the shelf carries the Shorts brand icon. Some containers have no icon at all. */
  branded: boolean;
  items: ShelfItem[];
}

const SHELF_CONTAINERS: ReadonlySet<string> = new Set(KEYS.shelfContainers);

/** Every shelf that holds Shorts items, in page order. A shelf without Shorts items is not reported. */
export function extractShortsShelves(data: unknown): ShortsShelf[] {
  const shelves: ShortsShelf[] = [];
  for (const { key, value } of findAllOf(data, SHELF_CONTAINERS)) {
    const items = findAll(value, KEYS.shortsItem).flatMap((lockup) => lockupToShelfItem(lockup) ?? []);
    if (items.length === 0) continue;
    shelves.push({ container: key, branded: dig(value, 'icon', 'iconType') === KEYS.shortsShelfIcon, items });
  }
  return shelves;
}

/**
 * The wall's contents (section 8.1): every Shorts item in the document, across shelves, in page
 * order, without duplicates, capped.
 */
export function extractShelfItems(data: unknown, cap = 24): ShelfItem[] {
  const items: ShelfItem[] = [];
  const seen = new Set<string>();
  for (const lockup of findAll(data, KEYS.shortsItem)) {
    const item = lockupToShelfItem(lockup);
    if (item === null || seen.has(item.videoId)) continue;
    seen.add(item.videoId);
    items.push(item);
    if (items.length >= cap) break;
  }
  return items;
}

/** What the extension reads from a player response (page global, navigation payload or player endpoint). */
export interface PlayerSummary {
  videoId: string | null;
  lengthSeconds: number | null;
  /** YouTube's own classification; null when the field is missing. */
  isShortsEligible: boolean | null;
  /** Portrait picture; null when no format carries a size. */
  vertical: boolean | null;
  /** `playabilityStatus.status`, for example `OK` or `LOGIN_REQUIRED`; null when missing. */
  status: string | null;
}

function orientation(formats: unknown): boolean | null {
  if (!Array.isArray(formats)) return null;
  for (const format of formats) {
    const width = dig(format, 'width');
    const height = dig(format, 'height');
    if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0)
      return height > width;
  }
  return null;
}

export function summarizePlayerResponse(response: unknown): PlayerSummary | null {
  if (!isObj(response)) return null;
  const videoId = dig(response, 'videoDetails', 'videoId');
  const rawLength = dig(response, 'videoDetails', 'lengthSeconds');
  const length =
    typeof rawLength === 'number'
      ? rawLength
      : typeof rawLength === 'string' && /^[0-9]+$/.test(rawLength)
        ? Number(rawLength)
        : NaN;
  const eligible = dig(response, 'microformat', 'playerMicroformatRenderer', 'isShortsEligible');
  const status = dig(response, 'playabilityStatus', 'status');
  return {
    videoId: isVideoId(videoId) ? videoId : null,
    lengthSeconds: Number.isFinite(length) ? length : null,
    isShortsEligible: typeof eligible === 'boolean' ? eligible : null,
    vertical:
      orientation(dig(response, 'streamingData', 'formats')) ??
      orientation(dig(response, 'streamingData', 'adaptiveFormats')),
    status: typeof status === 'string' ? status : null,
  };
}

/** Longest video the fallback heuristic still calls a Short (decision D7). */
export const SHORT_FORM_MAX_SECONDS = 180;

/**
 * Decision D7: YouTube's flag when present, else "portrait and at most 180 s". Null means "cannot
 * tell", which callers treat as long-form (D21: an unknown video is never held).
 */
export function isShortForm(summary: PlayerSummary | null): boolean | null {
  if (summary === null) return null;
  if (summary.isShortsEligible !== null) return summary.isShortsEligible;
  if (summary.vertical === null || summary.lengthSeconds === null) return null;
  return summary.vertical && summary.lengthSeconds <= SHORT_FORM_MAX_SECONDS;
}

/** What the extension reads from the `detail` of `yt-navigate-start` and `yt-navigate-finish`. */
export interface NavigationSummary {
  pageType: string | null;
  /** The video the navigation targets, for watch and Shorts pages. */
  videoId: string | null;
  /**
   * The target as YouTube wrote it, path and query: `url` on the start event, `response.url` on the
   * finish event. On the first finish event of a document that was loaded with the origin marker,
   * it still carries the marker: it is the address the server was asked for, not the address bar
   * (verified 2026-12-23).
   */
  url: string | null;
  /**
   * Only on `yt-navigate-finish`: true when YouTube brought the page back from its own store of
   * visited pages. Such a navigation sends no `yt-navigate-start` first (verified 2026-12-23, going
   * back to a search page), so nothing may wait for a start event before it acts on a finish event.
   * It does not say "the Back button": going back to a watch page was an ordinary navigation, with
   * a start event and `false` here (verified 2026-12-23).
   */
  fromHistory: boolean | null;
  /**
   * Present on `yt-navigate-finish` for a watch page, cold and in-app, signed in and out (verified
   * 2026-12-23): the classification of the video the tab is moving to.
   */
  player: PlayerSummary | null;
  /** The page data that came with `yt-navigate-finish`, for shelf extraction. */
  pageData: unknown;
}

export function summarizeNavigation(detail: unknown): NavigationSummary {
  const endpoint = dig(detail, 'endpoint');
  const videoId = dig(endpoint, 'watchEndpoint', 'videoId') ?? dig(endpoint, 'reelWatchEndpoint', 'videoId');
  const pageType = dig(detail, 'pageType');
  const url = dig(detail, 'url') ?? dig(detail, 'response', 'url');
  const fromHistory = dig(detail, 'fromHistory');
  return {
    pageType: typeof pageType === 'string' ? pageType : null,
    videoId: isVideoId(videoId) ? videoId : null,
    url: typeof url === 'string' && url.startsWith('/') ? url : null,
    fromHistory: typeof fromHistory === 'boolean' ? fromHistory : null,
    player: summarizePlayerResponse(dig(detail, 'response', 'playerResponse')),
    pageData: dig(detail, 'response', 'response'),
  };
}

// ---------------------------------------------------------------------------------------------
// URLs (sections 4.1 and 10).
// ---------------------------------------------------------------------------------------------

export const MARKER_PARAM = 'cw_src';
export type Origin = 'shorts' | 'wall';

/**
 * Reads a `/shorts...` path. Returns null when the path is not under `/shorts`, `{ id: null }` for
 * the feed root or an unreadable id, and `{ id }` when the first segment is a video id (a trailing
 * segment is tolerated: `/shorts/<id>/extra`).
 */
export function parseShortsPath(pathname: string): { id: string | null } | null {
  const match = /^\/shorts(?:\/([^/]*))?(?:\/.*)?$/.exec(pathname);
  if (match === null) return null;
  return { id: isVideoId(match[1]) ? match[1] : null };
}

/** The watch URL a Shorts link or a wall item leads to, as a path. */
export function watchPath(videoId: string, origin: Origin): string {
  return `/watch?v=${videoId}&${MARKER_PARAM}=${origin}`;
}

/**
 * Removes the origin marker from a query string and keeps every other byte of it. A query without
 * a marker is returned exactly as it came. `marked` says whether there was one to remove.
 */
export function stripMarker(search: string): { search: string; origin: Origin | null; marked: boolean } {
  let origin: Origin | null = null;
  let marked = false;
  const kept = search
    .replace(/^\?/, '')
    .split('&')
    .filter((part) => {
      if (part !== MARKER_PARAM && !part.startsWith(`${MARKER_PARAM}=`)) return true;
      if (!marked) {
        marked = true; // only the first marker counts (section 4.1)
        const value = part.slice(MARKER_PARAM.length + 1);
        if (value === 'shorts' || value === 'wall') origin = value;
      }
      return false;
    });
  if (!marked) return { search, origin: null, marked: false };
  const joined = kept.join('&');
  return { search: joined.length > 0 ? `?${joined}` : '', origin, marked: true };
}

// ---------------------------------------------------------------------------------------------
// Player state (sections 4.5, 4.6 and decision D20).
// ---------------------------------------------------------------------------------------------

/** Classes YouTube puts on the player root while an ad is on screen. */
export const AD_CLASSES = ['ad-showing', 'ad-interrupting'] as const;

/** First ad signal: the player root says an ad is showing. */
export function isAdShowing(playerRoot: Element | null): boolean {
  return playerRoot !== null && AD_CLASSES.some((name) => playerRoot.classList.contains(name));
}

/** Second ad signal: the element is playing something as long as the content (within a second). */
export function isContentDuration(
  videoDuration: number,
  lengthSeconds: number | null,
  toleranceSeconds = 1,
): boolean {
  return (
    lengthSeconds !== null &&
    Number.isFinite(videoDuration) &&
    Math.abs(videoDuration - lengthSeconds) <= toleranceSeconds
  );
}
