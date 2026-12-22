/**
 * The denylist: keys and patterns that must never appear in a fixture, and a shorter list that must
 * never appear anywhere in the repository (CLAUDE.md section 4).
 *
 * It is written independently of the allowlist in sanitize.ts on purpose. The allowlist decides what
 * a fixture may contain; this file is the second opinion that still fails the build if the allowlist
 * is ever widened by mistake. Fix a failure in the sanitiser or the fixture, never by editing a rule
 * out of this file.
 */
import { SYNTH_VIDEO_ID } from './synth.ts';

/** Compared case-insensitively against every key of a fixture. */
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(
  [
    // session, device and tracking identifiers
    'visitorData',
    'visitorId',
    'trackingParams',
    'clickTrackingParams',
    'loggingContext',
    'loggingDirectives',
    'responseContext',
    'serviceTrackingParams',
    'playbackTracking',
    'attestation',
    'botguardData',
    'clientScreenNonce',
    'cpn',
    'sessionId',
    'sessionIndex',
    'sessionToken',
    'deviceExperimentId',
    'rolloutToken',
    'remoteHost',
    'userAgent',
    'clickTracking',
    'adSignalsInfo',
    'ustreamerConfig',
    'sequenceParams',
    'playerParams',
    'params',
    'continuation',
    'continuationCommand',
    'token',
    // authentication
    'authorization',
    'cookie',
    'sapisid',
    'apiKey',
    'innertubeApiKey',
    'idToken',
    'accessToken',
    'datasyncId',
    'delegatedSessionId',
    'userSessionId',
    'obfuscatedGaiaId',
    'gaiaId',
    // accounts, people and channels
    'email',
    'accountName',
    'accountByline',
    'channelHandle',
    'channelId',
    'externalChannelId',
    'ownerProfileUrl',
    'ownerChannelName',
    'canonicalBaseUrl',
    'author',
    'avatar',
    'shortDescription',
    'description',
    'keywords',
    'viewCount',
    'title',
    // signed and expiring media URLs
    'signatureCipher',
    'cipher',
    'serverAbrStreamingUrl',
    'hlsManifestUrl',
    'dashManifestUrl',
    'baseUrl',
  ].map((key) => key.toLowerCase()),
);

export interface ForbiddenPattern {
  readonly name: string;
  readonly pattern: RegExp;
  /** Returns true when a match is harmless after all. Receives the regular expression match. */
  readonly allow?: (match: RegExpExecArray) => boolean;
}

/** The last character of a real video id is always one of these (see synth.ts). */
const REAL_ID_LAST_CHAR = /[AEIMQUYcgkosw048]$/;
const couldBeRealId = (id: string): boolean => REAL_ID_LAST_CHAR.test(id);

const ALLOWED_EMAILS =
  /^(?:noreply@anthropic\.com|git@github\.com|[A-Za-z0-9+._-]+@users\.noreply\.github\.com)$/;
const ALLOWED_IPV4 = /^(?:127\.0\.0\.1|0\.0\.0\.0|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/;

/** High-signal patterns. Checked in fixtures and in every tracked text file of the repository. */
export const REPO_PATTERNS: readonly ForbiddenPattern[] = [
  { name: 'google-api-key', pattern: /AIza[0-9A-Za-z_-]{35}/g },
  { name: 'oauth-access-token', pattern: /ya29\.[0-9A-Za-z_-]{20,}/g },
  { name: 'sapisid-hash', pattern: /SAPISID(?:1P|3P)?HASH\s+[0-9]+_[0-9a-f]{20,}/g },
  { name: 'json-web-token', pattern: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: 'visitor-data-value', pattern: /visitor_?data["']?\s*[:=]\s*["'][A-Za-z0-9%_-]{16,}/gi },
  { name: 'signed-media-url', pattern: /googlevideo\.com\/videoplayback/g },
  {
    name: 'email-address',
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
    allow: (match) => ALLOWED_EMAILS.test(match[0]),
  },
  {
    name: 'ip-address',
    pattern:
      /(?<![0-9.])(?:(?:25[0-5]|2[0-4][0-9]|1?[0-9]{1,2})\.){3}(?:25[0-5]|2[0-4][0-9]|1?[0-9]{1,2})(?![0-9.])/g,
    allow: (match) => ALLOWED_IPV4.test(match[0]),
  },
  {
    // An id in a YouTube position must be provably unreal: synthetic, or ending in a character no real id ends in.
    name: 'real-video-id',
    pattern:
      /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|v\/)|youtu\.be\/|ytimg\.com\/vi(?:_webp)?\/|["']?videoId["']?\s*[:=]\s*["'])([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/g,
    allow: (match) => !couldBeRealId(match[1] ?? ''),
  },
  {
    name: 'real-channel-id',
    pattern: /(?<![A-Za-z0-9_-])UC[0-9A-Za-z_-]{21}[AQgw](?![A-Za-z0-9_-])/g,
  },
];

const hasAllCharacterClasses = (text: string): boolean =>
  /[a-z]/.test(text) && /[A-Z]/.test(text) && /[0-9]/.test(text);

/** Stricter patterns that only make sense inside a fixture, where every value is short and synthetic. */
export const FIXTURE_PATTERNS: readonly ForbiddenPattern[] = [
  ...REPO_PATTERNS,
  { name: 'channel-handle', pattern: /(?:^|[\s"'/(])@[A-Za-z0-9._-]{3,30}/g },
  {
    name: 'avatar-or-media-host',
    pattern: /(?:ggpht\.com|googleusercontent\.com|googlevideo\.com|doubleclick\.net)/g,
  },
  {
    name: 'signed-or-tracking-parameter',
    pattern:
      /[?&](?:sig|signature|lsig|expire|sparams|sqp|rs|ei|si|pp|key|token|session_token|pot|feature|list|t)=/g,
  },
  {
    name: 'opaque-token',
    pattern: /[A-Za-z0-9_%-]{32,}/g,
    allow: (match) => !hasAllCharacterClasses(match[0]),
  },
  {
    name: 'non-synthetic-id',
    pattern: /(?:\/vi\/|v=|\/shorts\/|-item-|"videoId"\s*:\s*")([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/g,
    allow: (match) => SYNTH_VIDEO_ID.test(match[1] ?? ''),
  },
];

export interface PatternHit {
  readonly rule: string;
  /** Line number, 1-based. The matched text is deliberately not reported: CI logs are public. */
  readonly line: number;
}

export function scanText(text: string, patterns: readonly ForbiddenPattern[]): PatternHit[] {
  const hits: PatternHit[] = [];
  for (const { name, pattern, allow } of patterns) {
    const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    for (let match = re.exec(text); match !== null; match = re.exec(text)) {
      if (match[0].length === 0) re.lastIndex += 1;
      if (allow?.(match)) continue;
      hits.push({ rule: name, line: text.slice(0, match.index).split('\n').length });
    }
  }
  return hits;
}

/** Every forbidden key found in a parsed JSON document, with the path to it. */
export function findForbiddenKeys(value: unknown, path = '$'): string[] {
  if (Array.isArray(value))
    return value.flatMap((element, index) => findForbiddenKeys(element, `${path}[${index}]`));
  if (typeof value !== 'object' || value === null) return [];
  const found: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    const here = `${path}.${key}`;
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) found.push(here);
    found.push(...findForbiddenKeys(child, here));
  }
  return found;
}
