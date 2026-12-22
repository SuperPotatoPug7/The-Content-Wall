/**
 * The allowlist sanitiser (CLAUDE.md section 4).
 *
 * It never copies a value from a capture. It rebuilds a new document from three lists:
 *
 *   STRUCT    container keys it may walk through. Only objects and arrays survive a walk.
 *   STUBS     node types kept as an empty object, so a parser test still sees its neighbours.
 *   BUILDERS  node types rebuilt field by field, every value synthetic (see synth.ts).
 *
 * A key that is on none of the lists is dropped together with everything under it, so an unknown
 * or reshuffled structure fails closed: the fixture comes out smaller, never richer.
 *
 * Pure: no DOM, no Node and no extension APIs. The same code runs in the capture kit (inside the
 * page) and in scripts/sanitize-fixture.ts.
 */
import {
  keepEnum,
  orientationOf,
  synthAccessibilityText,
  synthDuration,
  SynthIds,
  synthPath,
  synthSize,
  synthThumbnailUrl,
  synthTitle,
  synthViews,
  VIDEO_ID_SHAPE,
} from './synth.ts';

export type Json = string | number | boolean | Json[] | { [key: string]: Json };
type Obj = Record<string, unknown>;

export type CaptureKind = 'initial-data' | 'player-response' | 'nav-detail';
export const CAPTURE_KINDS: readonly CaptureKind[] = ['initial-data', 'player-response', 'nav-detail'];

export interface SanitizeContext {
  readonly ids: SynthIds;
  readonly counters: Map<string, number>;
}

export function createContext(): SanitizeContext {
  return { ids: new SynthIds(), counters: new Map() };
}

const MAX_DEPTH = 48;
const MAX_ARRAY = 200;
const MAX_SOURCES = 3;

/** Containers on the way to a Shorts item, in page data, watch-next data and continuation responses. */
export const STRUCT: ReadonlySet<string> = new Set([
  'contents',
  'content',
  'items',
  'results',
  'tabs',
  'tabRenderer',
  'twoColumnBrowseResultsRenderer',
  'richGridRenderer',
  'richSectionRenderer',
  'richItemRenderer',
  'sectionListRenderer',
  'itemSectionRenderer',
  'shelfRenderer',
  'gridRenderer',
  'horizontalListRenderer',
  'expandedShelfContentsRenderer',
  'twoColumnWatchNextResults',
  'secondaryResults',
  'twoColumnSearchResultsRenderer',
  'primaryContents',
  'gridShelfViewModel',
  'reelShelfRenderer',
  'onResponseReceivedActions',
  'onResponseReceivedEndpoints',
  'appendContinuationItemsAction',
  'reloadContinuationItemsCommand',
  'continuationItems',
]);

/** Neighbours of Shorts items. Kept as `{}` so position and type survive, and nothing else. */
export const STUBS: ReadonlySet<string> = new Set([
  'videoRenderer',
  'compactVideoRenderer',
  'gridVideoRenderer',
  'lockupViewModel',
  'reelItemRenderer',
  'continuationItemRenderer',
  'adSlotRenderer',
  'radioRenderer',
  'compactRadioRenderer',
  'playlistRenderer',
  'compactPlaylistRenderer',
]);

