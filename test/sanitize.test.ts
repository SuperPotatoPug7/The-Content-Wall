import { describe, expect, it } from 'vitest';
import { createContext, sanitize, STRUCT, STUBS, type Json } from '../tools/sanitizer/sanitize.ts';
import {
  GRAMMAR,
  SYNTH_DURATIONS,
  SYNTH_VIDEO_ID,
  synthDuration,
  SynthIds,
  synthPath,
  synthVideoId,
  VIDEO_ID_SHAPE,
} from '../tools/sanitizer/synth.ts';
import { findAll } from '../src/shared/parse/findAll.ts';
import {
  CANARY,
  plantedValues,
  rawEmptyHomeData,
  rawHomeInitialData,
  rawId,
  rawNavFinish,
  rawNavStart,
  rawPlayerResponse,
  rawSearchData,
  rawWatchNextData,
} from './helpers/raw-samples.ts';

/** No planted value and no raw id may appear anywhere in the serialised output. */
function expectClean(output: unknown): void {
  const text = JSON.stringify(output);
  for (const planted of plantedValues()) expect(text).not.toContain(planted);
  expect(text).not.toMatch(/RAW-vid_/);
}

const lockups = (data: unknown): Record<string, any>[] =>
  findAll(data, 'shortsLockupViewModel') as Record<string, any>[];

describe('synthetic values', () => {
  it('gives ids the real shape and an ending no real id has', () => {
    for (const ordinal of [1, 2, 35, 36, 1295, 46655]) {
      const id = synthVideoId(ordinal);
      expect(id).toMatch(VIDEO_ID_SHAPE);
      expect(id).toMatch(SYNTH_VIDEO_ID);
      expect('AEIMQUYcgkosw048').not.toContain(id.at(-1));
    }
    expect(() => synthVideoId(0)).toThrow();
    expect(() => synthVideoId(46656)).toThrow();
  });

  it('maps the same real id to the same synthetic id, in order of first use', () => {
    const ids = new SynthIds();
    expect(ids.video(rawId(7))).toBe('CW-syn_001x');
    expect(ids.video(rawId(3))).toBe('CW-syn_002x');
    expect(ids.video(rawId(7))).toBe('CW-syn_001x');
  });

  it('replaces a duration by the representative of its range, and is stable on its own output', () => {
    expect(synthDuration(5)).toBe(9);
    expect(synthDuration(29)).toBe(21);
    expect(synthDuration(30)).toBe(38);
    expect(synthDuration(60)).toBe(52);
    expect(synthDuration(61)).toBe(95);
    expect(synthDuration(180)).toBe(170);
    expect(synthDuration(181)).toBe(420);
    expect(synthDuration(7200)).toBe(1260);
    for (const representative of SYNTH_DURATIONS) expect(synthDuration(representative)).toBe(representative);
    // The ranges never move a duration across the 30 s cooldown or the 180 s Shorts limit.
    for (let seconds = 0; seconds <= 700; seconds += 1) {
      expect(synthDuration(seconds) >= 30).toBe(seconds >= 30);
      expect(synthDuration(seconds) <= 180).toBe(seconds <= 180);
    }
  });

  it('rebuilds known routes and drops everything else', () => {
    const ids = new SynthIds();
    const id = rawId(1);
    expect(synthPath(`/watch?v=${id}&pp=${CANARY}&t=5`, ids)).toBe('/watch?v=CW-syn_001x');
    expect(synthPath(`/watch?v=${id}&cw_src=wall&si=${CANARY}`, ids)).toBe(
      '/watch?v=CW-syn_001x&cw_src=wall',
    );
    expect(synthPath(`https://www.youtube.com/shorts/${id}?feature=share`, ids)).toBe('/shorts/CW-syn_001x');
    expect(synthPath('/', ids)).toBe('/');
    expect(synthPath('/shorts/', ids)).toBe('/shorts/');
    expect(synthPath('/feed/subscriptions', ids)).toBe('/feed/subscriptions');
    expect(synthPath('/results?search_query=canary', ids)).toBe('/results');
    for (const dropped of [
      `/@${CANARY}`,
      `/channel/UC${CANARY}`,
      '/feed/history',
      '/watch',
      '/watch?v=short',
      `https://example.com/watch?v=${id}`,
      42,
      null,
    ]) {
      expect(synthPath(dropped, ids)).toBeUndefined();
    }
  });
});

