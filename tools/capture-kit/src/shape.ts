/**
 * Shape reports: what the capture kit says about a structure it does not sanitise into a fixture.
 *
 * A shape report holds names of keys, counts and booleans, never a value. Key names are YouTube's
 * own code, but a map keyed by an id would turn an id into a "key", so a key is reported only when
 * it looks like an identifier: letters, or letters with a few digits and not the length of an id.
 * Anything else is shown as `?`.
 */
import { findAll } from '../../../src/shared/parse/findAll.ts';
import { keepEnum, VIDEO_ID_SHAPE } from '../../sanitizer/synth.ts';

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SAFE_KEY = /^[a-z][A-Za-z]{1,59}$/;
/** A name with a few digits in it, such as `html5` or `a11y`. Never the length of a video or channel id. */
const SAFE_KEY_WITH_DIGITS = /^[a-z][A-Za-z0-9]{1,39}$/;
export function safeKey(key: string): string {
  if (SAFE_KEY.test(key)) return key;
  const digits = key.replace(/[^0-9]/g, '').length;
  const idLength = key.length === 11 || key.length === 22 || key.length === 24;
  return SAFE_KEY_WITH_DIGITS.test(key) && digits <= 3 && !idLength ? key : '?';
}
export const safeKeys = (keys: readonly string[]): string[] => [...new Set(keys.map(safeKey))].sort();

function dig(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isObj(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

/** Length of the value as JSON, or -1 when it cannot be serialised (a cycle, a BigInt): worth knowing in itself. */
export function jsonLength(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return -1;
  }
}

export interface Chain {
  /** Keys from the root to the item, arrays shown as `[]`. */
  readonly chain: string;
  readonly count: number;
}

/** Key chains from `root` to every value stored under `key`, most common first. */
export function keyChains(root: unknown, key: string, maxDepth = 60): Chain[] {
  const counts = new Map<string, number>();
  const visit = (value: unknown, path: string[], depth: number): void => {
    if (depth > maxDepth || typeof value !== 'object' || value === null) return;
    if (Array.isArray(value)) {
      path.push('[]');
      for (const element of value) visit(element, path, depth + 1);
      path.pop();
      return;
    }
    for (const [name, child] of Object.entries(value)) {
      if (name === key) {
        const chain = [...path, key].join('.').replaceAll('.[]', '[]');
        counts.set(chain, (counts.get(chain) ?? 0) + 1);
        continue;
      }
      path.push(safeKey(name));
      visit(child, path, depth + 1);
      path.pop();
    }
  };
  visit(root, [], 0);
  return [...counts].map(([chain, count]) => ({ chain, count })).sort((a, b) => b.count - a.count);
}

const SHELF_KEYS = ['richShelfRenderer', 'reelShelfRenderer', 'gridShelfViewModel', 'shelfRenderer'] as const;
const LOCKUP = 'shortsLockupViewModel';

export interface ShelfShape {
  readonly container: string;
  readonly items: number;
  readonly keys: string[];
  readonly iconType: string | null;
}

export interface ShortsDataShape {
  readonly jsonChars: number;
  readonly lockups: number;
  readonly uniqueIds: number;
  readonly chains: Chain[];
  readonly shelves: ShelfShape[];
  readonly lockupKeys: string[];
  /** How many lockups carry each field the parser wants. */
  readonly lockupFields: Record<string, number>;
  /** Key chains inside lockups whose name suggests a duration. The plan says there are none. */
  readonly durationLikeKeys: string[];
}

const LOCKUP_FIELDS: Readonly<Record<string, readonly string[]>> = {
  id: ['onTap', 'innertubeCommand', 'reelWatchEndpoint', 'videoId'],
  title: ['overlayMetadata', 'primaryText', 'content'],
  views: ['overlayMetadata', 'secondaryText', 'content'],
  accessibilityText: ['accessibilityText'],
  entityId: ['entityId'],
  thumbnailNested: ['thumbnailViewModel', 'thumbnailViewModel', 'image', 'sources'],
  thumbnailFlat: ['thumbnail', 'sources'],
  inlineWatchId: ['inlinePlayerData', 'onVisible', 'innertubeCommand', 'watchEndpoint', 'videoId'],
};

interface DurationLeaf {
  chain: string;
  value: unknown;
}

/** Every value inside a lockup that sits under a key whose name suggests a duration. */
function durationLeaves(lockup: unknown): DurationLeaf[] {
  const found: DurationLeaf[] = [];
  const visit = (value: unknown, path: string[], depth: number): void => {
    if (depth > 12 || typeof value !== 'object' || value === null) return;
    if (Array.isArray(value)) {
      for (const element of value.slice(0, 5)) visit(element, path, depth + 1);
      return;
    }
    for (const [name, child] of Object.entries(value)) {
      const next = [...path, safeKey(name)];
      if (/duration|length|seconds/i.test(name)) found.push({ chain: next.join('.'), value: child });
      visit(child, next, depth + 1);
    }
  };
  visit(lockup, [], 0);
  return found;
}

const durationLike = (lockup: unknown): string[] => [
  ...new Set(durationLeaves(lockup).map((leaf) => leaf.chain)),
];

const WHOLE_SECONDS = /^[0-9]{1,6}$/;
const CLOCK_TEXT = /^(?:([0-9]{1,2}):)?([0-9]{1,2}):([0-9]{2})$/;

/** Seconds, from a number, a string of digits, a clock text such as `0:21`, or a text holder around one. */
function asSeconds(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string') {
    if (WHOLE_SECONDS.test(value)) return Number(value);
    const clock = CLOCK_TEXT.exec(value);
    if (clock === null) return null;
    return Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
  }
  if (!isObj(value)) return null;
  for (const holder of ['content', 'simpleText']) {
    const inner = value[holder];
    if (typeof inner === 'string') return asSeconds(inner);
  }
  return null;
}