const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function dig(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isObj(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function nextOrdinal(ctx: SanitizeContext, name: string): number {
  const n = (ctx.counters.get(name) ?? 0) + 1;
  ctx.counters.set(name, n);
  return n;
}

const nonEmpty = (out: Record<string, Json>): Json | undefined =>
  Object.keys(out).length > 0 ? out : undefined;

function videoId(raw: unknown, ctx: SanitizeContext): string | undefined {
  return typeof raw === 'string' && VIDEO_ID_SHAPE.test(raw) ? ctx.ids.video(raw) : undefined;
}

/** Thumbnail lists: at most three entries, synthetic URL, canonical size for the real orientation. */
function sources(raw: unknown, synthId: string): Json[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Json[] = [];
  for (const source of raw.slice(0, MAX_SOURCES)) {
    if (!isObj(source) || typeof source.url !== 'string') continue;
    const orientation = orientationOf(source.width, source.height) ?? 'portrait';
    out.push({ url: synthThumbnailUrl(synthId), ...synthSize('thumbnail', orientation) });
  }
  return out.length > 0 ? out : undefined;
}

type Builder = (raw: unknown, ctx: SanitizeContext, depth: number) => Json | undefined;

const buildLockup: Builder = (raw, ctx) => {
  if (!isObj(raw)) return undefined;
  const realId = dig(raw, ['onTap', 'innertubeCommand', 'reelWatchEndpoint', 'videoId']);
  const id = videoId(realId, ctx);
  if (id === undefined || typeof realId !== 'string') return undefined;
  const n = nextOrdinal(ctx, 'lockup');
  const out: Record<string, Json> = {};

  if (typeof raw.entityId === 'string' && raw.entityId.endsWith(realId)) {
    const prefix = raw.entityId.slice(0, -realId.length);
    if (/^[a-z][a-z-]{0,40}-$/.test(prefix)) out.entityId = `${prefix}${id}`;
  }
  if (typeof raw.accessibilityText === 'string') {
    out.accessibilityText = synthAccessibilityText(n, / - play Short$/.test(raw.accessibilityText));
  }
  out.onTap = { innertubeCommand: { reelWatchEndpoint: { videoId: id } } };

  const overlay: Record<string, Json> = {};
  if (typeof dig(raw, ['overlayMetadata', 'primaryText', 'content']) === 'string') {
    overlay.primaryText = { content: synthTitle(n) };
  }
  if (typeof dig(raw, ['overlayMetadata', 'secondaryText', 'content']) === 'string') {
    overlay.secondaryText = { content: synthViews(n) };
  }
  if (Object.keys(overlay).length > 0) out.overlayMetadata = overlay;

  const nested = sources(dig(raw, ['thumbnailViewModel', 'thumbnailViewModel', 'image', 'sources']), id);
  if (nested) out.thumbnailViewModel = { thumbnailViewModel: { image: { sources: nested } } };
  const flat = sources(dig(raw, ['thumbnail', 'sources']), id);
  if (flat) out.thumbnail = { sources: flat };
  return out;
};

/** A shelf keeps its icon (how a Shorts shelf is recognised in every language) and its items. */
const buildRichShelf: Builder = (raw, ctx, depth) => {
  if (!isObj(raw)) return undefined;
  const out: Record<string, Json> = {};
  const iconType = keepEnum('iconType', dig(raw, ['icon', 'iconType']));
  if (iconType !== undefined) out.icon = { iconType };
  const contents = walk(raw.contents, ctx, depth + 1);
  if (contents !== undefined) out.contents = contents;
  return nonEmpty(out);
};

const buildVideoDetails: Builder = (raw, ctx) => {
  if (!isObj(raw)) return undefined;
  const out: Record<string, Json> = {};
  const id = videoId(raw.videoId, ctx);
  if (id !== undefined) out.videoId = id;
  const length = raw.lengthSeconds;
  if (typeof length === 'string' && /^[0-9]{1,7}$/.test(length)) {
    out.lengthSeconds = String(synthDuration(Number(length)));
  } else if (typeof length === 'number' && Number.isFinite(length) && length >= 0) {
    out.lengthSeconds = synthDuration(length);
  }
  if (typeof raw.isLiveContent === 'boolean') out.isLiveContent = raw.isLiveContent;
  return nonEmpty(out);
};

const buildMicroformat: Builder = (raw) => {
  const renderer = dig(raw, ['playerMicroformatRenderer']);
  if (!isObj(renderer)) return undefined;
  const inner: Record<string, Json> = {};
  if (typeof renderer.isShortsEligible === 'boolean') inner.isShortsEligible = renderer.isShortsEligible;
  // An empty renderer is kept on purpose: "the flag is missing" is a case the classifier must handle.
  return { playerMicroformatRenderer: inner };
};

function formats(raw: unknown): Json[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Json[] = [];
  for (const format of raw) {
    if (out.length >= 2) break;
    if (!isObj(format)) continue;
    const orientation = orientationOf(format.width, format.height);
    if (orientation !== undefined) out.push(synthSize('format', orientation));
  }
  return out.length > 0 ? out : undefined;
}

const buildStreamingData: Builder = (raw) => {
  if (!isObj(raw)) return undefined;
  const out: Record<string, Json> = {};
  const muxed = formats(raw.formats);
  if (muxed) out.formats = muxed;
  const adaptive = formats(raw.adaptiveFormats);
  if (adaptive) out.adaptiveFormats = adaptive;
  return nonEmpty(out);
};

const buildPlayability: Builder = (raw) => {
  const status = keepEnum('status', dig(raw, ['status']));
  return status === undefined ? undefined : { status };
};

const BUILDERS: ReadonlyMap<string, Builder> = new Map<string, Builder>([
  ['shortsLockupViewModel', buildLockup],
  ['richShelfRenderer', buildRichShelf],
  ['videoDetails', buildVideoDetails],
  ['microformat', buildMicroformat],
  ['streamingData', buildStreamingData],
  ['playabilityStatus', buildPlayability],
]);

/** Keys a builder writes below its own key. The fixture check needs them; the walker never reads them. */
export const BUILDER_KEYS: readonly string[] = [...BUILDERS.keys()];

function walk(value: unknown, ctx: SanitizeContext, depth: number): Json | undefined {
  if (depth > MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const out: Json[] = [];
    for (const element of value.slice(0, MAX_ARRAY)) {
      const kept = walk(element, ctx, depth + 1);
      if (kept !== undefined) out.push(kept);
    }
    return out.length > 0 ? out : undefined;
  }
  // The walker never copies a primitive. Every string, number and boolean in a fixture comes from a builder.
  if (!isObj(value)) return undefined;
  const out: Record<string, Json> = {};
  for (const key of Object.keys(value)) {
    const child = value[key];
    const builder = BUILDERS.get(key);
    let kept: Json | undefined;
    if (builder) kept = builder(child, ctx, depth + 1);
    else if (STUBS.has(key)) kept = isObj(child) ? {} : undefined;
    else if (STRUCT.has(key)) kept = walk(child, ctx, depth + 1);
    if (kept !== undefined) out[key] = kept;
  }
  return nonEmpty(out);
}

/** A navigation endpoint: the route it points to and the id of its target. */
function endpoint(raw: unknown, ctx: SanitizeContext): Json | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, Json> = {};
  const web: Record<string, Json> = {};
  const url = synthPath(dig(raw, ['commandMetadata', 'webCommandMetadata', 'url']), ctx.ids);
  if (url !== undefined) web.url = url;
  const webPageType = keepEnum(
    'webPageType',
    dig(raw, ['commandMetadata', 'webCommandMetadata', 'webPageType']),
  );
  if (webPageType !== undefined) web.webPageType = webPageType;
  if (Object.keys(web).length > 0) out.commandMetadata = { webCommandMetadata: web };
  for (const key of ['watchEndpoint', 'reelWatchEndpoint'] as const) {
    const id = videoId(dig(raw, [key, 'videoId']), ctx);
    if (id !== undefined) out[key] = { videoId: id };
  }
  const browseId = keepEnum('browseId', dig(raw, ['browseEndpoint', 'browseId']));
  if (browseId !== undefined) out.browseEndpoint = { browseId };
  return nonEmpty(out);
}

/** The `detail` of `yt-navigate-start` and `yt-navigate-finish`. */
function navDetail(raw: unknown, ctx: SanitizeContext): Json | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, Json> = {};
  const pageType = keepEnum('pageType', raw.pageType);
  if (pageType !== undefined) out.pageType = pageType;
  const url = synthPath(raw.url, ctx.ids);
  if (url !== undefined) out.url = url;
  if (typeof raw.fromHistory === 'boolean') out.fromHistory = raw.fromHistory;
  const target = endpoint(raw.endpoint, ctx);
  if (target !== undefined) out.endpoint = target;

  if (isObj(raw.response)) {
    const response: Record<string, Json> = {};
    const page = keepEnum('page', raw.response.page);
    if (page !== undefined) response.page = page;
    const responseUrl = synthPath(raw.response.url, ctx.ids);
    if (responseUrl !== undefined) response.url = responseUrl;
    const responseEndpoint = endpoint(raw.response.endpoint, ctx);
    if (responseEndpoint !== undefined) response.endpoint = responseEndpoint;
    const player = walk(raw.response.playerResponse, ctx, 1);
    if (player !== undefined) response.playerResponse = player;
    const data = walk(raw.response.response, ctx, 1);
    if (data !== undefined) response.response = data;
    if (Object.keys(response).length > 0) out.response = response;
  }
  return nonEmpty(out);
}

/**
 * Sanitises one capture. Pass the same context to several calls when the captures belong together
 * (the same video then gets the same synthetic id in each of them).
 */
export function sanitize(
  kind: CaptureKind,
  raw: unknown,
  ctx: SanitizeContext = createContext(),
): Json | undefined {
  switch (kind) {
    case 'initial-data':
    case 'player-response':
      return walk(raw, ctx, 0);
    case 'nav-detail':
      return navDetail(raw, ctx);
  }
}