describe('sanitize: home page data', () => {
  const raw = rawHomeInitialData({ shelves: [9, 9] });
  const out = sanitize('initial-data', raw);

  it('keeps both Shorts shelves with their items, in page order', () => {
    const shelves = (findAll(out, 'richShelfRenderer') as Record<string, any>[]).filter(
      (shelf) => shelf.icon?.iconType === 'YOUTUBE_SHORTS_BRAND_24',
    );
    expect(shelves).toHaveLength(2);
    expect(shelves.map((shelf) => lockups(shelf).length)).toEqual([9, 9]);
    const ids = lockups(out).map((lockup) => lockup.onTap.innertubeCommand.reelWatchEndpoint.videoId);
    expect(ids).toEqual(Array.from({ length: 18 }, (_, i) => synthVideoId(i + 1)));
  });

  it('rebuilds every item from synthetic values only', () => {
    const [first] = lockups(out);
    expect(first).toEqual({
      entityId: 'shorts-shelf-item-CW-syn_001x',
      accessibilityText: 'synthetic title 1, 1K synthetic views - play Short',
      onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'CW-syn_001x' } } },
      overlayMetadata: {
        primaryText: { content: 'synthetic title 1' },
        secondaryText: { content: '1K synthetic views' },
      },
      thumbnailViewModel: {
        thumbnailViewModel: {
          image: {
            sources: [
              { url: 'https://i.ytimg.com/vi/CW-syn_001x/cw-synthetic.jpg', width: 405, height: 720 },
            ],
          },
        },
      },
    });
    for (const lockup of lockups(out)) {
      expect(lockup.accessibilityText).toMatch(GRAMMAR.accessibilityText);
      expect(lockup.entityId).toMatch(GRAMMAR.entityId);
    }
  });

  it('keeps neighbours as empty stubs and drops the rest of the page', () => {
    const grid = (out as any).contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content
      .richGridRenderer.contents;
    expect(grid[0]).toEqual({ richItemRenderer: { content: { videoRenderer: {} } } });
    expect(grid.at(-1)).toEqual({ continuationItemRenderer: {} });
    // The ordinary shelf keeps its items as stubs and has no Shorts icon.
    expect(grid.at(-2)).toEqual({
      richSectionRenderer: {
        content: {
          richShelfRenderer: {
            contents: [
              { richItemRenderer: { content: { videoRenderer: {} } } },
              { richItemRenderer: { content: { videoRenderer: {} } } },
            ],
          },
        },
      },
    });
    expect(Object.keys(out as object)).toEqual(['contents']);
  });

  it('lets no planted value through', () => {
    expectClean(out);
  });

  it('is a fixed point: sanitising the output again changes nothing', () => {
    expect(sanitize('initial-data', out)).toEqual(out);
  });

  it('handles the older flat thumbnail shape and a non-English label', () => {
    const [lockup] = lockups(
      sanitize('initial-data', rawHomeInitialData({ shelves: [1], thumbnail: 'flat', english: false })),
    );
    expect(lockup?.thumbnail).toEqual({
      sources: [{ url: 'https://i.ytimg.com/vi/CW-syn_001x/cw-synthetic.jpg', width: 405, height: 720 }],
    });
    expect(lockup?.thumbnailViewModel).toBeUndefined();
    expect(lockup?.accessibilityText).toBe('synthetic accessibility text 1');
  });
});

describe('sanitize: search page data', () => {
  const raw = rawSearchData({ shelves: [5, 5, 5] });
  const out = sanitize('initial-data', raw);

  it('keeps the Shorts shelves with their items, and the rows around them as empty stubs', () => {
    const shelves = findAll(out, 'gridShelfViewModel') as Record<string, any>[];
    expect(shelves.map((shelf) => lockups(shelf).length)).toEqual([5, 5, 5]);
    // Nothing of a shelf but its items survives: no header, no buttons, no layout settings.
    for (const shelf of shelves) expect(Object.keys(shelf)).toEqual(['contents']);
    const rows = findAll(out, 'videoRenderer');
    expect(rows).toHaveLength(9);
    for (const row of rows) expect(row).toEqual({});
  });

  it('drops the fields a search item has on top of a home item', () => {
    for (const lockup of lockups(out)) {
      expect(Object.keys(lockup).sort()).toEqual([
        'accessibilityText',
        'entityId',
        'onTap',
        'overlayMetadata',
        'thumbnailViewModel',
      ]);
    }
  });

  it('lets no planted value through, and is a fixed point', () => {
    expectClean(out);
    expect(sanitize('initial-data', out)).toEqual(out);
  });

  it('leaves nothing of a home page that has no feed', () => {
    expect(sanitize('initial-data', rawEmptyHomeData())).toBeUndefined();
  });
});

