/**
 * The export guard: the last check before anything leaves the page.
 *
 * The sanitiser is built so that it cannot copy a value. This guard does not rely on that. It takes
 * the strings that were actually on the page (titles, names, ids, URLs, tokens) and refuses the
 * export if any of them, or any forbidden pattern, shows up in it. A refusal names the rule that
 * fired and never the value.
 */
import { FIXTURE_PATTERNS, scanText } from '../../sanitizer/forbidden.ts';
import { ENUM_GRAMMAR } from '../../sanitizer/synth.ts';

const MIN_LENGTH = 8;
const MAX_LENGTH = 400;
const MAX_STRINGS = 60_000;

/** Strings that are YouTube's code, not content: constants, identifiers, element names, plain numbers, app routes. */
const CODE_LIKE: readonly RegExp[] = [
  /^[A-Z][A-Z0-9_]*$/,
  /^[a-z]+(?:[A-Z][a-z0-9]*)*$/,
  /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+$/,
  /^[0-9.,:\s]+$/,
  /^(?:\/|\/shorts\/?|\/feed\/subscriptions|\/results)$/,
  ...Object.values(ENUM_GRAMMAR),
];

export const isContentString = (value: string): boolean =>
  value.length >= MIN_LENGTH &&
  value.length <= MAX_LENGTH &&
  !CODE_LIKE.some((pattern) => pattern.test(value));

/** The content strings seen on a page. They are only ever compared against an export, never stored or sent. */
export class RawStrings {
  readonly #strings = new Set<string>();

  get size(): number {
    return this.#strings.size;
  }

  addString(value: unknown): void {
    if (typeof value !== 'string' || this.#strings.size >= MAX_STRINGS) return;
    const trimmed = value.trim();
    if (isContentString(trimmed)) this.#strings.add(trimmed);
  }

  /** Every string value inside a JSON-like document. */
  addDocument(root: unknown): void {
    const stack: unknown[] = [root];
    let visited = 0;
    while (stack.length > 0 && this.#strings.size < MAX_STRINGS && visited < 2_000_000) {
      const current = stack.pop();
      visited += 1;
      if (typeof current === 'string') this.addString(current);
      else if (Array.isArray(current)) for (const element of current) stack.push(element);
      else if (typeof current === 'object' && current !== null)
        for (const value of Object.values(current)) stack.push(value);
    }
  }

  /** How many of the recorded strings occur in `text`. */
  countIn(text: string): number {
    let leaks = 0;
    for (const raw of this.#strings) if (text.includes(raw)) leaks += 1;
    return leaks;
  }
}

function exportedText(exported: unknown): string {
  const parts: string[] = [];
  const stack: unknown[] = [exported];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') parts.push(current);
    else if (Array.isArray(current)) for (const element of current) stack.push(element);
    else if (typeof current === 'object' && current !== null) {
      for (const [key, value] of Object.entries(current)) {
        parts.push(key);
        stack.push(value);
      }
    }
  }
  return parts.join('\n');
}

export interface GuardVerdict {
  readonly ok: boolean;
  /** Rule names with counts, for example `page-string x2`. Never a value. */
  readonly reasons: string[];
}

/**
 * Decides whether `exported` may leave the page.
 * @param raw     content strings seen on the page
 * @param realIds ids of real videos handled during the run
 */
export function guardExport(
  exported: unknown,
  raw: RawStrings | null,
  realIds: Iterable<string> = [],
): GuardVerdict {
  const reasons: string[] = [];
  const text = exportedText(exported);

  const byRule = new Map<string, number>();
  for (const hit of scanText(JSON.stringify(exported) ?? '', FIXTURE_PATTERNS))
    byRule.set(hit.rule, (byRule.get(hit.rule) ?? 0) + 1);
  for (const [rule, count] of byRule) reasons.push(`forbidden-pattern:${rule} x${count}`);

  let ids = 0;
  for (const id of realIds) if (id.length >= MIN_LENGTH && text.includes(id)) ids += 1;
  if (ids > 0) reasons.push(`real-video-id x${ids}`);

  const leaks = raw?.countIn(text) ?? 0;
  if (leaks > 0) reasons.push(`page-string x${leaks}`);

  return { ok: reasons.length === 0, reasons };
}

/** Returns the value when the guard passes, and a marker saying which rule refused it otherwise. */
export function guarded<T>(
  exported: T,
  raw: RawStrings | null,
  realIds: Iterable<string> = [],
): T | { refusedByGuard: string[] } {
  const verdict = guardExport(exported, raw, realIds);
  return verdict.ok ? exported : { refusedByGuard: verdict.reasons };
}