/** How one duration-like field of the Shorts items compares with the real lengths. Counts only. */
export interface LengthField {
  /** Key chain inside the item. */
  readonly key: string;
  /** Items that carry the field, and those where it reads as a number of seconds. */
  readonly lockups: number;
  readonly readable: number;
  /** Different values among the readable ones. One value for every item is a setting, not a length. */
  readonly distinct: number;
  /** Items whose real length was looked up, and how the field compares with it. */
  readonly compared: number;
  readonly equal: number;
  readonly withinOneSecond: number;
  /** The field is at least the real length: what a cap on playback would look like. */
  readonly notShorter: number;
}

/**
 * Section 7.1 says a Shorts item carries no duration. This is the check, for every field in an
 * item whose name suggests one: `lengths` maps the ids that were looked up to their real length in
 * seconds. Ids and lengths go in, counts come out.
 */
export function describeLengthFields(
  root: unknown,
  lengths: Readonly<Record<string, unknown>>,
): LengthField[] {
  interface Tally {
    lockups: number;
    readable: number;
    values: Set<number>;
    compared: number;
    equal: number;
    withinOneSecond: number;
    notShorter: number;
  }
  const fields = new Map<string, Tally>();
  for (const lockup of findAll(root, LOCKUP)) {
    const id = dig(lockup, LOCKUP_FIELDS.id ?? []);
    const real = typeof id === 'string' && Object.hasOwn(lengths, id) ? lengths[id] : undefined;
    const seenHere = new Set<string>();
    for (const leaf of durationLeaves(lockup)) {
      if (seenHere.has(leaf.chain)) continue;
      seenHere.add(leaf.chain);
      const tally = fields.get(leaf.chain) ?? {
        lockups: 0,
        readable: 0,
        values: new Set<number>(),
        compared: 0,
        equal: 0,
        withinOneSecond: 0,
        notShorter: 0,
      };
      fields.set(leaf.chain, tally);
      tally.lockups += 1;
      const seconds = asSeconds(leaf.value);
      if (seconds === null) continue;
      tally.readable += 1;
      tally.values.add(seconds);
      if (typeof real !== 'number' || !Number.isFinite(real)) continue;
      tally.compared += 1;
      if (seconds === real) tally.equal += 1;
      if (Math.abs(seconds - real) <= 1) tally.withinOneSecond += 1;
      if (seconds >= real) tally.notShorter += 1;
    }
  }
  return [...fields.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 20)
    .map(([key, tally]) => ({
      key,
      lockups: tally.lockups,
      readable: tally.readable,
      distinct: tally.values.size,
      compared: tally.compared,
      equal: tally.equal,
      withinOneSecond: tally.withinOneSecond,
      notShorter: tally.notShorter,
    }));
}