describe('sanitize: fails closed', () => {
  it('drops a structure it does not know', () => {
    const moved = {
      contents: {
        someNewLayoutRenderer: {
          tabs: (rawHomeInitialData() as any).contents.twoColumnBrowseResultsRenderer.tabs,
        },
      },
    };
    expect(sanitize('initial-data', moved)).toBeUndefined();
  });

  it('never copies a primitive, even under a key it walks through', () => {
    const raw: Record<string, unknown> = {};
    for (const key of STRUCT) raw[key] = `${CANARY} text under ${key}`;
    for (const key of STUBS) raw[key] = `${CANARY} text under ${key}`;
    expect(sanitize('initial-data', raw)).toBeUndefined();
    expect(sanitize('initial-data', { contents: [1, 'two', true, null, [`${CANARY}`]] })).toBeUndefined();
  });

  it('drops an item whose id is missing or malformed', () => {
    const home = rawHomeInitialData({ shelves: [2] }) as any;
    const items = findAll(home, 'shortsLockupViewModel') as any[];
    items[0].onTap.innertubeCommand.reelWatchEndpoint.videoId = 'not an id';
    delete items[1].onTap;
    expect(lockups(sanitize('initial-data', home))).toHaveLength(0);
  });

  it('ignores inherited and prototype-shaped keys', () => {
    const raw = JSON.parse(
      '{"__proto__": {"contents": {"videoRenderer": {}}}, "constructor": {"contents": []}, "toString": "x"}',
    );
    expect(sanitize('initial-data', raw)).toBeUndefined();
  });

  it('stops at a depth limit instead of overflowing the stack', () => {
    let nested: unknown = {
      shortsLockupViewModel: (
        findAll(rawHomeInitialData({ shelves: [1] }), 'shortsLockupViewModel') as unknown[]
      )[0],
    };
    for (let i = 0; i < 5000; i += 1) nested = { contents: [nested] };
    expect(sanitize('initial-data', nested)).toBeUndefined();
  });
});

describe('sanitize: player response', () => {
  it('keeps the four things the classifier reads', () => {
    const out = sanitize(
      'player-response',
      rawPlayerResponse({ id: 4, lengthSeconds: 47, shortsEligible: true, vertical: true }),
    );
    expect(out).toEqual({
      playabilityStatus: { status: 'OK' },
      streamingData: {
        formats: [{ width: 360, height: 640 }],
        adaptiveFormats: [{ width: 360, height: 640 }],
      },
      videoDetails: { videoId: 'CW-syn_001x', lengthSeconds: '52', isLiveContent: false },
      microformat: { playerMicroformatRenderer: { isShortsEligible: true } },
    });
    expectClean(out);
  });

  it('keeps a missing Shorts flag missing, and a landscape video landscape', () => {
    const out = sanitize(
      'player-response',
      rawPlayerResponse({ lengthSeconds: 754, shortsEligible: undefined, vertical: false }),
    ) as any;
    expect(out.microformat).toEqual({ playerMicroformatRenderer: {} });
    expect(out.streamingData.formats).toEqual([{ width: 640, height: 360 }]);
    expect(out.videoDetails.lengthSeconds).toBe('1260');
  });

  it('keeps a listed playability status and drops an unknown one', () => {
    expect(
      (sanitize('player-response', rawPlayerResponse({ status: 'LOGIN_REQUIRED' })) as any).playabilityStatus,
    ).toEqual({ status: 'LOGIN_REQUIRED' });
    expect(
      (sanitize('player-response', rawPlayerResponse({ status: `${CANARY}_STATUS` })) as any)
        .playabilityStatus,
    ).toBeUndefined();
  });

  it('is a fixed point', () => {
    const out = sanitize('player-response', rawPlayerResponse({ ads: true }));
    expect(sanitize('player-response', out)).toEqual(out);
  });
});

