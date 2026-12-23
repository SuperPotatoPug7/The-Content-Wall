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
  isVideoId,
  probe,
  SELECTORS,
  summarizeNavigation,
} from '../src/yt/adapters.ts';
import { SYNTH_VIDEO_ID_SOURCE } from '../tools/sanitizer/synth.ts';
import { fixtureData, fixtureNames, loadFixture, mountSkeleton } from './helpers/fixtures.ts';

const SYNTHETIC_ID = new RegExp(`^${SYNTH_VIDEO_ID_SOURCE}$`);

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
    expect(new Set(items.map((item) => item.videoId)).size).toBe(items.length);
    for (const item of items) {
      expect(isVideoId(item.videoId)).toBe(true);
      expect(item.videoId).toMatch(SYNTHETIC_ID);
      expect(item.title).toMatch(/^synthetic title [0-9]+$/);
      expect(item.viewsText).toBeUndefined();
      expect(item.thumbnail.length).toBeGreaterThan(0);
      for (const source of item.thumbnail) expect(source.height).toBeGreaterThan(source.width);
    }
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

  it('going back in history: the finish event says so and brings the page data with it', () => {
    const back = summarizeNavigation(fixtureData('inapp-back-nav-finish.logged-out.nav-detail'));
    expect(back).toMatchObject({ pageType: 'search', fromHistory: true, url: '/results', videoId: null });
    const fromPage = extractShelfItems(fixtureData('search.logged-out.initial-data'), 100);
    expect(extractShelfItems(back.pageData, 100)).toHaveLength(fromPage.length);
  });
});
