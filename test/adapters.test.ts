// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  extractShelfItems,
  extractShortsShelves,
  isAdShowing,
  isContentDuration,
  isGuideShortsEntry,
  isShortForm,
  isVideoId,
  lockupToShelfItem,
  parseShortsPath,
  probe,
  SELECTORS,
  stripMarker,
  summarizeNavigation,
  summarizePlayerResponse,
  watchPath,
} from '../src/yt/adapters.ts';
import {
  rawHomeInitialData,
  rawId,
  rawLockup,
  rawNavFinish,
  rawNavStart,
  rawPlayerResponse,
  rawSearchData,
  rawWatchNextData,
} from './helpers/raw-samples.ts';

describe('Shorts items', () => {
  it('reads id, title, views and thumbnails from a lockup', () => {
    const item = lockupToShelfItem(rawLockup(3));
    expect(item?.videoId).toBe(rawId(3));
    expect(item?.title).toContain('title 3');
    expect(item?.viewsText).toContain('views');
    expect(item?.thumbnail).toHaveLength(1);
    expect(item?.thumbnail[0]).toMatchObject({ width: 405, height: 720 });
  });

  it('reads the older flat thumbnail shape too', () => {
    expect(lockupToShelfItem(rawLockup(3, { thumbnail: 'flat' }))?.thumbnail).toHaveLength(1);
    expect(lockupToShelfItem(rawLockup(3, { thumbnail: 'none' }))?.thumbnail).toEqual([]);
  });

  it('falls back to the accessibility text when the overlay title is missing', () => {
    const lockup = rawLockup(4) as any;
    delete lockup.overlayMetadata;
    const item = lockupToShelfItem(lockup);
    expect(item?.title).toContain('title 4');
    expect(item?.viewsText).toBeUndefined();
  });

  it('rejects a lockup without a usable video id', () => {
    const lockup = rawLockup(5) as any;
    lockup.onTap.innertubeCommand.reelWatchEndpoint.videoId = 'short';
    expect(lockupToShelfItem(lockup)).toBeNull();
    expect(lockupToShelfItem(null)).toBeNull();
    expect(lockupToShelfItem('text')).toBeNull();
  });
});

describe('shelves', () => {
  it('finds every Shorts shelf on the home page, in page order, and skips shelves without Shorts', () => {
    const shelves = extractShortsShelves(rawHomeInitialData({ shelves: [9, 4] }));
    expect(shelves.map((shelf) => [shelf.container, shelf.branded, shelf.items.length])).toEqual([
      ['richShelfRenderer', true, 9],
      ['richShelfRenderer', true, 4],
    ]);
    expect(shelves[0]?.items[0]?.videoId).toBe(rawId(1));
    expect(shelves[1]?.items[0]?.videoId).toBe(rawId(10));
  });

  it('finds the shelf in the watch sidebar', () => {
    const shelves = extractShortsShelves(rawWatchNextData({ shelf: 4, firstShort: 30 }));
    expect(shelves).toHaveLength(1);
    expect(shelves[0]).toMatchObject({ container: 'reelShelfRenderer', branded: true });
    expect(shelves[0]?.items.map((item) => item.videoId)).toEqual([30, 31, 32, 33].map(rawId));
  });

  it('finds the shelves of a search page, which carry no icon', () => {
    const shelves = extractShortsShelves(rawSearchData({ shelves: [5, 3] }));
    expect(shelves.map((shelf) => [shelf.container, shelf.branded, shelf.items.length])).toEqual([
      ['gridShelfViewModel', false, 5],
      ['gridShelfViewModel', false, 3],
    ]);
    expect(shelves[1]?.items[0]?.videoId).toBe(rawId(6));
  });

  it('builds the wall list across shelves, without duplicates, capped', () => {
    const data = rawHomeInitialData({ shelves: [9, 9, 9] });
    const items = extractShelfItems(data);
    expect(items).toHaveLength(24);
    expect(new Set(items.map((item) => item.videoId)).size).toBe(24);
    expect(extractShelfItems(data, 5).map((item) => item.videoId)).toEqual([1, 2, 3, 4, 5].map(rawId));
    expect(extractShelfItems({ a: [data, data] }, 100)).toHaveLength(27);
  });

  it('returns nothing for a page without Shorts', () => {
    expect(extractShelfItems(rawHomeInitialData({ shelves: [] }))).toEqual([]);
    expect(extractShortsShelves(undefined)).toEqual([]);
  });
});

