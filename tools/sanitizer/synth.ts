/**
 * Synthetic values, and the grammars that recognise them.
 *
 * The sanitiser writes only values produced here. The fixture check accepts only values that match
 * these grammars. Nothing in this file copies a value from a capture: a real value is used at most
 * to pick a bucket (orientation, duration range) or to keep two references to the same video equal.
 */

export const SANITIZER_VERSION = '1.1.0';

/** Shape of a real YouTube video id. */
export const VIDEO_ID_SHAPE = /^[A-Za-z0-9_-]{11}$/;

/**
 * A real video id is a 64-bit number written in base64url. Eleven characters hold 66 bits, so the
 * last character carries only four of them and is always one of `AEIMQUYcgkosw048`. Synthetic ids
 * keep the real shape (11 characters of the same alphabet) and end in `x`, which no real id can.
 */
export const SYNTH_VIDEO_ID_SOURCE = 'CW-syn_[0-9a-z]{3}x';
export const SYNTH_VIDEO_ID = new RegExp(`^${SYNTH_VIDEO_ID_SOURCE}$`);
const MAX_SYNTH_IDS = 36 ** 3 - 1;

export function synthVideoId(ordinal: number): string {
  if (!Number.isInteger(ordinal) || ordinal < 1 || ordinal > MAX_SYNTH_IDS) {
    throw new RangeError(`synthetic id ordinal out of range: ${ordinal}`);
  }
  return `CW-syn_${ordinal.toString(36).padStart(3, '0')}x`;
}

/** Keeps references to the same real id equal inside one fixture. The real id never leaves the map. */
export class SynthIds {
  readonly #byReal = new Map<string, string>();

