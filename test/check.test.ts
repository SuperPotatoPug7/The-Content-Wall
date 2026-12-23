import { describe, expect, it } from 'vitest';
import { checkFixtureText, firstDifference } from '../tools/sanitizer/check.ts';
import { makeFixture, serializeFixture, type FixtureFile } from '../tools/sanitizer/fixture.ts';
import { FIXTURE_PATTERNS, REPO_PATTERNS, scanText } from '../tools/sanitizer/forbidden.ts';
import { SANITIZER_VERSION } from '../tools/sanitizer/synth.ts';
import {
  PLANTED,
  rawHomeInitialData,
  rawId,
  rawNavFinish,
  rawPlayerResponse,
} from './helpers/raw-samples.ts';

const header = {
  kind: 'initial-data',
  page: 'home',
  captureDate: '2026-12-22',
  session: 'logged-out',
} as const;
const home = (): FixtureFile => makeFixture(header, rawHomeInitialData({ shelves: [3, 2] })) as FixtureFile;
const rules = (fixture: unknown): string[] =>
  checkFixtureText(JSON.stringify(fixture, null, 2)).map((problem) => problem.rule);

/** A deep copy that a test may break in one place. */
const tampered = (edit: (fixture: any) => void): unknown => {
  const copy = structuredClone(home());
  edit(copy);
  return copy;
};
const firstLockup = (fixture: any): any =>
  fixture.data.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer
    .contents[3].richSectionRenderer.content.richShelfRenderer.contents[0].richItemRenderer.content
    .shortsLockupViewModel;

describe('checkFixtureText', () => {
  it('passes fixtures written by the sanitiser, of every kind', () => {
    expect(checkFixtureText(serializeFixture(home()))).toEqual([]);
    const player = makeFixture(
      { ...header, kind: 'player-response', page: 'watch-short' },
      rawPlayerResponse(),
    );
    const nav = makeFixture(
      { ...header, kind: 'nav-detail', page: 'nav-finish-watch', session: 'logged-in' },
      rawNavFinish('watch'),
    );
    const dom = makeFixture(
      { ...header, kind: 'dom', page: 'home-shelf' },
      {
        tag: 'ytd-rich-shelf-renderer',
        attrs: { 'is-shorts': '' },
        children: [{ tag: 'a', attrs: { class: 'reel-item-endpoint', href: `/shorts/${rawId(1)}` } }],
      },
    );
    for (const fixture of [player, nav, dom])
      expect(checkFixtureText(serializeFixture(fixture as FixtureFile))).toEqual([]);
    expect(home()._fixture.sanitizerVersion).toBe(SANITIZER_VERSION);
  });

  it('requires a complete header', () => {
    expect(rules({ data: home().data })).toContain('header-missing');
    expect(rules(tampered((f) => delete f._fixture.captureDate))).toContain('header-capture-date-invalid');
    expect(rules(tampered((f) => (f._fixture.captureDate = '22 December 2026')))).toContain(
      'header-capture-date-invalid',
    );
    expect(rules(tampered((f) => (f._fixture.session = 'incognito')))).toContain('header-session-invalid');
    expect(rules(tampered((f) => (f._fixture.sanitizerVersion = 'latest')))).toContain(
      'header-sanitizer-version-invalid',
    );
    expect(rules(tampered((f) => (f._fixture.kind = 'raw')))).toContain('header-kind-invalid');
    expect(rules(tampered((f) => (f._fixture.capturedBy = 'someone')))).toContain('header-unknown-field');
    expect(rules(tampered((f) => (f.extra = 1)))).toContain('unknown-top-level-field');
  });

  it('fails on a key the sanitiser would not have written', () => {
    const result = rules(tampered((f) => (firstLockup(f).menuOnTapA11yLabel = 'More actions')));
    expect(result).toContain('not-a-fixed-point-of-the-sanitiser');
    expect(result).toContain('string-is-not-synthetic');
  });

  it('fails on a value that is not synthetic', () => {
    expect(
      rules(tampered((f) => (firstLockup(f).overlayMetadata.primaryText.content = 'A real title'))),
    ).toEqual(expect.arrayContaining(['not-a-fixed-point-of-the-sanitiser', 'string-is-not-synthetic']));
    expect(
      rules(
        tampered((f) => (firstLockup(f).thumbnailViewModel.thumbnailViewModel.image.sources[0].width = 1080)),
      ),
    ).toEqual(expect.arrayContaining(['not-a-fixed-point-of-the-sanitiser', 'number-is-not-synthetic']));
    expect(rules(tampered((f) => (firstLockup(f).overlayMetadata.primaryText.content = null)))).toContain(
      'unexpected-value-type',
    );
  });

  it('fails on an id that is not synthetic, wherever it sits', () => {
    const real = rawId(1);
    for (const edit of [
      (f: any) => (firstLockup(f).onTap.innertubeCommand.reelWatchEndpoint.videoId = real),
      (f: any) => (firstLockup(f).entityId = `shorts-shelf-item-${real}`),
      (f: any) =>
        (firstLockup(f).thumbnailViewModel.thumbnailViewModel.image.sources[0].url =
          `https://i.ytimg.com/vi/${real}/cw-synthetic.jpg`),
    ]) {
      const result = rules(tampered(edit));
      expect(result).toContain('not-a-fixed-point-of-the-sanitiser');
      expect(result).toContain('forbidden-pattern:non-synthetic-id');
    }
  });

  it('fails on forbidden keys even where the allowlist is not looking', () => {
    for (const key of [
      'visitorData',
      'trackingParams',
      'clickTrackingParams',
      'channelId',
      'email',
      'signatureCipher',
      'TITLE',
    ]) {
      expect(rules(tampered((f) => (firstLockup(f)[key] = 'x')))).toContain('forbidden-key');
    }
  });

  it('fails on forbidden patterns', () => {
    const expectRule = (value: string, rule: string): void => {
      expect(rules(tampered((f) => (firstLockup(f).accessibilityText = value)))).toContain(
        `forbidden-pattern:${rule}`,
      );
    };
    expectRule(PLANTED.email, 'email-address');
    expectRule(PLANTED.apiKey, 'google-api-key');
    expectRule([8, 8, 4, 4].join('.'), 'ip-address');
    expectRule(PLANTED.mediaUrl, 'signed-media-url');
    expectRule(PLANTED.avatarUrl, 'avatar-or-media-host');
    expectRule(PLANTED.handle, 'channel-handle');
    expectRule(PLANTED.trackingParams, 'opaque-token');
    expectRule(
      `https://i.ytimg.com/vi/CW-syn_001x/cw-synthetic.jpg?sqp=abc&rs=def`,
      'signed-or-tracking-parameter',
    );
    expectRule(['UC', 'a'.repeat(21), 'Q'].join(''), 'real-channel-id');
  });

  it('fails on text that is not JSON and on oversized files', () => {
    expect(checkFixtureText('<html>').map((problem) => problem.rule)).toEqual(['not-json']);
    expect(checkFixtureText('[]').map((problem) => problem.rule)).toEqual(['not-a-fixture-object']);
    const big = serializeFixture(home()) + ' '.repeat(600 * 1024);
    expect(checkFixtureText(big).map((problem) => problem.rule)).toContain('fixture-too-large');
  });

  it('never prints the offending value', () => {
    const problems = checkFixtureText(
      JSON.stringify(tampered((f) => (firstLockup(f).accessibilityText = PLANTED.email))),
    );
    expect(JSON.stringify(problems)).not.toContain(PLANTED.email);
  });
});