describe('guide entries', () => {
  // The shapes recorded on live YouTube on 2026-12-23, with made-up values.
  const wideShorts = {
    icon: { iconType: 'TAB_SHORTS_CAIRO' },
    isPrimary: true,
    serviceEndpoint: {
      commandMetadata: { webCommandMetadata: { url: '/shorts/', webPageType: 'WEB_PAGE_TYPE_SHORTS' } },
      reelWatchEndpoint: { sequenceProvider: 'REEL_WATCH_SEQUENCE_PROVIDER_RPC' },
    },
  };
  const home = {
    icon: { iconType: 'TAB_HOME_CAIRO' },
    navigationEndpoint: {
      commandMetadata: { webCommandMetadata: { url: '/', webPageType: 'WEB_PAGE_TYPE_BROWSE' } },
      browseEndpoint: { browseId: 'FEwhat_to_watch' },
    },
  };

  it('recognises the Shorts entry by its icon, old or new', () => {
    expect(isGuideShortsEntry(wideShorts)).toBe(true);
    expect(isGuideShortsEntry({ icon: { iconType: 'TAB_SHORTS' } })).toBe(true);
    expect(isGuideShortsEntry({ icon: { iconType: 'TAB_SHORTSISH' } })).toBe(false);
  });

  it('recognises it by where it leads when the icon is renamed', () => {
    expect(isGuideShortsEntry({ ...wideShorts, icon: { iconType: 'SOMETHING_NEW' } })).toBe(true);
    const linked = {
      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/shorts/' } } },
    };
    expect(isGuideShortsEntry(linked)).toBe(true);
  });

  it('leaves every other entry alone', () => {
    expect(isGuideShortsEntry(home)).toBe(false);
    expect(isGuideShortsEntry({ icon: { iconType: 'TAB_SUBSCRIPTIONS_CAIRO' } })).toBe(false);
    const elsewhere = {
      navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/shortsighted' } } },
    };
    expect(isGuideShortsEntry(elsewhere)).toBe(false);
    for (const odd of [undefined, null, 'TAB_SHORTS', 7, []]) expect(isGuideShortsEntry(odd)).toBe(false);
  });
});

describe('player response', () => {
  it('summarises a Short', () => {
    expect(summarizePlayerResponse(rawPlayerResponse({ id: 7, lengthSeconds: 42 }))).toEqual({
      videoId: rawId(7),
      lengthSeconds: 42,
      isShortsEligible: true,
      vertical: true,
      status: 'OK',
    });
  });

  it('accepts a numeric length and rejects an unreadable one', () => {
    const response = rawPlayerResponse() as any;
    response.videoDetails.lengthSeconds = 30;
    expect(summarizePlayerResponse(response)?.lengthSeconds).toBe(30);
    response.videoDetails.lengthSeconds = '';
    expect(summarizePlayerResponse(response)?.lengthSeconds).toBeNull();
    response.videoDetails.lengthSeconds = '12s';
    expect(summarizePlayerResponse(response)?.lengthSeconds).toBeNull();
  });

  it('reads the orientation from the adaptive formats when the plain ones carry no size', () => {
    const response = rawPlayerResponse({ vertical: false }) as any;
    response.streamingData.formats = [{ itag: 18 }];
    expect(summarizePlayerResponse(response)?.vertical).toBe(false);
    delete response.streamingData;
    expect(summarizePlayerResponse(response)?.vertical).toBeNull();
  });

  it('is null for something that is not a response', () => {
    expect(summarizePlayerResponse(undefined)).toBeNull();
    expect(summarizePlayerResponse([])).toBeNull();
  });
});

