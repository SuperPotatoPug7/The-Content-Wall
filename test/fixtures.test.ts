// @vitest-environment jsdom
/**
 * The adapters against what YouTube really served: the sanitised fixtures in test/fixtures. Each
 * test names the page and the session the sample came from. A fixture that is replaced by a newer
 * capture must keep these tests green, or the adapter has to follow YouTube's change.
 */
import { describe, expect, it } from 'vitest';
import {
  extractShelfItems,
  extractShortsShelves,
  isAdShowing,
  isShortForm,
  isVideoId,
  probe,
  SELECTORS,
  stripMarker,
  summarizeNavigation,
  summarizePlayerResponse,
  type ShelfItem,
} from '../src/yt/adapters.ts';
import { SYNTH_DURATIONS, SYNTH_VIDEO_ID_SOURCE } from '../tools/sanitizer/synth.ts';
import { fixtureData, fixtureNames, loadFixture, mountSkeleton } from './helpers/fixtures.ts';

const SYNTHETIC_ID = new RegExp(`^${SYNTH_VIDEO_ID_SOURCE}$`);

/**
 * What every Shorts item of 2026-12-23 had, on the home page and on the search page: an id, a title,
 * a thumbnail that is not landscape, and no view count. Returns the thumbnail sources.
 */
function expectItemsWithoutViews(items: ShelfItem[]): ShelfItem['thumbnail'] {
  expect(new Set(items.map((item) => item.videoId)).size).toBe(items.length);
  for (const item of items) {
    expect(isVideoId(item.videoId)).toBe(true);
    expect(item.videoId).toMatch(SYNTHETIC_ID);
    expect(item.title).toMatch(/^synthetic title [0-9]+$/);
    expect(item.viewsText).toBeUndefined();
    expect(item.thumbnail.length).toBeGreaterThan(0);
    for (const source of item.thumbnail) expect(source.height).toBeGreaterThanOrEqual(source.width);
  }
  return items.flatMap((item) => item.thumbnail);
}

describe('fixtures', () => {
  it('are named after their header: page, session and kind', () => {
    const names = fixtureNames();
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const header = loadFixture(name)._fixture;
      expect(name).toBe(`${header.page}.${header.session}.${header.kind}`);
    }
  });
});

describe('search page, signed out', () => {
  const data = fixtureData('search.logged-out.initial-data');

  it('has its Shorts in shelves of a kind the parser knows', () => {
    const shelves = extractShortsShelves(data);
    expect(shelves.length).toBeGreaterThan(0);
    for (const shelf of shelves) {
      expect(shelf.container).toBe('gridShelfViewModel');
      // A search shelf has no brand icon: only the items say that it is a Shorts shelf.
      expect(shelf.branded).toBe(false);
      expect(shelf.items.length).toBeGreaterThan(0);
    }
  });

  it('gives every item an id, a title and a portrait thumbnail, and no view count', () => {
    const items = extractShelfItems(data, 100);
    const inShelves = extractShortsShelves(data).flatMap((shelf) => shelf.items);
    expect(items.length).toBe(inShelves.length);
    for (const source of expectItemsWithoutViews(items)) expect(source.height).toBeGreaterThan(source.width);
  });

  it('renders its shelves where the selectors look for them', () => {
    mountSkeleton('search-results.logged-out.dom', document);
    const found = probe(document);
    expect(found.searchShelf).toBeGreaterThan(0);
    expect(found.shortsTileLink).toBeGreaterThan(0);
    // Every tile sits in a shelf, and the home page's shelf markup is not used here.
    expect(document.querySelectorAll(`${SELECTORS.searchShelf} ${SELECTORS.shortsTileLink}`)).toHaveLength(
      found.shortsTileLink,
    );
    expect(found.homeShelf).toBe(0);
    // Ordinary result rows can lead to a Short as well: only the catch-all link selector finds those.
    const rows = document.querySelectorAll('ytd-video-renderer a[href^="/shorts/"]');
    expect(rows.length).toBeGreaterThan(0);
    expect(found.anyShortsLink).toBeGreaterThan(found.shortsTileLink);
  });
});

describe('search page that lists its Shorts only as ordinary rows, signed out', () => {
  it('has no shelf, so nothing for a wall', () => {
    const data = fixtureData('search-rows.logged-out.initial-data');
    expect(extractShortsShelves(data)).toEqual([]);
    expect(extractShelfItems(data)).toEqual([]);
  });

  it('shows the Shorts as result rows, which only the catch-all link selector finds', () => {
    mountSkeleton('search-rows-results.logged-out.dom', document);
    const found = probe(document);
    expect(found).toMatchObject({ searchShelf: 0, shortsTileLink: 0, homeShelf: 0 });
    const rows = document.querySelectorAll('ytd-video-renderer a[href^="/shorts/"]');
    expect(rows.length).toBeGreaterThan(0);
    expect(found.anyShortsLink).toBe(rows.length);
    // Ordinary videos are rows of the same kind on the same page.
    expect(document.querySelectorAll('ytd-video-renderer a[href^="/watch?v="]').length).toBeGreaterThan(0);
  });
});