  video(realId: string): string {
    let synth = this.#byReal.get(realId);
    if (synth === undefined) {
      synth = synthVideoId(this.#byReal.size + 1);
      this.#byReal.set(realId, synth);
    }
    return synth;
  }

  get size(): number {
    return this.#byReal.size;
  }
}

/*
 * Synthetic text is written so that it cannot be mistaken for text from a page: every part of it
 * carries the word "synthetic". A realistic "12K views" could equal a real view count on the very
 * page it stands in for, and the capture kit's export guard would then (rightly) refuse the sample.
 */
export const synthTitle = (n: number): string => `synthetic title ${n}`;
export const synthViews = (n: number): string => `${n}K synthetic views`;
export const synthAccessibilityText = (n: number, englishTemplate: boolean): string =>
  englishTemplate ? `${synthTitle(n)}, ${synthViews(n)} - play Short` : `synthetic accessibility text ${n}`;
export const synthThumbnailUrl = (synthId: string): string =>
  `https://i.ytimg.com/vi/${synthId}/cw-synthetic.jpg`;

export const GRAMMAR = {
  videoId: SYNTH_VIDEO_ID,
  title: /^synthetic title [0-9]{1,5}$/,
  views: /^[0-9]{1,5}K synthetic views$/,
  accessibilityText:
    /^(?:synthetic title [0-9]{1,5}, [0-9]{1,5}K synthetic views - play Short|synthetic accessibility text [0-9]{1,5})$/,
  thumbnailUrl: new RegExp(`^https://i\\.ytimg\\.com/vi/${SYNTH_VIDEO_ID_SOURCE}/cw-synthetic\\.jpg$`),
  entityId: new RegExp(`^[a-z][a-z-]{0,40}-${SYNTH_VIDEO_ID_SOURCE}$`),
  /** App routes with no personal part, and the two video routes with a synthetic id. */
  path: new RegExp(
    `^(?:/|/shorts/?|/feed/subscriptions|/results|/watch\\?v=${SYNTH_VIDEO_ID_SOURCE}(?:&cw_src=(?:shorts|wall))?|/shorts/${SYNTH_VIDEO_ID_SOURCE})$`,
  ),
} as const;

/**
 * Code-level constants that YouTube ships to every visitor. A value is kept only under the key named
 * here, and only when it is on the list (or, for the two open-ended keys, has the shape of a constant).
 */
export const ENUM_GRAMMAR: Readonly<Record<string, RegExp>> = {
  iconType: /^[A-Z][A-Z0-9_]{0,63}$/,
  pageType: /^(?:watch|browse|shorts|search|channel|playlist|home|subscriptions)$/,
  page: /^(?:watch|browse|shorts|search|channel|playlist)$/,
  webPageType: /^WEB_PAGE_TYPE_(?:WATCH|SHORTS|BROWSE|SEARCH|CHANNEL|PLAYLIST|UNKNOWN)$/,
  status:
    /^(?:OK|LOGIN_REQUIRED|UNPLAYABLE|ERROR|LIVE_STREAM_OFFLINE|CONTENT_CHECK_REQUIRED|AGE_CHECK_REQUIRED|AGE_VERIFICATION_REQUIRED)$/,
  /** Feed ids such as `FEwhat_to_watch`. A channel's browse id starts with `UC` and never matches. */
  browseId: /^FE[a-z_]{1,40}$/,
};

export function keepEnum(key: string, value: unknown): string | undefined {
  const grammar = ENUM_GRAMMAR[key];
  return typeof value === 'string' && grammar?.test(value) ? value : undefined;
}

/**
 * Durations are replaced by one representative per range. The ranges are cut at the numbers the
 * product cares about (30 s cooldown, 60 s and 180 s Shorts limits), so a fixture keeps what a
 * parser needs and loses the exact length of the real video.
 */
const DURATION_BUCKETS: readonly (readonly [upTo: number, representative: number])[] = [
  [14, 9],
  [29, 21],
  [44, 38],
  [60, 52],
  [120, 95],
  [180, 170],
  [600, 420],
  [Number.POSITIVE_INFINITY, 1260],
];
export const SYNTH_DURATIONS: readonly number[] = DURATION_BUCKETS.map(
  ([, representative]) => representative,
);

export function synthDuration(realSeconds: number): number {
  for (const [upTo, representative] of DURATION_BUCKETS) {
    if (realSeconds <= upTo) return representative;
  }
  return 1260;
}

export type Orientation = 'portrait' | 'landscape' | 'square';

export function orientationOf(width: unknown, height: unknown): Orientation | undefined {
  if (typeof width !== 'number' || typeof height !== 'number' || !(width > 0) || !(height > 0))
    return undefined;
  if (height > width) return 'portrait';
  if (width > height) return 'landscape';
  return 'square';
}

/** Picture sizes are replaced by one canonical size per orientation. */
export const SYNTH_SIZES = {
  thumbnail: { portrait: [405, 720], landscape: [720, 405], square: [720, 720] },
  format: { portrait: [360, 640], landscape: [640, 360], square: [360, 360] },
} as const satisfies Record<string, Record<Orientation, readonly [number, number]>>;

export function synthSize(
  kind: keyof typeof SYNTH_SIZES,
  orientation: Orientation,
): { width: number; height: number } {
  const [width, height] = SYNTH_SIZES[kind][orientation];
  return { width, height };
}

/**
 * Rebuilds an app path from its recognised parts. Everything else in the URL (tracking parameters,
 * playlists, timestamps, the host) is dropped. Returns undefined for any route not listed in
 * `GRAMMAR.path`.
 */
export function synthPath(raw: unknown, ids: SynthIds): string | undefined {
  if (typeof raw !== 'string' || raw.length > 2048) return undefined;
  let url: URL;
  try {
    url = new URL(raw, 'https://www.youtube.com');
  } catch {
    return undefined;
  }
  if (url.hostname !== 'www.youtube.com') return undefined;
  const path = url.pathname;
  if (
    path === '/' ||
    path === '/shorts' ||
    path === '/shorts/' ||
    path === '/feed/subscriptions' ||
    path === '/results'
  ) {
    return path;
  }
  if (path === '/watch') {
    const v = url.searchParams.get('v');
    if (v === null || !VIDEO_ID_SHAPE.test(v)) return undefined;
    const src = url.searchParams.get('cw_src');
    const marker = src === 'shorts' || src === 'wall' ? `&cw_src=${src}` : '';
    return `/watch?v=${ids.video(v)}${marker}`;
  }
  const shorts = /^\/shorts\/([A-Za-z0-9_-]{11})\/?$/.exec(path);
  if (shorts?.[1] !== undefined) return `/shorts/${ids.video(shorts[1])}`;
  return undefined;
}