/** Everything the spikes need to know about the Shorts items in a page-data document. */
export function describeShortsData(root: unknown): ShortsDataShape {
  const lockups = findAll(root, LOCKUP);
  const ids = new Set<string>();
  const lockupKeys = new Set<string>();
  const lockupFields: Record<string, number> = Object.fromEntries(
    Object.keys(LOCKUP_FIELDS).map((name) => [name, 0]),
  );
  const durations = new Set<string>();
  for (const lockup of lockups) {
    if (!isObj(lockup)) continue;
    for (const key of Object.keys(lockup)) lockupKeys.add(safeKey(key));
    for (const [name, path] of Object.entries(LOCKUP_FIELDS)) {
      const value = dig(lockup, path);
      const present = name.startsWith('thumbnail')
        ? Array.isArray(value) && value.length > 0
        : typeof value === 'string';
      if (present) lockupFields[name] = (lockupFields[name] ?? 0) + 1;
    }
    const id = dig(lockup, LOCKUP_FIELDS.id ?? []);
    if (typeof id === 'string' && VIDEO_ID_SHAPE.test(id)) ids.add(id);
    for (const chain of durationLike(lockup)) durations.add(chain);
  }

  const shelves: ShelfShape[] = [];
  for (const container of SHELF_KEYS) {
    for (const shelf of findAll(root, container)) {
      if (!isObj(shelf)) continue;
      shelves.push({
        container,
        items: findAll(shelf, LOCKUP).length,
        keys: safeKeys(Object.keys(shelf)),
        iconType: keepEnum('iconType', dig(shelf, ['icon', 'iconType'])) ?? null,
      });
    }
  }

  return {
    jsonChars: jsonLength(root),
    lockups: lockups.length,
    uniqueIds: ids.size,
    chains: keyChains(root, LOCKUP).slice(0, 12),
    shelves: shelves.slice(0, 24),
    lockupKeys: [...lockupKeys].sort(),
    lockupFields,
    durationLikeKeys: [...durations].sort().slice(0, 20),
  };
}

