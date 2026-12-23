import { describe, expect, it } from 'vitest';
import { createContext, sanitize } from '../tools/sanitizer/sanitize.ts';
import { distribution, pool } from '../tools/capture-kit/src/bench.ts';
import {
  guarded,
  guardedParts,
  guardExport,
  isContentString,
  isRefusal,
  RawStrings,
  standsAlone,
} from '../tools/capture-kit/src/guard.ts';
import { adNote, adSummary, closeReport, emptyReport } from '../tools/capture-kit/src/report.ts';
import {
  describeAdFields,
  describeLengthFields,
  describePlayerResponse,
  describeShortsData,
  describeVideoRows,
  keyChains,
  keyTree,
  longIdsIn,
  rowShortIdsIn,
  safeKey,
  shortIdsIn,
} from '../tools/capture-kit/src/shape.ts';
import { urlShape } from '../tools/capture-kit/src/urlshape.ts';
import {
  CANARY,
  PLANTED,
  plantedValues,
  rawHomeInitialData,
  rawId,
  rawNavFinish,
  rawPlayerResponse,
  rawSearchData,
  rawWatchNextData,
} from './helpers/raw-samples.ts';

const leaks = (value: unknown): string[] => {
  const text = JSON.stringify(value);
  return plantedValues().filter((planted) => text.includes(planted));
};

