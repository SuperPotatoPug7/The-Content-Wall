/**
 * The fixture file format. Every fixture is a JSON file with a header and the sanitised data:
 *
 *   { "_fixture": { kind, page, captureDate, session, sanitizerVersion }, "data": ... }
 *
 * The header is required by CLAUDE.md section 4: capture date, logged in or logged out, and the
 * sanitiser version.
 */
import { sanitizeDom, type DomNode } from './dom.ts';
import { createContext, sanitize, type CaptureKind, type Json, type SanitizeContext } from './sanitize.ts';
import { SANITIZER_VERSION } from './synth.ts';

export type FixtureKind = CaptureKind | 'dom';
export const FIXTURE_KINDS: readonly FixtureKind[] = ['initial-data', 'player-response', 'nav-detail', 'dom'];

export type Session = 'logged-out' | 'logged-in';
export const SESSIONS: readonly Session[] = ['logged-out', 'logged-in'];

export interface FixtureHeader {
  kind: FixtureKind;
  /** Which page or event the capture came from, for example `home` or `watch-short`. */
  page: string;
  /** Day of the capture, `YYYY-MM-DD`. */
  captureDate: string;
  session: Session;
  sanitizerVersion: string;
}

export interface FixtureFile {
  _fixture: FixtureHeader;
  data: Json | DomNode;
}

export const PAGE_LABEL = /^[a-z][a-z0-9-]{0,40}$/;
export const FIXTURE_NAME = /^[a-z][a-z0-9-]{0,40}(?:\.[a-z][a-z0-9-]{0,40}){0,3}$/;
export const CAPTURE_DATE = /^20[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])$/;
export const VERSION = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;

/** Sanitises `raw` as `kind`. Used for captures and, unchanged, to re-check data that claims to be sanitised. */
export function sanitizeAs(
  kind: FixtureKind,
  raw: unknown,
  ctx: SanitizeContext = createContext(),
): Json | DomNode | undefined {
  return kind === 'dom' ? sanitizeDom(raw, ctx) : sanitize(kind, raw, ctx);
}

export function makeFixture(
  header: Omit<FixtureHeader, 'sanitizerVersion'>,
  raw: unknown,
  ctx: SanitizeContext = createContext(),
): FixtureFile | undefined {
  const data = sanitizeAs(header.kind, raw, ctx);
  if (data === undefined) return undefined;
  return { _fixture: { ...header, sanitizerVersion: SANITIZER_VERSION }, data };
}

export const serializeFixture = (fixture: FixtureFile): string => `${JSON.stringify(fixture, null, 2)}\n`;