describe('sanitize: watch-next data', () => {
  it('keeps the sidebar Shorts shelf and stubs for the recommendations around it', () => {
    const out = sanitize('initial-data', rawWatchNextData({ shelf: 4 })) as any;
    const results = out.contents.twoColumnWatchNextResults.secondaryResults.secondaryResults.results;
    expect(results.map((entry: object) => Object.keys(entry)[0])).toEqual([
      'compactVideoRenderer',
      'compactVideoRenderer',
      'reelShelfRenderer',
      'compactVideoRenderer',
      'continuationItemRenderer',
    ]);
    expect(lockups(results[2])).toHaveLength(4);
    expectClean(out);
    expect(sanitize('initial-data', out)).toEqual(out);
  });
});

describe('sanitize: navigation events', () => {
  it('keeps the route and target of yt-navigate-start', () => {
    expect(sanitize('nav-detail', rawNavStart('shorts', 5))).toEqual({
      pageType: 'shorts',
      url: '/shorts/CW-syn_001x',
      endpoint: {
        commandMetadata: {
          webCommandMetadata: { url: '/shorts/CW-syn_001x', webPageType: 'WEB_PAGE_TYPE_SHORTS' },
        },
        reelWatchEndpoint: { videoId: 'CW-syn_001x' },
      },
    });
    expect(sanitize('nav-detail', rawNavStart('home'))).toEqual({
      pageType: 'browse',
      url: '/',
      endpoint: {
        commandMetadata: { webCommandMetadata: { url: '/', webPageType: 'WEB_PAGE_TYPE_BROWSE' } },
        browseEndpoint: { browseId: 'FEwhat_to_watch' },
      },
    });
  });

  it('keeps the player summary and page data of yt-navigate-finish under one id mapping', () => {
    const out = sanitize(
      'nav-detail',
      rawNavFinish('watch', { id: 1, lengthSeconds: 12, fromHistory: true }),
    ) as any;
    expect(out.pageType).toBe('watch');
    expect(out.fromHistory).toBe(true);
    expect(out.url).toBeUndefined(); // the finish event carries its URL inside `response`
    expect(out.endpoint.watchEndpoint).toEqual({ videoId: 'CW-syn_001x' });
    expect(out.response.page).toBe('watch');
    expect(out.response.url).toBe('/watch?v=CW-syn_001x');
    expect(out.response.playerResponse.videoDetails).toEqual({
      videoId: 'CW-syn_001x',
      lengthSeconds: '9',
      isLiveContent: false,
    });
    expect(lockups(out.response.response)).toHaveLength(4);
    expectClean(out);
    expect(sanitize('nav-detail', out)).toEqual(out);
  });

  it('keeps the shelves of a navigation to home', () => {
    const out = sanitize('nav-detail', rawNavFinish('home')) as any;
    expect(lockups(out.response.response)).toHaveLength(18);
    expect(out.endpoint.browseEndpoint).toEqual({ browseId: 'FEwhat_to_watch' });
    expectClean(out);
  });

  it('drops a channel id that sits where a feed id would be', () => {
    const detail = rawNavStart('home') as any;
    detail.endpoint.browseEndpoint.browseId = 'UC' + 'x'.repeat(22);
    expect((sanitize('nav-detail', detail) as any).endpoint.browseEndpoint).toBeUndefined();
  });
});

describe('sanitize: shared context', () => {
  it('gives one video the same synthetic id across captures that share a context', () => {
    const ctx = createContext();
    const player = sanitize('player-response', rawPlayerResponse({ id: 3 }), ctx) as any;
    const next = sanitize(
      'initial-data',
      {
        currentVideoEndpoint: {},
        contents: {
          results: [
            {
              shortsLockupViewModel: (
                findAll(rawHomeInitialData({ shelves: [3] }), 'shortsLockupViewModel') as Json[]
              )[2],
            },
          ],
        },
      },
      ctx,
    ) as any;
    expect(player.videoDetails.videoId).toBe('CW-syn_001x');
    expect(lockups(next)[0]?.onTap.innertubeCommand.reelWatchEndpoint.videoId).toBe('CW-syn_001x');
  });
});