describe('short-form decision (D7)', () => {
  const summary = (options: Parameters<typeof rawPlayerResponse>[0]) =>
    summarizePlayerResponse(rawPlayerResponse(options));

  it("uses YouTube's flag when it is there", () => {
    expect(isShortForm(summary({ shortsEligible: true, vertical: false, lengthSeconds: 900 }))).toBe(true);
    expect(isShortForm(summary({ shortsEligible: false, vertical: true, lengthSeconds: 20 }))).toBe(false);
  });

  it('falls back to portrait and at most 180 seconds when the flag is missing', () => {
    expect(isShortForm(summary({ shortsEligible: undefined, vertical: true, lengthSeconds: 180 }))).toBe(
      true,
    );
    expect(isShortForm(summary({ shortsEligible: undefined, vertical: true, lengthSeconds: 181 }))).toBe(
      false,
    );
    expect(isShortForm(summary({ shortsEligible: undefined, vertical: false, lengthSeconds: 45 }))).toBe(
      false,
    );
  });

  it('cannot tell without a flag, an orientation or a length', () => {
    const response = rawPlayerResponse({ shortsEligible: undefined }) as any;
    delete response.streamingData;
    expect(isShortForm(summarizePlayerResponse(response))).toBeNull();
    expect(isShortForm(null)).toBeNull();
  });
});

describe('navigation events', () => {
  it('reads the target of a navigation start', () => {
    expect(summarizeNavigation(rawNavStart('watch', 5))).toMatchObject({
      pageType: 'watch',
      videoId: rawId(5),
      player: null,
    });
    expect(summarizeNavigation(rawNavStart('shorts', 6))).toMatchObject({
      pageType: 'shorts',
      videoId: rawId(6),
    });
    expect(summarizeNavigation(rawNavStart('home'))).toMatchObject({
      pageType: 'browse',
      videoId: null,
      url: '/',
      fromHistory: null,
    });
  });

  it('reads the player summary and the page data of a navigation finish', () => {
    const watch = summarizeNavigation(
      rawNavFinish('watch', { id: 8, shortsEligible: false, vertical: false }),
    );
    expect(watch.videoId).toBe(rawId(8));
    expect(watch.player).toMatchObject({ videoId: rawId(8), isShortsEligible: false, vertical: false });
    expect(extractShortsShelves(watch.pageData)).toHaveLength(1);

    const home = summarizeNavigation(rawNavFinish('home'));
    expect(home.player).toBeNull();
    expect(home.url).toBe('/');
    expect(home.fromHistory).toBe(false);
    expect(extractShelfItems(home.pageData)).toHaveLength(18);
    expect(summarizeNavigation(rawNavFinish('home', { fromHistory: true })).fromHistory).toBe(true);
  });

  it('survives a missing or odd detail', () => {
    expect(summarizeNavigation(null)).toEqual({
      pageType: null,
      videoId: null,
      url: null,
      fromHistory: null,
      player: null,
      pageData: undefined,
    });
    expect(summarizeNavigation({ url: 'https://example.test/', fromHistory: 'yes' })).toMatchObject({
      url: null,
      fromHistory: null,
    });
  });
});