describe('scanText', () => {
  const hits = (text: string, patterns = REPO_PATTERNS): string[] =>
    scanText(text, patterns).map((hit) => hit.rule);

  it('finds each high-signal pattern', () => {
    expect(hits(`key=${PLANTED.apiKey}`)).toEqual(['google-api-key']);
    expect(hits(['ya29', 'a0AbCdEfGhIjKlMnOpQrStUv'].join('.'))).toEqual(['oauth-access-token']);
    expect(hits(['SAPISIDHASH', ' 1700000000_', 'ab12'.repeat(10)].join(''))).toEqual(['sapisid-hash']);
    expect(
      hits(['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJjYW5hcnkifQ', 'c2lnbmF0dXJlLWNhbmFyeQ'].join('.')),
    ).toEqual(['json-web-token']);
    expect(hits(`"visitorData": "${PLANTED.visitorData}"`)).toEqual(['visitor-data-value']);
    expect(hits(PLANTED.mediaUrl)).toEqual(['signed-media-url']);
    expect(hits(`contact ${PLANTED.email} today`)).toEqual(['email-address']);
    expect(hits(`client ${[8, 8, 8, 8].join('.')} connected`)).toEqual(['ip-address']);
  });

  it('accepts the addresses this repository legitimately contains', () => {
    expect(hits('Co-Authored-By: Claude <noreply@anthropic.com>')).toEqual([]);
    expect(hits('12345+someone@users.noreply.github.com')).toEqual([]);
    expect(hits('MAP www.youtube.com 127.0.0.1, bind 0.0.0.0, docs 203.0.113.77')).toEqual([]);
    expect(hits('Chromium 159.0.7630.3 and package@1.2.3')).toEqual([]);
  });

  it('accepts only ids that cannot be real in YouTube positions', () => {
    const couldBeReal = ['abcdefghij', 'k'].join(''); // ends in a character real ids end in
    expect(hits(`https://www.youtube.com/watch?v=${couldBeReal}`)).toEqual(['real-video-id']);
    expect(hits(`https://youtu.be/${couldBeReal}`)).toEqual(['real-video-id']);
    expect(hits(`{ "videoId": "${couldBeReal}" }`)).toEqual(['real-video-id']);
    expect(hits(`https://i.ytimg.com/vi/${couldBeReal}/hq720.jpg`)).toEqual(['real-video-id']);
    expect(
      hits('https://www.youtube.com/watch?v=CW-syn_001x and /shorts/<id> and youtube.com/shorts/RAW-vid_01Z'),
    ).toEqual([]);
    expect(hits("videoId: 'CW-syn_00ax'")).toEqual([]);
  });

  it('reports the line and never the match', () => {
    const [hit] = scanText(`first line\nsecond ${PLANTED.email}\n`, FIXTURE_PATTERNS);
    expect(hit).toEqual({ rule: 'email-address', line: 2 });
  });
});

describe('firstDifference', () => {
  it('returns the path of the first difference, or undefined', () => {
    expect(firstDifference({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBeUndefined();
    expect(firstDifference({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] })).toBe('$.a[1].b');
    expect(firstDifference({ a: 1, extra: true }, { a: 1 })).toBe('$.extra');
    expect(firstDifference([1, 2], [1])).toBe('$.length');
    expect(firstDifference({ a: {} }, { a: [] })).toBe('$.a');
  });
});
