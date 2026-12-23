/**
 * Page script of the mock YouTube (see mock-youtube.ts). It gives the capture kit the page
 * behaviour its run depends on: the navigation events, in-page navigation that reuses one
 * <video> element, a guide that opens, a shelf that expands, an ad before some videos, and an
 * advance to another video when one ends with Autoplay on.
 *
 * Hand-written for the self-test. Nothing in it comes from YouTube.
 */
(() => {
  'use strict';

  const app = document.querySelector('ytd-app');
  const manager = document.querySelector('ytd-page-manager');
  const NEXT_AFTER_END = '/watch?v=RAW-vid_80Z';
  let page = window.__mockPage;
  let navigations = 0;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const fire = (type, detail) =>
    app.dispatchEvent(new CustomEvent(type, { bubbles: true, composed: true, detail }));

  const kindOf = (path) =>
    path.startsWith('/watch') ? 'watch' : path.startsWith('/results') ? 'search' : 'browse';

  function endpointFor(path, videoId) {
    if (kindOf(path) === 'search') {
      return {
        clickTrackingParams: 'CANARYclick',
        commandMetadata: {
          webCommandMetadata: { url: path, webPageType: 'WEB_PAGE_TYPE_SEARCH', rootVe: 4724 },
        },
        searchEndpoint: { query: 'CANARY query' },
      };
    }
    if (videoId) {
      return {
        clickTrackingParams: 'CANARYclick',
        commandMetadata: {
          webCommandMetadata: { url: path, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 },
        },
        watchEndpoint: { videoId, params: 'CANARYparams' },
      };
    }
    return {
      clickTrackingParams: 'CANARYclick',
      commandMetadata: {
        webCommandMetadata: {
          url: path,
          webPageType: 'WEB_PAGE_TYPE_BROWSE',
          rootVe: 3854,
          apiUrl: '/youtubei/v1/browse',
        },
      },
      browseEndpoint: { browseId: path === '/' ? 'FEwhat_to_watch' : 'FEsubscriptions' },
    };
  }

  function responseFor(current, path, endpoint) {
    return {
      page: current.kind === 'watch' ? 'watch' : current.kind === 'search' ? 'search' : 'browse',
      url: path,
      endpoint,
      response: current.data,
      ...(current.player ? { playerResponse: current.player } : {}),
      rootVe: current.kind === 'watch' ? 3832 : 3854,
      expirationTime: 1790000000000,
      csn: 'CANARYcsn',
    };
  }

  // --- Player ---------------------------------------------------------------------------------

  function setupPlayer() {
    const root = document.querySelector('#movie_player');
    if (!root || root.dataset.mockReady) return;
    root.dataset.mockReady = '1';
    const video = root.querySelector('video');
    // The Autoplay switch: a press flips it, and the browser remembers it for the pages that follow.
    const autoplay = root.querySelector('.ytp-autonav-toggle-button');
    const remembered = localStorage.getItem('mock-autoplay');
    if (remembered !== null) autoplay.setAttribute('aria-checked', remembered);
    autoplay.closest('button').addEventListener('click', () => {
      const next = autoplay.getAttribute('aria-checked') === 'true' ? 'false' : 'true';
      autoplay.setAttribute('aria-checked', next);
      localStorage.setItem('mock-autoplay', next);
    });
    const showingAd = () => root.classList.contains('ad-showing');
    root.getPlayerState = () => (video.ended ? 0 : video.paused ? 2 : 1);
    root.getAdState = () => (showingAd() ? 1 : -1);
    root.getVideoData = () => ({
      video_id: showingAd() ? 'CANARY-ad-id' : page.videoId,
      title: 'CANARY video title',
      author: 'CANARY Channel',
    });
    video.addEventListener('ended', () => {
      if (showingAd()) {
        // The ad is over: the same element goes on to play the page's own video.
        root.classList.remove('ad-showing', 'ad-interrupting');
        root.querySelector('.ytp-ad-module').replaceChildren();
        video.src = `/media/${page.clip}.webm`;
        video.play().catch(() => {});
        return;
      }
      const serial = navigations;
      const autoplayOn =
        root.querySelector('.ytp-autonav-toggle-button')?.getAttribute('aria-checked') === 'true';
      if (!autoplayOn) return;
      // What a looping Short must never reach: the page moves on by itself.
      setTimeout(() => {
        if (serial === navigations && video.ended) navigate(NEXT_AFTER_END);
      }, 1500);
    });
    video.play().catch(() => {});
  }

  // --- In-page navigation ---------------------------------------------------------------------

  function render(next) {
    // A list page: home, subscriptions or search results.
    const browse = manager.querySelector('ytd-browse, ytd-search');
    const watch = manager.querySelector('ytd-watch-flexy');
    if (next.kind === 'watch') {
      if (browse) browse.hidden = true;
      if (!watch) {
        manager.insertAdjacentHTML('beforeend', next.html);
        setupPlayer();
        return;
      }
      // The watch page and its <video> element are reused, as on YouTube.
      const fresh = new DOMParser().parseFromString(next.html, 'text/html');
      watch.hidden = false;
      watch.setAttribute('video-id', next.videoId);
      watch.querySelector('#related').replaceChildren(...fresh.querySelector('#related').childNodes);
      const video = watch.querySelector('video');
      video.src = `/media/${next.clip}.webm`;
      video.play().catch(() => {});
      return;
    }
    if (watch) {
      watch.hidden = true;
      watch.querySelector('video').pause();
    }
    if (browse) browse.remove();
    manager.insertAdjacentHTML('afterbegin', next.html);
  }

  async function navigate(url, { fromHistory = false, push = true } = {}) {
    navigations += 1;
    const serial = navigations;
    const target = new URL(url, location.origin);
    const path = `${target.pathname}${target.search}`;
    const videoId = target.pathname === '/watch' ? target.searchParams.get('v') : null;
    const endpoint = endpointFor(path, videoId);
    const pageType = kindOf(path);
    fire('yt-navigate-start', { endpoint, pageType, url: path, reload: false, noProgressBar: false });
    if (push) history.pushState({ mock: serial }, '', path);
    const answer = await fetch(`/mock/page?url=${encodeURIComponent(path)}`);
    if (!answer.ok) {
      fire('yt-navigate-error', { url: path });
      return;
    }
    const next = await answer.json();
    if (serial !== navigations) return;
    page = next;
    fire('yt-page-data-fetched', { pageData: responseFor(next, path, endpoint) });
    render(next);
    // Playback starts before the page announces what it is: the harder order for a classifier.
    await wait(150);
    if (serial !== navigations) return;
    fire('yt-navigate-finish', {
      endpoint,
      pageType,
      fromHistory,
      navigationDoneMs: performance.now(),
      response: responseFor(next, path, endpoint),
    });
    fire('yt-page-data-updated', { pageType });
  }

  document.addEventListener('click', (event) => {
    const button =
      event.target instanceof Element ? event.target.closest('.expand-collapse-button button') : null;
    if (button) {
      const shelf = button.closest('ytd-rich-shelf-renderer');
      const expanded = shelf.toggleAttribute('is-show-more-expanded');
      [...shelf.querySelectorAll('#contents > ytd-rich-item-renderer')].forEach((item, index) => {
        if (index >= 5) item.hidden = !expanded;
      });
      return;
    }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey)
      return;
    const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
    const href = anchor?.getAttribute('href') ?? '';
    if (href === '/' || href === '/feed/subscriptions' || href.startsWith('/watch')) {
      event.preventDefault();
      navigate(href);
    }
  });

  window.addEventListener('popstate', () =>
    navigate(`${location.pathname}${location.search}`, { fromHistory: true, push: false }),
  );

  // YouTube's own elements ask for a navigation with this event.
  app.addEventListener('yt-navigate', (event) => {
    const url = event.detail?.endpoint?.commandMetadata?.webCommandMetadata?.url;
    if (typeof url === 'string') navigate(url);
  });

  // --- Guide ----------------------------------------------------------------------------------

  const wideLayout = document.documentElement.dataset.mockGuide === 'wide';

  // YouTube's elements carry their data as a property; the kit reads the Shorts entry from it.
  function giveData(scope) {
    for (const entry of scope.querySelectorAll('ytd-guide-entry-renderer, ytd-mini-guide-entry-renderer')) {
      const anchor = entry.querySelector('a');
      const href = anchor.getAttribute('href');
      const shorts = entry.hasAttribute('data-mock-shorts');
      const common = {
        formattedTitle: { simpleText: anchor.textContent },
        trackingParams: 'CANARYtracking',
        accessibility: { accessibilityData: { label: anchor.textContent } },
      };
      if (shorts && href === null) {
        // The wide layout's Shorts entry: not a link. Its data holds a service endpoint, no navigation endpoint.
        entry.data = {
          ...common,
          icon: { iconType: 'TAB_SHORTS_CAIRO' },
          isPrimary: true,
          serviceEndpoint: {
            clickTrackingParams: 'CANARYclick',
            commandMetadata: {
              webCommandMetadata: { url: '/shorts/', webPageType: 'WEB_PAGE_TYPE_SHORTS', rootVe: 37414 },
            },
            reelWatchEndpoint: {
              inputType: 'REEL_WATCH_INPUT_TYPE_SEEDLESS',
              params: 'CANARYparams',
              playerParams: 'CANARYplayerParams',
              sequenceProvider: 'REEL_WATCH_SEQUENCE_PROVIDER_RPC',
            },
          },
        };
        continue;
      }
      entry.data = {
        ...common,
        icon: { iconType: shorts ? 'TAB_SHORTS' : href === '/' ? 'WHAT_TO_WATCH' : 'SUBSCRIPTIONS' },
        navigationEndpoint: shorts
          ? {
              commandMetadata: {
                webCommandMetadata: { url: '/shorts/', webPageType: 'WEB_PAGE_TYPE_SHORTS', rootVe: 37414 },
              },
              reelWatchEndpoint: { sequenceProvider: 'REEL_WATCH_SEQUENCE_PROVIDER_RPC' },
            }
          : {
              commandMetadata: { webCommandMetadata: { url: href, webPageType: 'WEB_PAGE_TYPE_BROWSE' } },
              browseEndpoint: { browseId: href === '/' ? 'FEwhat_to_watch' : 'FEsubscriptions' },
            },
      };
    }
  }

  document.querySelector('#guide-button').addEventListener('click', () => {
    const drawer = document.querySelector('#guide');
    drawer.hidden = !drawer.hidden;
    if (!wideLayout) return;
    // The narrow guide is built the first time it is needed, and shown while the wide one is closed.
    const narrow = document.querySelector('ytd-mini-guide-renderer');
    const template = document.querySelector('#mock-mini-guide');
    if (template) {
      narrow.querySelector('#items').append(template.content.cloneNode(true));
      template.remove();
      giveData(narrow);
    }
    narrow.hidden = !drawer.hidden;
  });

  giveData(document);

  // --- First load -----------------------------------------------------------------------------

  setupPlayer();
  history.replaceState({ mock: 0, entryTime: Date.now() }, '', location.href);
  setTimeout(() => {
    const path = `${location.pathname}${location.search}`;
    const endpoint = endpointFor(path, page.videoId);
    const current = { kind: page.kind, data: window.ytInitialData, player: window.ytInitialPlayerResponse };
    fire('yt-navigate-finish', {
      endpoint,
      pageType: kindOf(path),
      fromHistory: false,
      response: responseFor(current, path, endpoint),
    });
    fire('yt-page-data-updated', { pageType: kindOf(path) });
  }, 60);
})();