/** Real ids of the Shorts in a document, in page order, without duplicates. They stay in the browser. */
export function shortIdsIn(root: unknown): string[] {
  const ids: string[] = [];
  for (const lockup of findAll(root, LOCKUP)) {
    const id = dig(lockup, LOCKUP_FIELDS.id ?? []);
    if (typeof id === 'string' && VIDEO_ID_SHAPE.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

const VIDEO_ROWS = ['videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer'] as const;

/** Whether a video row opens the Shorts player (`reel`), the watch page (`watch`), or does not say. */
function rowTarget(renderer: unknown): 'reel' | 'watch' | 'unknown' {
  const endpoint = dig(renderer, ['navigationEndpoint']);
  if (isObj(dig(endpoint, ['reelWatchEndpoint']))) return 'reel';
  if (isObj(dig(endpoint, ['watchEndpoint']))) return 'watch';
  return 'unknown';
}

/**
 * Real ids of the Shorts that a document lists as ordinary video rows, in page order. A search page
 * can hold no Shorts shelf at all and still list mostly Shorts this way (seen live 2026-12-23, signed
 * out). They stay in the browser.
 */
export function rowShortIdsIn(root: unknown, limit = 24): string[] {
  const ids: string[] = [];
  for (const key of VIDEO_ROWS) {
    for (const renderer of findAll(root, key, limit * 6)) {
      const id = dig(renderer, ['videoId']);
      if (rowTarget(renderer) !== 'reel' || typeof id !== 'string' || !VIDEO_ID_SHAPE.test(id)) continue;
      if (!ids.includes(id) && ids.length < limit) ids.push(id);
    }
  }
  return ids;
}

/**
 * Real ids of ordinary videos in a document (the neighbours of the Shorts). They stay in the
 * browser. A row that opens the Shorts player is a Short listed as a video, and is left out.
 */
export function longIdsIn(root: unknown, limit = 12): string[] {
  const ids: string[] = [];
  const push = (id: unknown): void => {
    if (typeof id === 'string' && VIDEO_ID_SHAPE.test(id) && !ids.includes(id) && ids.length < limit)
      ids.push(id);
  };
  for (const key of VIDEO_ROWS) {
    for (const renderer of findAll(root, key, limit * 6))
      if (rowTarget(renderer) !== 'reel') push(dig(renderer, ['videoId']));
  }
  for (const lockup of findAll(root, 'lockupViewModel', limit * 4)) {
    if (dig(lockup, ['contentType']) === 'LOCKUP_CONTENT_TYPE_VIDEO') push(dig(lockup, ['contentId']));
  }
  return ids;
}

export interface VideoRowsShape {
  /** Rows per renderer type and target, for example `videoRenderer reel`. */
  readonly rows: Record<string, number>;
  /** `lockupViewModel` items per content type. */
  readonly lockupTypes: Record<string, number>;
}

/** How a page lists videos that are not in a Shorts shelf: some of them are Shorts all the same. */
export function describeVideoRows(root: unknown): VideoRowsShape {
  const rows: Record<string, number> = {};
  for (const key of VIDEO_ROWS) {
    for (const renderer of findAll(root, key, 400)) {
      const name = `${key} ${rowTarget(renderer)}`;
      rows[name] = (rows[name] ?? 0) + 1;
    }
  }
  const lockupTypes: Record<string, number> = {};
  for (const lockup of findAll(root, 'lockupViewModel', 400)) {
    const raw = dig(lockup, ['contentType']);
    const type = typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(raw) ? raw : 'other';
    lockupTypes[type] = (lockupTypes[type] ?? 0) + 1;
  }
  return { rows, lockupTypes };
}

export interface PlayerShape {
  readonly present: boolean;
  readonly jsonChars: number;
  readonly status: string | null;
  readonly lengthSeconds: 'string' | 'number' | 'missing';
  readonly shortsEligible: boolean | 'missing';
  readonly formats: number;
  readonly formatsWithSize: number;
  readonly adaptiveFormats: number;
  readonly adaptiveFormatsWithSize: number;
  readonly firstFormatPortrait: boolean | null;
  readonly firstAdaptivePortrait: boolean | null;
  readonly adPlacements: number;
  readonly playerAds: number;
  readonly adSlots: number;
  readonly adFields: AdFieldsShape;
  readonly topLevelKeys: string[];
}

/**
 * The three fields with which a player response announces advertisements. An ad blocker leaves its
 * mark here: the fields are still named, but they hold nothing, or a script has put itself in their
 * place. Without this a run that saw no ad cannot say whether there was none to see.
 */
export interface AdFieldsShape {
  /** How many of the three fields the response names. */
  readonly named: number;
  /** How many of them are lists, as YouTube sends them. */
  readonly lists: number;
  /** How many are lists with something in them: an ad was announced. */
  readonly filled: number;
  /** How many are read through a function instead of holding a value: a script replaced them. */
  readonly replaced: number;
}

const AD_FIELDS = ['adPlacements', 'playerAds', 'adSlots'] as const;

export function describeAdFields(raw: unknown): AdFieldsShape {
  const shape = { named: 0, lists: 0, filled: 0, replaced: 0 };
  if (!isObj(raw)) return shape;
  for (const field of AD_FIELDS) {
    const descriptor = Object.getOwnPropertyDescriptor(raw, field);
    if (descriptor === undefined) continue;
    shape.named += 1;
    if (descriptor.get !== undefined || descriptor.set !== undefined) {
      shape.replaced += 1;
      continue;
    }
    if (!Array.isArray(descriptor.value)) continue;
    shape.lists += 1;
    if (descriptor.value.length > 0) shape.filled += 1;
  }
  return shape;
}

const portrait = (format: unknown): boolean | null => {
  const width = dig(format, ['width']);
  const height = dig(format, ['height']);
  return typeof width === 'number' && typeof height === 'number' ? height > width : null;
};
const sized = (list: unknown): unknown[] =>
  Array.isArray(list) ? list.filter((format) => portrait(format) !== null) : [];
const count = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

/** What the classifier can and cannot read in a player response. Counts, booleans and listed constants only. */
export function describePlayerResponse(raw: unknown): PlayerShape {
  const length = dig(raw, ['videoDetails', 'lengthSeconds']);
  const eligible = dig(raw, ['microformat', 'playerMicroformatRenderer', 'isShortsEligible']);
  const formats = dig(raw, ['streamingData', 'formats']);
  const adaptive = dig(raw, ['streamingData', 'adaptiveFormats']);
  return {
    present: isObj(raw),
    jsonChars: jsonLength(raw),
    status: keepEnum('status', dig(raw, ['playabilityStatus', 'status'])) ?? null,
    lengthSeconds: typeof length === 'string' ? 'string' : typeof length === 'number' ? 'number' : 'missing',
    shortsEligible: typeof eligible === 'boolean' ? eligible : 'missing',
    formats: count(formats),
    formatsWithSize: sized(formats).length,
    adaptiveFormats: count(adaptive),
    adaptiveFormatsWithSize: sized(adaptive).length,
    firstFormatPortrait: sized(formats).length > 0 ? portrait(sized(formats)[0]) : null,
    firstAdaptivePortrait: sized(adaptive).length > 0 ? portrait(sized(adaptive)[0]) : null,
    adPlacements: count(dig(raw, ['adPlacements'])),
    playerAds: count(dig(raw, ['playerAds'])),
    adSlots: count(dig(raw, ['adSlots'])),
    adFields: describeAdFields(raw),
    topLevelKeys: isObj(raw) ? safeKeys(Object.keys(raw)) : [],
  };
}

/** The key names of an object, two levels deep, for a payload whose shape has to be confirmed. */
export function keyTree(raw: unknown, depth = 2): Record<string, unknown> | string {
  if (Array.isArray(raw)) return `array(${raw.length})`;
  if (!isObj(raw)) return raw === null ? 'null' : typeof raw;
  const out: Record<string, unknown> = {};
  for (const [name, child] of Object.entries(raw).slice(0, 60)) {
    const key = safeKey(name);
    out[key] =
      depth > 1
        ? keyTree(child, depth - 1)
        : Array.isArray(child)
          ? `array(${child.length})`
          : isObj(child)
            ? 'object'
            : child === null
              ? 'null'
              : typeof child;
  }
  return out;
}
