/**
 * The fixture check behind `npm run check:fixtures` and the CI gate.
 *
 * A fixture passes only if all of these hold:
 *   1. it has a valid header;
 *   2. it is a fixed point of the sanitiser: sanitising it again changes nothing, so it holds no key
 *      and no value that the sanitiser could not have written;
 *   3. every string and number in it is a known synthetic value or a listed constant;
 *   4. it contains no forbidden key and matches no forbidden pattern (forbidden.ts).
 *
 * Problems are reported as a place and a rule. The offending value is never printed, because CI
 * logs of a public repository are public too.
 */
import { DOM_CLASSES, DOM_IDS, DOM_TAGS } from './dom.ts';
import {
  CAPTURE_DATE,
  FIXTURE_KINDS,
  PAGE_LABEL,
  sanitizeAs,
  SESSIONS,
  VERSION,
  type FixtureKind,
} from './fixture.ts';
import { findForbiddenKeys, FIXTURE_PATTERNS, scanText } from './forbidden.ts';
import { ENUM_GRAMMAR, GRAMMAR, SYNTH_DURATIONS, SYNTH_SIZES } from './synth.ts';

export interface Problem {
  /** A JSON path, or `line N` for a pattern match. */
  readonly where: string;
  readonly rule: string;
}

export const MAX_FIXTURE_BYTES = 512 * 1024;

const isObj = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Path of the first place where two JSON values differ, or undefined when they are equal. */
export function firstDifference(a: unknown, b: unknown, path = '$'): string | undefined {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return path;
    if (a.length !== b.length) return `${path}.length`;
    for (let i = 0; i < a.length; i += 1) {
      const inner = firstDifference(a[i], b[i], `${path}[${i}]`);
      if (inner !== undefined) return inner;
    }
    return undefined;
  }
  if (isObj(a) || isObj(b)) {
    if (!isObj(a) || !isObj(b)) return path;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (!Object.hasOwn(a, key) || !Object.hasOwn(b, key)) return `${path}.${key}`;
      const inner = firstDifference(a[key], b[key], `${path}.${key}`);
      if (inner !== undefined) return inner;
    }
    return undefined;
  }
  return Object.is(a, b) ? undefined : path;
}

/** `lengthSeconds` is a string in YouTube's data, so a synthetic duration can be one too. */
const DURATION_STRING = new RegExp(`^(?:${SYNTH_DURATIONS.join('|')})$`);
const STRING_GRAMMARS: readonly RegExp[] = [
  ...Object.values(GRAMMAR),
  ...Object.values(ENUM_GRAMMAR),
  DURATION_STRING,
];
const SYNTH_NUMBERS: ReadonlySet<number> = new Set([
  ...SYNTH_DURATIONS,
  ...Object.values(SYNTH_SIZES).flatMap((byOrientation) => Object.values(byOrientation).flat()),
]);

function isKnownString(kind: FixtureKind, value: string): boolean {
  if (kind === 'dom') {
    return (
      value === '' ||
      DOM_TAGS.has(value) ||
      DOM_IDS.has(value) ||
      GRAMMAR.path.test(value) ||
      value.split(' ').every((token) => DOM_CLASSES.has(token))
    );
  }
  return STRING_GRAMMARS.some((grammar) => grammar.test(value));
}

function checkValues(kind: FixtureKind, value: unknown, path: string, problems: Problem[]): void {
  if (Array.isArray(value)) {
    value.forEach((element, index) => checkValues(kind, element, `${path}[${index}]`, problems));
  } else if (isObj(value)) {
    for (const [key, child] of Object.entries(value)) checkValues(kind, child, `${path}.${key}`, problems);
  } else if (typeof value === 'string') {
    if (!isKnownString(kind, value)) problems.push({ where: path, rule: 'string-is-not-synthetic' });
  } else if (typeof value === 'number') {
    if (kind === 'dom' || !SYNTH_NUMBERS.has(value))
      problems.push({ where: path, rule: 'number-is-not-synthetic' });
  } else if (typeof value !== 'boolean') {
    problems.push({ where: path, rule: 'unexpected-value-type' });
  }
}

function checkHeader(header: unknown, problems: Problem[]): FixtureKind | undefined {
  if (!isObj(header)) {
    problems.push({ where: '$._fixture', rule: 'header-missing' });
    return undefined;
  }
  const allowed = ['kind', 'page', 'captureDate', 'session', 'sanitizerVersion'];
  for (const key of Object.keys(header)) {
    if (!allowed.includes(key)) problems.push({ where: `$._fixture.${key}`, rule: 'header-unknown-field' });
  }
  const kind = FIXTURE_KINDS.find((candidate) => candidate === header.kind);
  if (kind === undefined) problems.push({ where: '$._fixture.kind', rule: 'header-kind-invalid' });
  if (typeof header.page !== 'string' || !PAGE_LABEL.test(header.page)) {
    problems.push({ where: '$._fixture.page', rule: 'header-page-invalid' });
  }
  if (typeof header.captureDate !== 'string' || !CAPTURE_DATE.test(header.captureDate)) {
    problems.push({ where: '$._fixture.captureDate', rule: 'header-capture-date-invalid' });
  }
  if (!SESSIONS.some((session) => session === header.session)) {
    problems.push({ where: '$._fixture.session', rule: 'header-session-invalid' });
  }
  if (typeof header.sanitizerVersion !== 'string' || !VERSION.test(header.sanitizerVersion)) {
    problems.push({ where: '$._fixture.sanitizerVersion', rule: 'header-sanitizer-version-invalid' });
  }
  return kind;
}

/** Checks the text of one fixture file. An empty result means the fixture may be committed. */
export function checkFixtureText(text: string): Problem[] {
  const problems: Problem[] = [];
  if (new TextEncoder().encode(text).length > MAX_FIXTURE_BYTES) {
    problems.push({ where: '$', rule: 'fixture-too-large' });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [...problems, { where: '$', rule: 'not-json' }];
  }
  if (!isObj(parsed)) return [...problems, { where: '$', rule: 'not-a-fixture-object' }];
  for (const key of Object.keys(parsed)) {
    if (key !== '_fixture' && key !== 'data')
      problems.push({ where: `$.${key}`, rule: 'unknown-top-level-field' });
  }

  const kind = checkHeader(parsed._fixture, problems);
  if (!Object.hasOwn(parsed, 'data')) {
    problems.push({ where: '$.data', rule: 'data-missing' });
  } else if (kind !== undefined) {
    const again = sanitizeAs(kind, parsed.data);
    const difference = firstDifference(parsed.data, again, '$.data');
    if (difference !== undefined)
      problems.push({ where: difference, rule: 'not-a-fixed-point-of-the-sanitiser' });
    checkValues(kind, parsed.data, '$.data', problems);
  }

  for (const where of findForbiddenKeys(parsed.data, '$.data'))
    problems.push({ where, rule: 'forbidden-key' });
  for (const hit of scanText(text, FIXTURE_PATTERNS))
    problems.push({ where: `line ${hit.line}`, rule: `forbidden-pattern:${hit.rule}` });
  return problems;
}