describe('URLs', () => {
  it('recognises video ids', () => {
    expect(isVideoId(rawId(1))).toBe(true);
    expect(isVideoId('too-short')).toBe(false);
    expect(isVideoId(`${rawId(1)}x`)).toBe(false);
    expect(isVideoId(12345678901)).toBe(false);
  });

  it('reads /shorts paths', () => {
    const id = rawId(2);
    expect(parseShortsPath(`/shorts/${id}`)).toEqual({ id });
    expect(parseShortsPath(`/shorts/${id}/`)).toEqual({ id });
    expect(parseShortsPath(`/shorts/${id}/extra/parts`)).toEqual({ id });
    expect(parseShortsPath('/shorts')).toEqual({ id: null });
    expect(parseShortsPath('/shorts/')).toEqual({ id: null });
    expect(parseShortsPath('/shorts/abc')).toEqual({ id: null });
    expect(parseShortsPath('/shortsfoo')).toBeNull();
    expect(parseShortsPath('/watch')).toBeNull();
    expect(parseShortsPath('/')).toBeNull();
  });

  it('builds the watch path with the origin marker', () => {
    expect(watchPath(rawId(3), 'wall')).toBe(`/watch?v=${rawId(3)}&cw_src=wall`);
    expect(watchPath(rawId(3), 'shorts')).toBe(`/watch?v=${rawId(3)}&cw_src=shorts`);
  });

  it('strips the marker and keeps every other byte of the query', () => {
    expect(stripMarker('?v=abc&cw_src=shorts')).toEqual({ search: '?v=abc', origin: 'shorts', marked: true });
    expect(stripMarker('?v=abc&cw_src=wall&si=x%20y&t=5')).toEqual({
      search: '?v=abc&si=x%20y&t=5',
      origin: 'wall',
      marked: true,
    });
    expect(stripMarker('?cw_src=wall')).toEqual({ search: '', origin: 'wall', marked: true });
    expect(stripMarker('?cw_src=shorts&v=abc')).toEqual({ search: '?v=abc', origin: 'shorts', marked: true });
  });

  it('counts only the first marker and removes the others', () => {
    expect(stripMarker('?v=abc&cw_src=wall&cw_src=shorts')).toEqual({
      search: '?v=abc',
      origin: 'wall',
      marked: true,
    });
    expect(stripMarker('?v=abc&cw_src=nonsense&cw_src=wall')).toEqual({
      search: '?v=abc',
      origin: null,
      marked: true,
    });
    expect(stripMarker('?v=abc&cw_src')).toEqual({ search: '?v=abc', origin: null, marked: true });
  });

  it('returns a query without a marker exactly as it came', () => {
    for (const search of ['', '?', '?v=abc', '?v=abc&&t=5', '?v=abc&', '?xcw_src=wall', '?cw_srcx=wall']) {
      expect(stripMarker(search)).toEqual({ search, origin: null, marked: false });
    }
  });
});

describe('ad check', () => {
  const player = (classes: string): Element => {
    const root = document.createElement('div');
    root.className = classes;
    return root;
  };

  it('reads the ad classes on the player root', () => {
    expect(isAdShowing(player('html5-video-player ad-showing'))).toBe(true);
    expect(isAdShowing(player('html5-video-player ad-interrupting'))).toBe(true);
    expect(isAdShowing(player('html5-video-player playing-mode'))).toBe(false);
    expect(isAdShowing(null)).toBe(false);
  });

  it('matches the playing duration against the content length', () => {
    expect(isContentDuration(21.02, 21)).toBe(true);
    expect(isContentDuration(22.5, 21)).toBe(false);
    expect(isContentDuration(15, 21)).toBe(false);
    expect(isContentDuration(Number.NaN, 21)).toBe(false);
    expect(isContentDuration(21, null)).toBe(false);
    expect(isContentDuration(22.5, 21, 2)).toBe(true);
  });
});