describe('export guard', () => {
  it('tells content from code', () => {
    for (const code of [
      'YOUTUBE_SHORTS_BRAND_24',
      'richShelfRenderer',
      'ytd-rich-item-renderer',
      '12:34',
      '/shorts/',
      'WEB_PAGE_TYPE_WATCH',
    ])
      expect(isContentString(code)).toBe(false);
    for (const content of [`${CANARY} title 3`, 'A day in the mountains', rawId(1), PLANTED.email])
      expect(isContentString(content)).toBe(true);
    expect(isContentString('short')).toBe(false);
  });

  it('passes a sanitised capture of the page it came from', () => {
    const raw = rawHomeInitialData();
    const seen = new RawStrings();
    seen.addDocument(raw);
    expect(seen.size).toBeGreaterThan(50);
    const exported = {
      fixture: sanitize('initial-data', raw, createContext()),
      shape: describeShortsData(raw),
    };
    expect(guardExport(exported, seen, shortIdsIn(raw))).toEqual({ ok: true, reasons: [] });
  });

  it('refuses an export that carries a string from the page, and names the rule only', () => {
    const raw = rawHomeInitialData();
    const seen = new RawStrings();
    seen.addDocument(raw);
    const verdict = guardExport({ note: `seen: ${CANARY} title 3` }, seen);
    expect(verdict.ok).toBe(false);
    expect(verdict.reasons).toEqual(['page-string x1']);
    expect(JSON.stringify(verdict)).not.toContain(CANARY);
  });

  it('counts a page string only where it stands as a piece of its own', () => {
    const seen = new RawStrings();
    for (const text of ['Contents', 'Vertical', 'Cooking with Sam', '(Official Video)']) seen.addString(text);
    // An ordinary word from the page inside one of YouTube's field names is not a leak.
    const shape = {
      chain: 'contents.primaryContents.sectionListRenderer.contents[]',
      keys: ['enableVerticalExpansion', 'primaryContents'],
    };
    expect(guardExport(shape, seen)).toEqual({ ok: true, reasons: [] });
    // The same words as a value of their own, as a key, or as a part of a longer text, are.
    expect(guardExport({ value: 'Contents' }, seen).reasons).toEqual(['page-string x1']);
    expect(guardExport({ Vertical: 1 }, seen).reasons).toEqual(['page-string x1']);
    expect(guardExport({ value: 'see: Vertical, and more' }, seen).reasons).toEqual(['page-string x1']);
    expect(guardExport({ value: 'https://example.test/Cooking with Sam/x.jpg' }, seen).ok).toBe(false);
    expect(guardExport({ value: 'title(Official Video)' }, seen).ok).toBe(false);
  });

  it('finds the edges of a piece of text', () => {
    expect(standsAlone('primaryContents', 'Contents')).toBe(false);
    expect(standsAlone('Contents2', 'Contents')).toBe(false);
    expect(standsAlone('a Contents.', 'Contents')).toBe(true);
    expect(standsAlone('primaryContents, Contents', 'Contents')).toBe(true);
    // A letter of another script is an edge: better one refusal too many than one too few.
    expect(standsAlone('日本Contents語', 'Contents')).toBe(true);
    expect(standsAlone('anything', '')).toBe(false);
  });

  it('is not tripped by a real view count that looks like a synthetic one', () => {
    const raw = rawHomeInitialData({ shelves: [12] });
    const seen = new RawStrings();
    seen.addDocument(raw);
    for (const text of ['12K views', '1K views', '2.6M views', 'Synthetic title 3']) seen.addString(text);
    const fixture = sanitize('initial-data', raw, createContext());
    expect(guardExport(fixture, seen, shortIdsIn(raw))).toEqual({ ok: true, reasons: [] });
  });

  it('refuses a real id, even as a key', () => {
    const id = rawId(4);
    expect(guardExport({ ids: [id] }, null, [id]).reasons).toEqual(['real-video-id x1']);
    expect(guardExport({ [id]: true }, null, [id]).reasons).toEqual(['real-video-id x1']);
    expect(guardExport({ ids: ['CW-syn_001x'] }, null, [id]).ok).toBe(true);
  });

  it('refuses forbidden patterns without any page strings to compare', () => {
    const verdict = guardExport({ a: PLANTED.email, b: PLANTED.apiKey, c: PLANTED.avatarUrl }, null);
    expect(verdict.ok).toBe(false);
    expect(verdict.reasons.join(' ')).toMatch(/forbidden-pattern:email-address x1/);
    expect(verdict.reasons.join(' ')).toMatch(/forbidden-pattern:google-api-key x1/);
    expect(leaks(verdict)).toEqual([]);
  });

  it('replaces a refused export with the reasons', () => {
    expect(guarded({ fine: 'richShelfRenderer' }, null)).toEqual({ fine: 'richShelfRenderer' });
    const refused = guarded({ bad: PLANTED.email }, null);
    expect(refused).toHaveProperty('refusedByGuard');
    expect(leaks(refused)).toEqual([]);
  });

  it('guards the parts of an export one by one: a refusal costs only the part that caused it', () => {
    const raw = rawHomeInitialData();
    const seen = new RawStrings();
    seen.addDocument(raw);
    const fixture = sanitize('initial-data', raw, createContext());
    const clean = guardedParts({ fixture, shape: describeShortsData(raw), count: 3 }, seen, shortIdsIn(raw));
    expect(clean).toEqual({ fixture, shape: describeShortsData(raw), count: 3 });

    const parts = guardedParts(
      { fixture, shape: { note: `seen: ${CANARY} title 3` }, ids: [rawId(2)], [PLANTED.email]: 1 },
      seen,
      shortIdsIn(raw),
    );
    expect(parts.fixture).toEqual(fixture);
    expect(parts.shape).toEqual({ refusedByGuard: ['page-string x1'] });
    // A real id is caught twice over: as an id of the run, and as a string that was on the page.
    expect(parts.ids).toEqual({ refusedByGuard: ['real-video-id x1', 'page-string x1'] });
    // A part is refused for its name as well as for its value.
    expect(isRefusal(parts[PLANTED.email])).toBe(true);
    expect(isRefusal(parts.fixture)).toBe(false);
    expect(JSON.stringify(Object.values(parts))).not.toContain(CANARY);
    expect(JSON.stringify(Object.values(parts))).not.toMatch(/RAW-vid/);
  });
});