describe('home page, signed in', () => {
  const data = fixtureData('home.logged-in.initial-data');

  it('has its Shorts in shelves that carry the Shorts icon', () => {
    const shelves = extractShortsShelves(data);
    expect(shelves.length).toBeGreaterThan(0);
    for (const shelf of shelves) {
      expect(shelf.container).toBe('richShelfRenderer');
      expect(shelf.branded).toBe(true);
      expect(shelf.items.length).toBeGreaterThan(0);
    }
  });

  it('gives every item an id, a title and a thumbnail, and no view count', () => {
    const items = extractShelfItems(data, 100);
    // No Short sits outside a shelf, and none is listed twice.
    expect(items).toHaveLength(extractShortsShelves(data).flatMap((shelf) => shelf.items).length);
    const sources = expectItemsWithoutViews(items);
    // Nearly every picture is portrait. One source of this capture is square, so the wall has to
    // crop its pictures and cannot assume 9:16.
    const portrait = sources.filter((source) => source.height > source.width);
    expect(portrait.length).toBeGreaterThan(sources.length / 2);
  });

  it('fills the wall from every shelf, in page order, up to the cap', () => {
    const all = extractShelfItems(data, 100);
    expect(extractShelfItems(data)).toEqual(all.slice(0, 24));
    expect(extractShelfItems(data, 3)).toEqual(all.slice(0, 3));
  });

  it('renders each shelf where the selectors look for it, with fewer tiles than the data holds', () => {
    mountSkeleton('home-grid.logged-in.dom', document);
    const found = probe(document);
    expect(found.homeGrid).toBe(1);
    expect(found.homeShelf).toBe(extractShortsShelves(data).length);
    expect(found.homeShelfSection).toBe(found.homeShelf);
    // Each section is an entry of the grid's own list: that is the slot the wall is mounted in.
    const slots = document.querySelectorAll(
      `${SELECTORS.homeGrid} > #contents > ${SELECTORS.homeShelfSection}`,
    );
    expect(slots).toHaveLength(found.homeShelf);
    // Every tile sits in a shelf, and has two links to its Short: the picture and the title.
    expect(found.shortsTileLink).toBeGreaterThan(0);
    expect(document.querySelectorAll(`${SELECTORS.homeShelf} ${SELECTORS.shortsTileLink}`)).toHaveLength(
      found.shortsTileLink,
    );
    expect(found.anyShortsLink).toBe(2 * found.shortsTileLink);
    // The page shows only the first tiles of each shelf. The data is the only complete list.
    expect(found.shortsTileLink).toBeLessThan(extractShelfItems(data, 100).length);
    // The search page's shelf markup is not used here.
    expect(found.searchShelf).toBe(0);
  });
});

describe('home page of a browser without watch history, signed out', () => {
  it('has a grid and no Shorts shelf: the wall has to use the fallback mount point', () => {
    mountSkeleton('home-grid.logged-out.dom', document);
    expect(probe(document)).toMatchObject({
      homeGrid: 1,
      homeShelf: 0,
      homeShelfSection: 0,
      shortsTileLink: 0,
    });
  });
});

describe('guide, signed out', () => {
  it('narrow guide: the Shorts entry is a link, and the selector finds it', () => {
    mountSkeleton('guide-mini.logged-out.dom', document);
    const found = probe(document);
    expect(found.miniGuideShortsEntry).toBe(1);
    expect(found.guideEntries).toBeGreaterThan(1);
  });

  it('wide guide: the Shorts entry is not a link, so no selector can find it', () => {
    const root = mountSkeleton('guide-expanded.logged-out.dom', document);
    const found = probe(document);
    expect(found.guideShortsEntry).toBe(0);
    expect(found.anyShortsLink).toBe(0);
    // One entry has an anchor without a target. It is found through its data (`isGuideShortsEntry`).
    const anchors = [...root.querySelectorAll('ytd-guide-entry-renderer a#endpoint')];
    expect(anchors.length).toBeGreaterThan(1);
    expect(anchors.filter((anchor) => !anchor.hasAttribute('href'))).toHaveLength(1);
  });
});

