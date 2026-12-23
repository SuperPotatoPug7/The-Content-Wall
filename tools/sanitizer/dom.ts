/**
 * DOM skeletons: the sanitised form of a piece of YouTube's page structure.
 *
 * A skeleton keeps what a selector can match and nothing a person could read: element names, a
 * short list of ids, classes and flag attributes, and Shorts or watch links rewritten with synthetic
 * ids. Text, images, labels, titles and every other attribute are dropped. An element whose name is
 * not on the list is kept as `cw-unknown`, so the depth of the tree survives and its name does not.
 */
import type { SanitizeContext } from './sanitize.ts';
import { synthPath } from './synth.ts';

export interface DomNode {
  tag: string;
  attrs?: Record<string, string>;
  children?: DomNode[];
}

export const UNKNOWN_TAG = 'cw-unknown';

export const DOM_TAGS: ReadonlySet<string> = new Set([
  UNKNOWN_TAG,
  'a',
  'div',
  'video',
  // app shell and guide
  'ytd-app',
  'ytd-page-manager',
  'ytd-masthead',
  'ytd-topbar-logo-renderer',
  'tp-yt-app-drawer',
  'ytd-guide-renderer',
  'ytd-guide-section-renderer',
  'ytd-guide-entry-renderer',
  'ytd-guide-collapsible-section-entry-renderer',
  'ytd-mini-guide-renderer',
  'ytd-mini-guide-entry-renderer',
  // browse pages
  'ytd-browse',
  'ytd-two-column-browse-results-renderer',
  'ytd-rich-grid-renderer',
  'ytd-rich-section-renderer',
  'ytd-rich-shelf-renderer',
  'ytd-rich-item-renderer',
  'ytd-section-list-renderer',
  'ytd-item-section-renderer',
  'ytd-shelf-renderer',
  'ytd-reel-shelf-renderer',
  'yt-horizontal-list-renderer',
  'grid-shelf-view-model',
  // items
  'ytm-shorts-lockup-view-model',
  'ytm-shorts-lockup-view-model-v2',
  'yt-lockup-view-model',
  'ytd-rich-grid-media',
  'ytd-video-renderer',
  'ytd-compact-video-renderer',
  // watch page
  'ytd-watch-flexy',
  'ytd-watch-grid',
  'ytd-watch-next-secondary-results-renderer',
  'ytd-player',
]);

export const DOM_IDS: ReadonlySet<string> = new Set([
  'content',
  'contents',
  'items',
  'endpoint',
  'guide',
  'guide-content',
  'guide-inner-content',
  'sections',
  'logo',
  'page-manager',
  'primary',
  'primary-inner',
  'secondary',
  'secondary-inner',
  'columns',
  'related',
  'player',
  'player-container',
  'movie_player',
  'dismissible',
  'contents-container',
  'rich-shelf-header',
]);

export const DOM_CLASSES: ReadonlySet<string> = new Set([
  'reel-item-endpoint',
  'yt-simple-endpoint',
  'shortsLockupViewModelHost',
  'shortsLockupViewModelHostEndpoint',
  'html5-video-player',
  'html5-video-container',
  'html5-main-video',
  'video-stream',
  'ad-showing',
  'ad-interrupting',
]);

/** Flag attributes. Kept with an empty value: only their presence is recorded. */
export const DOM_FLAGS: ReadonlySet<string> = new Set([
  'is-shorts',
  'is-slim-media',
  'is-two-columns_',
  'hidden',
  'opened',
  'expanded',
  'guide-persistent-and-visible',
  'mini-guide-visible',
]);

const MAX_DEPTH = 40;
const MAX_CHILDREN = 40;

const isObj = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function attributes(raw: unknown, ctx: SanitizeContext): Record<string, string> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, string> = {};
  if (typeof raw.id === 'string' && DOM_IDS.has(raw.id)) out.id = raw.id;
  if (typeof raw.class === 'string') {
    const kept = raw.class.split(/\s+/).filter((token) => DOM_CLASSES.has(token));
    if (kept.length > 0) out.class = [...new Set(kept)].join(' ');
  }
  const href = synthPath(raw.href, ctx.ids);
  if (href !== undefined) out.href = href;
  for (const flag of DOM_FLAGS) {
    if (Object.hasOwn(raw, flag) && typeof raw[flag] === 'string') out[flag] = '';
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeDom(raw: unknown, ctx: SanitizeContext, depth = 0): DomNode | undefined {
  if (!isObj(raw) || typeof raw.tag !== 'string' || depth > MAX_DEPTH) return undefined;
  const node: DomNode = { tag: DOM_TAGS.has(raw.tag) ? raw.tag : UNKNOWN_TAG };
  const attrs = attributes(raw.attrs, ctx);
  if (attrs !== undefined) node.attrs = attrs;
  if (Array.isArray(raw.children)) {
    const children: DomNode[] = [];
    for (const child of raw.children.slice(0, MAX_CHILDREN)) {
      const kept = sanitizeDom(child, ctx, depth + 1);
      if (kept !== undefined) children.push(kept);
    }
    if (children.length > 0) node.children = children;
  }
  return node;
}
