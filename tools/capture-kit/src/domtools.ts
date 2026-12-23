/**
 * DOM helpers for the capture kit's isolated-world script.
 *
 * Two kinds of output leave these functions. A raw DOM tree, which goes straight into
 * `sanitizeDom` and nowhere else. And element descriptions for shape reports, built only from
 * element names and from id, class and attribute NAMES that look like code; never from text, link
 * targets, labels or attribute values.
 */
import type { RawStrings } from './guard.ts';

export interface RawDomNode {
  tag: string;
  attrs: Record<string, string>;
  children: RawDomNode[];
}

const TAG = /^[a-z][a-z0-9-]{0,63}$/;
const IDENT = /^[a-z][A-Za-z0-9_-]{0,48}$/;
const ATTRIBUTE = /^[a-z][a-z0-9_-]{0,30}$/;
/** Attributes whose names say nothing about structure. */
const DULL_ATTRIBUTES = new Set([
  'class',
  'id',
  'style',
  'href',
  'title',
  'src',
  'alt',
  'role',
  'tabindex',
  'dir',
  'lang',
  'target',
  'rel',
]);

/**
 * The part of the tree under `root` that leads to the `kept` elements, as a raw tree. Text nodes are
 * never read. The result is for `sanitizeDom` only.
 */
export function rawSkeleton(root: Element, kept: readonly Element[]): RawDomNode | undefined {
  const onPath = new Set<Element>();
  for (const element of kept) {
    if (!root.contains(element)) continue;
    for (let current: Element | null = element; current !== null; current = current.parentElement) {
      onPath.add(current);
      if (current === root) break;
    }
  }
  if (!onPath.has(root)) return undefined;
  const build = (element: Element): RawDomNode => {
    const attrs: Record<string, string> = {};
    for (const name of element.getAttributeNames()) attrs[name] = element.getAttribute(name) ?? '';
    const children = [...element.children].filter((child) => onPath.has(child)).map(build);
    return { tag: element.localName, attrs, children };
  };
  return build(root);
}

/** `tag#id[flag][flag]`, with only code-shaped names. Classes are added for the element itself when asked. */
export function describeElement(element: Element, withClasses = false): string {
  const tag = TAG.test(element.localName) ? element.localName : '?';
  const id = IDENT.test(element.id) ? `#${element.id}` : '';
  const classes = withClasses
    ? [...element.classList]
        .filter((name) => IDENT.test(name) && name !== 'style-scope')
        .slice(0, 6)
        .map((name) => `.${name}`)
        .join('')
    : '';
  const flags = element
    .getAttributeNames()
    .filter(
      (name) =>
        ATTRIBUTE.test(name) &&
        !DULL_ATTRIBUTES.has(name) &&
        !name.startsWith('aria-') &&
        !name.startsWith('data-'),
    )
    .slice(0, 6)
    .map((name) => `[${name}]`)
    .join('');
  return `${tag}${id}${classes}${flags}`;
}

export function hrefShape(element: Element): string {
  const href = element.getAttribute('href');
  if (href === null) return 'none';
  if (/^\/shorts\/?$/.test(href)) return '/shorts/';
  if (/^\/shorts\/[A-Za-z0-9_-]{11}$/.test(href)) return '/shorts/{id}';
  if (href.startsWith('/shorts')) return '/shorts...';
  if (/^\/watch\?v=[A-Za-z0-9_-]{11}/.test(href)) return '/watch?v={id}';
  if (/youtube\.com\/shorts/.test(href)) return 'absolute /shorts';
  return 'other';
}

export interface AnchorChain {
  /** The link and its ancestors, innermost first. */
  chain: string;
  href: string;
  count: number;
}

/** Where the links matching `selector` sit in the page: one line per distinct ancestor chain. */
export function anchorChains(
  scope: ParentNode,
  selector: string,
  depth = 12,
  maxAnchors = 400,
): AnchorChain[] {
  const counts = new Map<string, AnchorChain>();
  let anchors: Element[];
  try {
    anchors = [...scope.querySelectorAll(selector)].slice(0, maxAnchors);
  } catch {
    return [];
  }
  for (const anchor of anchors) {
    const parts = [describeElement(anchor, true)];
    let current = anchor.parentElement;
    for (
      let i = 0;
      i < depth && current !== null && current.localName !== 'body' && current.localName !== 'ytd-app';
      i += 1
    ) {
      parts.push(describeElement(current));
      current = current.parentElement;
    }
    const chain = parts.join(' < ');
    const href = hrefShape(anchor);
    const key = `${href} ${chain}`;
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { chain, href, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 24);
}

/** The distinct custom elements under `root`, by name. */
export function customElementsIn(root: ParentNode, max = 60): string[] {
  const names = new Set<string>();
  for (const element of root.querySelectorAll('*')) {
    if (element.localName.includes('-') && TAG.test(element.localName)) names.add(element.localName);
    if (names.size >= max) break;
  }
  return [...names].sort();
}

/** Feeds the page's readable strings to the export guard: text, and the attributes a person would recognise. */
export function recordPageStrings(scope: ParentNode, into: RawStrings, maxElements = 15_000): void {
  let visited = 0;
  for (const element of scope.querySelectorAll('*')) {
    visited += 1;
    if (visited > maxElements) break;
    for (const name of ['href', 'title', 'aria-label', 'alt', 'src'])
      into.addString(element.getAttribute(name));
    for (const node of element.childNodes)
      if (node.nodeType === Node.TEXT_NODE) into.addString(node.nodeValue);
  }
}

export const isDisplayed = (element: Element): boolean => element.getClientRects().length > 0;

/** Displayed, and not pushed out of the window sideways the way a closed drawer is. */
export function isOnScreen(element: Element): boolean {
  if (element.getClientRects().length === 0) return false;
  const box = element.getBoundingClientRect();
  return box.right > 0 && box.left < window.innerWidth;
}