describe('selectors', () => {
  it('reports how many elements each selector matches', () => {
    document.body.innerHTML = `
      <ytd-rich-grid-renderer>
        <ytd-rich-section-renderer><ytd-rich-shelf-renderer is-shorts>
          <ytm-shorts-lockup-view-model><a class="reel-item-endpoint" href="/shorts/${rawId(1)}"></a></ytm-shorts-lockup-view-model>
          <ytm-shorts-lockup-view-model><a class="reel-item-endpoint" href="/shorts/${rawId(2)}"></a></ytm-shorts-lockup-view-model>
        </ytd-rich-shelf-renderer></ytd-rich-section-renderer>
        <ytd-rich-section-renderer><ytd-rich-shelf-renderer></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
      </ytd-rich-grid-renderer>
      <ytd-mini-guide-entry-renderer><a href="/shorts/"></a></ytd-mini-guide-entry-renderer>
      <ytd-mini-guide-entry-renderer><a href="/"></a></ytd-mini-guide-entry-renderer>
      <div id="movie_player"><video class="html5-main-video"></video></div>`;
    const result = probe(document);
    expect(Object.keys(result).sort()).toEqual(Object.keys(SELECTORS).sort());
    expect(result).toMatchObject({
      homeShelf: 1,
      homeShelfSection: 1,
      homeGrid: 1,
      shortsTileLink: 2,
      miniGuideShortsEntry: 1,
      guideShortsEntry: 0,
      playerRoot: 1,
      mainVideo: 1,
      anyShortsLink: 3,
      watchSidebar: 0,
      watchSidebarShorts: 0,
      homePage: 0,
      subscriptionsPage: 0,
    });
  });

  it('tells the browse pages apart, also while an earlier one is still in the document', () => {
    // What an in-app move from the home page to Subscriptions leaves behind (2026-12-23).
    document.body.innerHTML = `
      <ytd-page-manager>
        <ytd-browse page-subtype="home" hidden>
          <ytd-rich-section-renderer><ytd-rich-shelf-renderer is-shorts></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
        </ytd-browse>
        <ytd-watch-flexy hidden></ytd-watch-flexy>
        <ytd-browse page-subtype="subscriptions">
          <ytd-rich-section-renderer><ytd-rich-shelf-renderer is-shorts></ytd-rich-shelf-renderer></ytd-rich-section-renderer>
        </ytd-browse>
      </ytd-page-manager>`;
    expect(probe(document)).toMatchObject({ homePage: 1, subscriptionsPage: 1, homeShelfSection: 2 });
    const onHome = document.querySelectorAll(`${SELECTORS.homePage} ${SELECTORS.homeShelfSection}`);
    const onSubscriptions = document.querySelectorAll(
      `${SELECTORS.subscriptionsPage} ${SELECTORS.homeShelfSection}`,
    );
    expect(onHome).toHaveLength(1);
    expect(onSubscriptions).toHaveLength(1);
    expect(onHome[0]).not.toBe(onSubscriptions[0]);
  });

  it('finds every Shorts item in the recommendations, whatever holds it', () => {
    // No such shelf was served on 2026-12-23, so these are built from the tile and the row that
    // were seen elsewhere, inside wrappers that have not been seen at all.
    const tile = (n: number): string =>
      `<ytm-shorts-lockup-view-model-v2><ytm-shorts-lockup-view-model>
         <a class="reel-item-endpoint" href="/shorts/${rawId(n)}"></a>
       </ytm-shorts-lockup-view-model></ytm-shorts-lockup-view-model-v2>`;
    document.body.innerHTML = `
      <ytd-watch-flexy><div id="secondary"><div id="secondary-inner">
        <ytd-watch-next-secondary-results-renderer>
          <yt-lockup-view-model id="video"><a href="/watch?v=${rawId(1)}"></a></yt-lockup-view-model>
          <ytd-reel-shelf-renderer>${tile(2)}</ytd-reel-shelf-renderer>
          <some-unknown-shelf>${tile(3)}</some-unknown-shelf>
          <yt-lockup-view-model id="row"><a href="/shorts/${rawId(4)}"></a></yt-lockup-view-model>
        </ytd-watch-next-secondary-results-renderer>
      </div></div></ytd-watch-flexy>
      <ytd-browse page-subtype="home">${tile(5)}</ytd-browse>`;
    const found = [...document.querySelectorAll(SELECTORS.watchSidebarShorts)];
    // Each tile is matched as its outer and its inner element; the row that leads to a Short once.
    expect(found.map((element) => element.localName)).toEqual([
      'ytm-shorts-lockup-view-model-v2',
      'ytm-shorts-lockup-view-model',
      'ytm-shorts-lockup-view-model-v2',
      'ytm-shorts-lockup-view-model',
      'yt-lockup-view-model',
    ]);
    expect(found.at(-1)?.id).toBe('row');
    // Nothing outside the recommendations, and no ordinary video.
    expect(found.every((element) => element.closest('#secondary') !== null)).toBe(true);
    expect(document.querySelector('#video')?.matches(SELECTORS.watchSidebarShorts)).toBe(false);
    expect(probe(document).watchSidebarShelf).toBe(1);
  });
});