describe('shape reports', () => {
  it('describe the Shorts data of a page without any value from it', () => {
    const shape = describeShortsData(rawHomeInitialData({ shelves: [9, 9] }));
    expect(shape.lockups).toBe(18);
    expect(shape.uniqueIds).toBe(18);
    expect(shape.chains[0]?.count).toBe(18);
    expect(shape.chains[0]?.chain).toMatch(
      /richShelfRenderer\.contents\[\]\.richItemRenderer\.content\.shortsLockupViewModel$/,
    );
    expect(shape.shelves.filter((shelf) => shelf.iconType === 'YOUTUBE_SHORTS_BRAND_24')).toHaveLength(2);
    expect(shape.lockupFields).toMatchObject({
      id: 18,
      title: 18,
      views: 18,
      thumbnailNested: 18,
      thumbnailFlat: 0,
    });
    expect(shape.lockupKeys).toContain('menuOnTapA11yLabel');
    expect(shape.durationLikeKeys).toEqual([]);
    expect(leaks(shape)).toEqual([]);
    expect(JSON.stringify(shape)).not.toMatch(/RAW-vid/);
  });

  it('notice a duration inside a lockup, should YouTube ever add one', () => {
    const data = rawWatchNextData() as any;
    const lockup =
      data.contents.twoColumnWatchNextResults.secondaryResults.secondaryResults.results[2].reelShelfRenderer
        .items[0].shortsLockupViewModel;
    lockup.overlayMetadata.lengthText = { content: '0:21' };
    expect(describeShortsData(data).durationLikeKeys).toEqual(['overlayMetadata.lengthText']);
  });

  it('compare a duration-like field of the items with the lengths that were looked up', () => {
    const data = rawSearchData({ shelves: [5, 5] });
    expect(describeShortsData(data).durationLikeKeys).toEqual(['inlinePlayerData.maxPlaybackLengthSec']);
    // Four of the ten items were looked up. Two are as long as the field says, one is shorter, one longer.
    const lengths = { [rawId(1)]: 30, [rawId(2)]: 30, [rawId(3)]: 12, [rawId(4)]: 58, [rawId(99)]: 30 };
    const fields = describeLengthFields(data, lengths);
    expect(fields).toEqual([
      {
        key: 'inlinePlayerData.maxPlaybackLengthSec',
        lockups: 10,
        readable: 10,
        distinct: 1,
        compared: 4,
        equal: 2,
        withinOneSecond: 2,
        notShorter: 3,
      },
    ]);
    expect(leaks(fields)).toEqual([]);
    expect(JSON.stringify(fields)).not.toMatch(/RAW-vid/);
  });

  it('read a length written as a clock text, and say when a field cannot be read', () => {
    const data = rawWatchNextData() as any;
    const items =
      data.contents.twoColumnWatchNextResults.secondaryResults.secondaryResults.results[2].reelShelfRenderer
        .items;
    items[0].shortsLockupViewModel.overlayMetadata.lengthText = { content: '0:21' };
    items[1].shortsLockupViewModel.overlayMetadata.lengthText = { content: '1:02:03' };
    items[2].shortsLockupViewModel.overlayMetadata.lengthText = { content: `${CANARY} soon` };
    const ids = shortIdsIn(data);
    const lengths = { [ids[0] as string]: 21, [ids[1] as string]: 3723, [ids[2] as string]: 40 };
    expect(describeLengthFields(data, lengths)).toEqual([
      {
        key: 'overlayMetadata.lengthText',
        lockups: 3,
        readable: 2,
        distinct: 2,
        compared: 2,
        equal: 2,
        withinOneSecond: 2,
        notShorter: 2,
      },
    ]);
    expect(describeLengthFields(rawHomeInitialData(), {})).toEqual([]);
  });

  it('describe a player response', () => {
    const shape = describePlayerResponse(rawPlayerResponse({ id: 2, ads: true, vertical: true }));
    expect(shape).toMatchObject({
      present: true,
      status: 'OK',
      lengthSeconds: 'string',
      shortsEligible: true,
      firstFormatPortrait: true,
      adPlacements: 1,
      playerAds: 1,
    });
    expect(leaks(shape)).toEqual([]);
    expect(describePlayerResponse(null).present).toBe(false);
  });

  it('list the ids that stay private, in page order', () => {
    const home = rawHomeInitialData({ shelves: [3] });
    expect(shortIdsIn(home)).toEqual([1, 2, 3].map(rawId));
    expect(longIdsIn(home).slice(0, 3)).toEqual([60, 61, 62].map(rawId));
    expect(longIdsIn(rawWatchNextData())).toEqual([80, 81, 82].map(rawId));
  });

  it('tell a Short that is listed as a video row from an ordinary video', () => {
    const search = rawSearchData();
    expect(shortIdsIn(search)).toEqual(Array.from({ length: 15 }, (_, i) => rawId(i + 1)));
    // Rows 55 to 57 open the Shorts player: they are not ordinary videos, whatever their renderer says.
    expect(longIdsIn(search)).toEqual([60, 62, 63, 64, 65, 66].map(rawId));
    const rows = describeVideoRows(search);
    expect(rows.rows).toEqual({ 'videoRenderer watch': 6, 'videoRenderer reel': 3 });
    expect(leaks(rows)).toEqual([]);
    expect(describeVideoRows(rawWatchNextData()).rows).toEqual({ 'compactVideoRenderer watch': 3 });
    expect(rowShortIdsIn(search)).toEqual([55, 56, 57].map(rawId));
    expect(rowShortIdsIn(rawWatchNextData())).toEqual([]);
  });

  it('find the Shorts of a search page that has no Shorts shelf', () => {
    const search = rawSearchData({ shelves: [], videos: [60, 62], shortRows: [1, 2, 3, 4] });
    expect(shortIdsIn(search)).toEqual([]);
    expect(rowShortIdsIn(search)).toEqual([1, 2, 3, 4].map(rawId));
    expect(rowShortIdsIn(search, 2)).toEqual([1, 2].map(rawId));
    expect(longIdsIn(search)).toEqual([60, 62].map(rawId));
    expect(describeVideoRows(search).rows).toEqual({ 'videoRenderer reel': 4, 'videoRenderer watch': 2 });
  });

  it('say what became of the ad fields of a player response', () => {
    const none = { named: 0, lists: 0, filled: 0, replaced: 0 };
    expect(describeAdFields(rawPlayerResponse({ ads: true }))).toEqual({
      ...none,
      named: 2,
      lists: 2,
      filled: 2,
    });
    expect(describeAdFields(rawPlayerResponse())).toEqual(none);
    expect(describeAdFields(null)).toEqual(none);
    // Emptied: the fields are still named, and hold nothing.
    const emptied = {
      ...rawPlayerResponse({ ads: true }),
      adPlacements: [],
      playerAds: undefined,
      adSlots: [],
    };
    expect(describeAdFields(emptied)).toEqual({ ...none, named: 3, lists: 2 });
    // Replaced: a blocker's script answers for each field, also where the response named none.
    const replaced = rawPlayerResponse();
    for (const field of ['adPlacements', 'playerAds', 'adSlots'])
      Object.defineProperty(replaced, field, { configurable: true, get: () => undefined });
    expect(Object.keys(replaced)).not.toContain('adPlacements');
    expect(describeAdFields(replaced)).toEqual({ ...none, named: 3, replaced: 3 });
    const shape = describePlayerResponse(replaced);
    expect(shape.adFields.replaced).toBe(3);
    expect(shape.adPlacements).toBe(0);
  });

  it('hide keys that could be ids', () => {
    expect(safeKey('richShelfRenderer')).toBe('richShelfRenderer');
    expect(safeKey('menuOnTapA11yLabel')).toBe('menuOnTapA11yLabel');
    expect(safeKey('html5PlaybackOnesieConfig')).toBe('html5PlaybackOnesieConfig');
    expect(safeKey('aB3dE6gH9jK')).toBe('?'); // eleven characters with digits: the shape of a video id
    expect(safeKey(rawId(1))).toBe('?');
    expect(safeKey('a1b2c3d4e5f6g7')).toBe('?');
    expect(safeKey('UPPER')).toBe('?');
    expect(safeKey('with space')).toBe('?');
    expect(keyChains({ [rawId(1)]: { target: 1 } }, 'target')).toEqual([{ chain: '?.target', count: 1 }]);
  });

  it('show the key names of a navigation payload two levels deep', () => {
    const tree = keyTree(rawNavFinish('watch'), 2) as Record<string, unknown>;
    expect(Object.keys(tree).sort()).toEqual([
      'endpoint',
      'fromHistory',
      'navigationDoneMs',
      'pageType',
      'response',
    ]);
    expect(tree.response).toMatchObject({ playerResponse: 'object', response: 'object', url: 'string' });
    expect(leaks(tree)).toEqual([]);
  });
});