describe('guide, signed in', () => {
  it('narrow guide: the Shorts entry is a link, and the selector finds it', () => {
    mountSkeleton('guide-mini.logged-in.dom', document);
    const found = probe(document);
    expect(found.miniGuideShortsEntry).toBe(1);
    expect(found.guideEntries).toBeGreaterThan(1);
  });

  it('wide guide: the Shorts entry is not a link, and it is not the only entry without one', () => {
    const root = mountSkeleton('guide-expanded.logged-in.dom', document);
    const found = probe(document);
    expect(found.guideShortsEntry).toBe(0);
    expect(found.anyShortsLink).toBe(0);
    // So "the entry whose anchor has no target" would not single it out either: its data has to.
    const anchors = [...root.querySelectorAll('ytd-guide-entry-renderer a#endpoint')];
    expect(anchors.filter((anchor) => !anchor.hasAttribute('href')).length).toBeGreaterThan(1);
    expect(anchors.filter((anchor) => anchor.hasAttribute('href')).length).toBeGreaterThan(0);
  });
});

describe('watch page', () => {
  it.each([
    ['a Short, signed in', 'watch-short-page.logged-in.dom'],
    ['an ordinary video, signed out', 'watch-long-cold-page.logged-out.dom'],
  ])('%s: player, video and sidebar are where the selectors look, and no ad is showing', (_page, name) => {
    mountSkeleton(name, document);
    const found = probe(document);
    expect(found).toMatchObject({ playerRoot: 1, mainVideo: 1, watchSidebar: 1, watchSidebarResults: 1 });
    expect(isAdShowing(document.querySelector(SELECTORS.playerRoot))).toBe(false);
    // The sidebar links to videos, and to no Short: no shelf, no tile, no row that leads to one.
    expect(document.querySelectorAll('#secondary a[href^="/watch?v="]').length).toBeGreaterThan(0);
    expect(found).toMatchObject({ watchSidebarShelf: 0, watchSidebarShorts: 0, anyShortsLink: 0 });
  });

  it('a Short, signed in: the recommendations are ordinary rows inside the results element', () => {
    mountSkeleton('watch-short-page.logged-in.dom', document);
    const rows = document.querySelectorAll(
      `${SELECTORS.watchSidebar} ${SELECTORS.watchSidebarResults} yt-lockup-view-model a[href^="/watch?v="]`,
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});

describe('player data of a watch page', () => {
  it('a Short, signed in: YouTube says so, and the picture is portrait', () => {
    const summary = summarizePlayerResponse(fixtureData('watch-short.logged-in.player-response'));
    expect(summary).toMatchObject({ isShortsEligible: true, vertical: true, status: 'OK' });
    expect(summary?.videoId).toMatch(SYNTHETIC_ID);
    expect(SYNTH_DURATIONS).toContain(summary?.lengthSeconds);
    expect(isShortForm(summary)).toBe(true);
  });

  it('an ordinary video, signed in: not a Short by the flag, and not by the fallback rule either', () => {
    const summary = summarizePlayerResponse(fixtureData('watch-long.logged-in.player-response'));
    expect(summary).toMatchObject({ isShortsEligible: false, vertical: false, status: 'OK' });
    expect(isShortForm(summary)).toBe(false);
    // Without the flag, the landscape picture alone keeps it from being taken for a Short.
    expect(isShortForm(summary === null ? null : { ...summary, isShortsEligible: null })).toBe(false);
  });

  it('an ordinary video, signed out: no combined format is listed, and the orientation is still read', () => {
    const data = fixtureData('watch-long.logged-out.player-response');
    expect(data).not.toHaveProperty('streamingData.formats');
    expect(data).toHaveProperty('streamingData.adaptiveFormats');
    expect(summarizePlayerResponse(data)).toMatchObject({
      isShortsEligible: false,
      vertical: false,
      status: 'OK',
    });
  });
});

describe('navigation events, signed out', () => {
  it('start of a navigation to a video: the target is in the event', () => {
    for (const name of ['inapp-long-nav-start', 'inapp-short-nav-start']) {
      const summary = summarizeNavigation(fixtureData(`${name}.logged-out.nav-detail`));
      expect(summary.pageType).toBe('watch');
      expect(summary.videoId).toMatch(SYNTHETIC_ID);
      expect(summary.url).toBe(`/watch?v=${summary.videoId}`);
      expect(summary.fromHistory).toBeNull();
      expect(summary.player).toBeNull();
      expect(summary.pageData).toBeUndefined();
    }
  });

  it('navigation to the home page: start and finish name the same page', () => {
    const start = summarizeNavigation(fixtureData('inapp-home-nav-start.logged-out.nav-detail'));
    const finish = summarizeNavigation(fixtureData('inapp-home-nav-finish.logged-out.nav-detail'));
    expect(start).toMatchObject({ pageType: 'browse', videoId: null, url: '/', fromHistory: null });
    expect(finish).toMatchObject({ pageType: 'browse', videoId: null, url: '/', fromHistory: false });
    expect(finish.player).toBeNull();
    // A browser without watch history gets a home page without a feed, so there is nothing to extract.
    expect(extractShelfItems(finish.pageData)).toEqual([]);
  });

  it('going back to a search page: the finish event says "from history" and brings the page data', () => {
    const back = summarizeNavigation(fixtureData('inapp-back-nav-finish.logged-out.nav-detail'));
    expect(back).toMatchObject({ pageType: 'search', fromHistory: true, url: '/results', videoId: null });
    const fromPage = extractShelfItems(fixtureData('search.logged-out.initial-data'), 100);
    expect(extractShelfItems(back.pageData, 100)).toHaveLength(fromPage.length);
  });

  it('finish event of a watch page: the classification of the video is in it', () => {
    const finish = summarizeNavigation(fixtureData('cold-long-nav-finish.logged-out.nav-detail'));
    expect(finish.videoId).toMatch(SYNTHETIC_ID);
    expect(finish).toMatchObject({
      pageType: 'watch',
      fromHistory: false,
      url: `/watch?v=${finish.videoId}`,
    });
    expect(finish.player).toMatchObject({
      videoId: finish.videoId,
      isShortsEligible: false,
      vertical: false,
      status: 'OK',
    });
    expect(isShortForm(finish.player)).toBe(false);
  });
});

describe('navigation events, signed in', () => {
  it('first finish event of a watch page that was loaded with the origin marker', () => {
    const finish = summarizeNavigation(fixtureData('watch-short-nav-finish.logged-in.nav-detail'));
    expect(finish.videoId).toMatch(SYNTHETIC_ID);
    expect(finish).toMatchObject({ pageType: 'watch', fromHistory: false });
    expect(finish.player).toMatchObject({
      videoId: finish.videoId,
      isShortsEligible: true,
      vertical: true,
      status: 'OK',
    });
    expect(isShortForm(finish.player)).toBe(true);
    // The address in the event is the one the server was asked for, so the marker is still in it.
    expect(finish.url).toBe(`/watch?v=${finish.videoId}&cw_src=shorts`);
    const query = (finish.url ?? '').slice((finish.url ?? '').indexOf('?'));
    expect(stripMarker(query)).toEqual({ search: `?v=${finish.videoId}`, origin: 'shorts', marked: true });
  });

  it('in-app navigation to an ordinary video: the finish event classifies it', () => {
    const finish = summarizeNavigation(fixtureData('inapp-long-nav-finish.logged-in.nav-detail'));
    expect(finish.videoId).toMatch(SYNTHETIC_ID);
    expect(finish).toMatchObject({
      pageType: 'watch',
      fromHistory: false,
      url: `/watch?v=${finish.videoId}`,
    });
    expect(finish.player).toMatchObject({
      videoId: finish.videoId,
      isShortsEligible: false,
      vertical: false,
    });
    expect(isShortForm(finish.player)).toBe(false);
  });

  it('going back to a watch page: an ordinary navigation, with a start event and no "from history"', () => {
    const start = summarizeNavigation(fixtureData('inapp-back-nav-start.logged-in.nav-detail'));
    const finish = summarizeNavigation(fixtureData('inapp-back-nav-finish.logged-in.nav-detail'));
    expect(start.videoId).toMatch(SYNTHETIC_ID);
    expect(start).toMatchObject({ pageType: 'watch', url: `/watch?v=${start.videoId}`, fromHistory: null });
    expect(start.player).toBeNull();
    expect(finish).toMatchObject({ pageType: 'watch', fromHistory: false });
    // The tab is back on the Short it came from, and the event classifies that video again.
    expect(finish.player?.videoId).toBe(finish.videoId);
    expect(isShortForm(finish.player)).toBe(true);
  });

  it('in-app navigation to the home page: the finish event brings the shelves', () => {
    const finish = summarizeNavigation(fixtureData('inapp-home-nav-finish.logged-in.nav-detail'));
    expect(finish).toMatchObject({ pageType: 'browse', videoId: null, url: '/', fromHistory: false });
    expect(finish.player).toBeNull();
    const shelves = extractShortsShelves(finish.pageData);
    expect(shelves.length).toBeGreaterThan(0);
    for (const shelf of shelves)
      expect(shelf).toMatchObject({ container: 'richShelfRenderer', branded: true });
    expectItemsWithoutViews(extractShelfItems(finish.pageData, 100));
  });
});

describe('recommendations of a watch page', () => {
  it.each([
    'watch-short-nav-finish.logged-in.nav-detail',
    'inapp-long-nav-finish.logged-in.nav-detail',
    'inapp-back-nav-finish.logged-in.nav-detail',
    'cold-long-nav-finish.logged-out.nav-detail',
  ])('%s: they come with the finish event, and hold no Shorts', (name) => {
    const { pageData } = summarizeNavigation(fixtureData(name));
    expect(pageData).toHaveProperty('contents.twoColumnWatchNextResults.secondaryResults');
    expect(extractShortsShelves(pageData)).toEqual([]);
    expect(extractShelfItems(pageData)).toEqual([]);
  });
});