describe('the end of a report', () => {
  const adFields = (named: number, filled: number, replaced = 0): unknown => ({ named, filled, replaced });
  const played = { playing: true, contentPlaying: true, adSeen: false };
  const reportWith = (session: 'logged-in' | 'logged-out', spikes: Record<string, unknown>) => {
    const report = emptyReport('owner');
    report.run.session = session;
    report.spikes = spikes;
    return report;
  };

  it('counts the videos, the ads and the ad fields over all steps', () => {
    const summary = adSummary({
      spikes: {
        home: { pageData: { present: true } },
        'watch-short': { playback: played, player: { adFields: adFields(0, 0) } },
        'inapp-long': {
          playback: played,
          timeline: { adSeen: false, navs: [{ shape: { player: { adFields: adFields(2, 2) } } }, {}] },
        },
        'inapp-back': { playback: null },
        'cold-long': {
          playback: { ...played, adSeen: true },
          timeline: { adSeen: true, navs: [] },
          player: { adFields: adFields(3, 0, 3) },
        },
        'ad-summary': { videos: 99 },
      },
    });
    expect(summary).toEqual({
      videos: 3,
      withAd: 1,
      playerData: 3,
      adFieldsNamed: 2,
      adFieldsFilled: 1,
      adFieldsReplaced: 1,
    });
  });

  it('says in one line why a signed-out run saw no ad', () => {
    const base = {
      videos: 4,
      withAd: 0,
      playerData: 4,
      adFieldsNamed: 0,
      adFieldsFilled: 0,
      adFieldsReplaced: 0,
    };
    expect(adNote(base)).toBe('no advertisement played in 4 video(s), and the page data announced none');
    expect(adNote({ ...base, adFieldsNamed: 2, adFieldsFilled: 2 })).toBe(
      'no advertisement played in 4 video(s), although the page data announced one',
    );
    expect(adNote({ ...base, adFieldsNamed: 2, adFieldsFilled: 1 })).toMatch(
      /emptied or replaced.*ad blocker/,
    );
    expect(adNote({ ...base, adFieldsNamed: 3, adFieldsReplaced: 3 })).toMatch(
      /emptied or replaced.*ad blocker/,
    );
    expect(adNote({ ...base, withAd: 1 })).toBeNull();
    expect(adNote({ ...base, videos: 0 })).toBeNull();
    for (const line of [adNote(base), adNote({ ...base, adFieldsNamed: 3, adFieldsReplaced: 3 })])
      expect((line ?? '').length).toBeLessThanOrEqual(240);
  });

  it('closes a report with the summary, and with the note only where nobody is signed in', () => {
    const spikes = (): Record<string, unknown> => ({
      'cold-long': { playback: played, player: { adFields: adFields(3, 0, 3) } },
    });
    const signedOut = reportWith('logged-out', spikes());
    closeReport(signedOut);
    closeReport(signedOut); // both endings of a run may write: the note is not doubled
    expect(signedOut.run.completed).toBe(true);
    expect(signedOut.errors).toHaveLength(1);
    expect(signedOut.errors[0]).toMatch(/^no advertisement played in 1 video/);
    expect(signedOut.spikes['ad-summary']).toMatchObject({ videos: 1, withAd: 0, adFieldsReplaced: 1 });
    expect(guardExport(signedOut, null)).toEqual({ ok: true, reasons: [] });

    const signedIn = reportWith('logged-in', spikes());
    closeReport(signedIn);
    expect(signedIn.errors).toEqual([]);
    expect(signedIn.spikes['ad-summary']).toMatchObject({ videos: 1, withAd: 0 });
  });
});

describe('URL shapes', () => {
  const id = rawId(1);
  it('keep the host, the kind of path and the parameter names', () => {
    expect(urlShape(`https://www.youtube.com/shorts/${id}`)).toBe('www.youtube.com/shorts/{id}');
    expect(urlShape(`https://youtube.com/shorts/${id}/?si=${CANARY}&t=5`)).toBe(
      'youtube.com/shorts/{id}?si&t',
    );
    expect(urlShape(`https://www.youtube.com/watch?v=${id}&cw_src=shorts`)).toBe(
      'www.youtube.com/watch?v&cw_src',
    );
    expect(urlShape('https://www.youtube.com/shorts/')).toBe('www.youtube.com/shorts');
    expect(urlShape(`https://www.youtube.com/shorts/${id}/extra`)).toBe('www.youtube.com/shorts/...');
    expect(urlShape('https://www.youtube.com/')).toBe('www.youtube.com/');
    expect(urlShape(`https://www.youtube.com/${PLANTED.handle}/videos`)).toBe('www.youtube.com/other');
    expect(urlShape(`https://consent.example/${CANARY}?Weird-Name=1`)).toBe('other-host/other??');
    expect(urlShape(`http://m.youtube.com/watch?v=${id}`)).toBe('http://m.youtube.com/watch?v');
    expect(urlShape('chrome-extension://abcdef/panel.html')).toBe('chrome-extension:...');
    expect(urlShape('not a url')).toBe('unparseable');
  });

  it('never carry an id or a value', () => {
    const shapes = [
      `https://www.youtube.com/shorts/${id}?si=${CANARY}`,
      `https://www.youtube.com/watch?v=${id}`,
    ].map(urlShape);
    expect(JSON.stringify(shapes)).not.toMatch(/RAW-vid|CANARY/);
  });
});

describe('benchmark helpers', () => {
  it('run work with a concurrency limit and keep the order of results', async () => {
    let running = 0;
    let peak = 0;
    const { results } = await pool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return n * 2;
    });
    expect(results).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBe(3);
  });

  it('summarise timings and ignore missing ones', () => {
    expect(distribution([30, null, 10, 20, 40])).toEqual({ n: 4, min: 10, p50: 30, p90: 40, max: 40 });
    expect(distribution([])).toEqual({ n: 0, min: null, p50: null, p90: null, max: null });
  });
});
