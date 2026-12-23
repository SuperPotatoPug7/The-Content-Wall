/**
 * Hand-written stand-ins for raw YouTube captures, used by the unit tests and by the capture kit's
 * self-test. They follow the shapes recorded in ARCHITECTURE.md section 7 and are stuffed with
 * planted "private" values, so a test can prove that none of them survives sanitising.
 *
 * Nothing here was copied from YouTube. Every planted value carries the word CANARY or is listed
 * in `PLANTED`. Raw ids end in `Z`, which no real video id can (see tools/sanitizer/synth.ts).
 * A few values are assembled from pieces so that this file does not itself match the repository
 * scan in tools/sanitizer/forbidden.ts.
 */

export const CANARY = 'CANARY';

export const rawId = (n: number): string => `RAW-vid_${String(n).padStart(2, '0')}Z`;

const join = (...parts: string[]): string => parts.join('');

export const PLANTED = {
  email: join('canary.person', '@', 'example', '.com'),
  apiKey: join('AI', 'za', 'Sy', 'C'.repeat(33)),
  visitorData: join('Cgt', 'DQU5BUllWSVNJVE9S', 'KI', '%3D%3D'),
  remoteHost: [203, 0, 113, 77].join('.'),
  channelId: join('UC', 'canaryChannel', '0'.repeat(8), 'Z'),
  handle: join('@', 'canary_handle'),
  mediaUrl: join('https://rr1---sn-canary.googlevideo', '.com/', 'videoplayback', '?expire=1&sig=', CANARY),
  avatarUrl: join('https://yt3.ggpht', '.com/', CANARY, '-avatar=s88'),
  trackingParams: join('CA', 'kQ', CANARY, 'trackingParamsBlob0123456789abcdefABCDEF'),
} as const;

export const plantedValues = (): string[] => [CANARY, ...Object.values(PLANTED)];

export interface LockupOptions {
  /** `nested` is the shape in the plan; `flat` is the older one. */
  thumbnail?: 'nested' | 'flat' | 'none';
  english?: boolean;
}

export function rawLockup(n: number, options: LockupOptions = {}): Record<string, unknown> {
  const id = rawId(n);
  const source = {
    url: `https://i.ytimg.com/vi/${id}/oar2.jpg?sqp=${CANARY}sqp&rs=${CANARY}rs`,
    width: 405,
    height: 720,
  };
  const thumbnail = options.thumbnail ?? 'nested';
  return {
    entityId: `shorts-shelf-item-${id}`,
    accessibilityText:
      options.english === false
        ? `${CANARY} Titel ${n}, 2,6 Mio. Aufrufe – Short abspielen`
        : `${CANARY} title ${n}, 2.6 million views - play Short`,
    ...(thumbnail === 'nested'
      ? { thumbnailViewModel: { thumbnailViewModel: { image: { sources: [source] } } } }
      : {}),
    ...(thumbnail === 'flat' ? { thumbnail: { sources: [source] } } : {}),
    onTap: {
      innertubeCommand: {
        clickTrackingParams: PLANTED.trackingParams,
        commandMetadata: {
          webCommandMetadata: { url: `/shorts/${id}`, webPageType: 'WEB_PAGE_TYPE_SHORTS', rootVe: 37414 },
        },
        reelWatchEndpoint: {
          videoId: id,
          playerParams: `${CANARY}playerParams`,
          thumbnail: {
            thumbnails: [{ url: `https://i.ytimg.com/vi/${id}/frame0.jpg`, width: 1080, height: 1920 }],
          },
          overlay: {
            reelPlayerOverlayRenderer: {
              style: 'REEL_PLAYER_OVERLAY_STYLE_SHORTS',
              trackingParams: PLANTED.trackingParams,
            },
          },
          params: `${CANARY}params`,
          sequenceProvider: 'REEL_WATCH_SEQUENCE_PROVIDER_RPC',
          sequenceParams: `${CANARY}sequenceParams`,
          loggingContext: { vssLoggingContext: { serializedContextData: `${CANARY}context` } },
          ustreamerConfig: `${CANARY}ustreamer`,
        },
      },
    },
    inlinePlayerData: {
      onVisible: { innertubeCommand: { watchEndpoint: { videoId: id, playerParams: `${CANARY}inline` } } },
    },
    menuOnTap: {
      innertubeCommand: {
        showSheetCommand: { panelLoadingStrategy: { inlineContent: { title: `${CANARY} menu` } } },
      },
    },
    indexInCollection: n - 1,
    menuOnTapA11yLabel: 'More actions',
    overlayMetadata: {
      primaryText: { content: `${CANARY} title ${n}` },
      secondaryText: { content: `2.6M ${CANARY} views` },
    },
    loggingDirectives: { trackingParams: PLANTED.trackingParams, visibility: { types: '12' } },
  };
}

/** A row for a video. With `opens: 'reel'` it is a Short listed as a video: its link opens the Shorts player. */
export function rawVideoRenderer(n: number, opens: 'watch' | 'reel' = 'watch'): Record<string, unknown> {
  const id = rawId(n);
  return {
    videoId: id,
    thumbnail: {
      thumbnails: [{ url: `https://i.ytimg.com/vi/${id}/hq720.jpg?sqp=${CANARY}`, width: 720, height: 404 }],
    },
    title: {
      runs: [{ text: `${CANARY} long video ${n}` }],
      accessibility: { accessibilityData: { label: `${CANARY} label` } },
    },
    ownerText: {
      runs: [
        {
          text: `${CANARY} Channel`,
          navigationEndpoint: {
            browseEndpoint: { browseId: PLANTED.channelId, canonicalBaseUrl: `/${PLANTED.handle}` },
          },
        },
      ],
    },
    lengthText: { simpleText: '12:34' },
    viewCountText: { simpleText: `1,234,567 ${CANARY} views` },
    channelThumbnailSupportedRenderers: {
      channelThumbnailWithLinkRenderer: { thumbnail: { thumbnails: [{ url: PLANTED.avatarUrl }] } },
    },
    navigationEndpoint:
      opens === 'reel'
        ? {
            clickTrackingParams: PLANTED.trackingParams,
            commandMetadata: {
              webCommandMetadata: {
                url: `/shorts/${id}`,
                webPageType: 'WEB_PAGE_TYPE_SHORTS',
                rootVe: 37414,
              },
            },
            reelWatchEndpoint: { videoId: id, playerParams: `${CANARY}playerParams` },
          }
        : { watchEndpoint: { videoId: id }, clickTrackingParams: PLANTED.trackingParams },
    trackingParams: PLANTED.trackingParams,
  };
}

function rawVideoItem(n: number): Record<string, unknown> {
  return {
    richItemRenderer: {
      content: { videoRenderer: rawVideoRenderer(n) },
      trackingParams: PLANTED.trackingParams,
    },
  };
}

export function rawShortsShelf(
  firstItem: number,
  count: number,
  options: LockupOptions = {},
): Record<string, unknown> {
  return {
    richSectionRenderer: {
      content: {
        richShelfRenderer: {
          title: { runs: [{ text: `${CANARY} Shorts shelf title` }] },
          icon: { iconType: 'YOUTUBE_SHORTS_BRAND_24' },
          contents: Array.from({ length: count }, (_, i) => ({
            richItemRenderer: {
              content: { shortsLockupViewModel: rawLockup(firstItem + i, options) },
              trackingParams: PLANTED.trackingParams,
            },
          })),
          trackingParams: PLANTED.trackingParams,
          isTruncated: true,
          rowIndex: 1,
        },
      },
      trackingParams: PLANTED.trackingParams,
      fullBleed: false,
    },
  };
}

function rawResponseContext(): Record<string, unknown> {
  return {
    visitorData: PLANTED.visitorData,
    serviceTrackingParams: [
      {
        service: 'GFEEDBACK',
        params: [
          { key: 'logged_in', value: '1' },
          { key: 'e', value: `${CANARY}experiments` },
        ],
      },
    ],
    mainAppWebResponseContext: {
      datasyncId: `${CANARY}datasync||`,
      loggedOut: false,
      trackingParam: PLANTED.trackingParams,
    },
    webResponseContextExtensionData: { hasDecorated: true },
  };
}

export interface HomeOptions extends LockupOptions {
  /** Item counts of the Shorts shelves, in page order. */
  shelves?: number[];
}

/** `ytInitialData` of the home page: videos, Shorts shelves between them, one ordinary shelf, a continuation. */
export function rawHomeInitialData(options: HomeOptions = {}): Record<string, unknown> {
  const shelves = options.shelves ?? [9, 9];
  const contents: unknown[] = [];
  let video = 60;
  let short = 1;
  for (const count of shelves) {
    contents.push(rawVideoItem(video++), rawVideoItem(video++), rawVideoItem(video++));
    contents.push(rawShortsShelf(short, count, options));
    short += count;
  }
  contents.push({
    richSectionRenderer: {
      content: {
        richShelfRenderer: {
          title: { runs: [{ text: `${CANARY} breaking news` }] },
          contents: [rawVideoItem(video), rawVideoItem(video + 1)],
          trackingParams: PLANTED.trackingParams,
        },
      },
    },
  });
  contents.push({
    continuationItemRenderer: {
      trigger: 'CONTINUATION_TRIGGER_ON_ITEM_SHOWN',
      continuationEndpoint: {
        continuationCommand: {
          token: `${CANARY}continuationToken`,
          request: 'CONTINUATION_REQUEST_TYPE_BROWSE',
        },
      },
    },
  });
  return {
    responseContext: rawResponseContext(),
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              selected: true,
              content: {
                richGridRenderer: {
                  contents,
                  trackingParams: PLANTED.trackingParams,
                  targetId: 'browse-feedFEwhat_to_watch',
                },
              },
              tabIdentifier: 'FEwhat_to_watch',
              trackingParams: PLANTED.trackingParams,
            },
          },
        ],
      },
    },
    header: { feedTabbedHeaderRenderer: { title: { runs: [{ text: `${CANARY} Home` }] } } },
    trackingParams: PLANTED.trackingParams,
    topbar: {
      desktopTopbarRenderer: {
        topbarButtons: [
          {
            topbarMenuButtonRenderer: {
              avatar: {
                thumbnails: [{ url: PLANTED.avatarUrl }],
                accessibility: { accessibilityData: { label: `${CANARY} Person` } },
              },
              menuRequest: { signalServiceEndpoint: { signal: 'GET_ACCOUNT_MENU' } },
            },
          },
        ],
        accountName: `${CANARY} Person`,
        email: PLANTED.email,
      },
    },
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [
          { entityKey: `${CANARY}entity`, payload: { subscriptionStateEntity: { subscribed: true } } },
        ],
      },
    },
  };
}

/** The home page of a browser without watch history: a prompt where the feed would be, and no video. */
export function rawEmptyHomeData(): Record<string, unknown> {
  return {
    responseContext: rawResponseContext(),
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              selected: true,
              content: {
                richGridRenderer: {
                  contents: [
                    {
                      richSectionRenderer: {
                        content: {
                          feedNudgeRenderer: {
                            title: { runs: [{ text: `${CANARY} try searching to get started` }] },
                            subtitle: { runs: [{ text: `${CANARY} start watching videos` }] },
                            trackingParams: PLANTED.trackingParams,
                          },
                        },
                      },
                    },
                  ],
                  trackingParams: PLANTED.trackingParams,
                },
              },
              tabIdentifier: 'FEwhat_to_watch',
            },
          },
        ],
      },
    },
    trackingParams: PLANTED.trackingParams,
  };
}

export interface SearchOptions {
  /** Item counts of the Shorts shelves, in page order. */
  shelves?: number[];
  /** Numbers of the ordinary videos listed, in page order. */
  videos?: number[];
  /** Numbers of the Shorts that are listed as video rows. */
  shortRows?: number[];
}

/**
 * `ytInitialData` of a search page: video rows, Shorts shelves (`gridShelfViewModel`) between them,
 * and Shorts listed as if they were videos.
 */
/** Search results give every Shorts item a field whose name suggests a duration (seen live 2026-12-23). */
export const SEARCH_INLINE_SECONDS = 30;

export function rawSearchData(options: SearchOptions = {}): Record<string, unknown> {
  const shelves = options.shelves ?? [5, 5, 5];
  const videos = [...(options.videos ?? [60, 62, 63, 64, 65, 66])];
  const shortRows = [...(options.shortRows ?? [55, 56, 57])];
  const contents: unknown[] = [];
  let short = 1;
  for (const count of shelves) {
    for (const n of videos.splice(0, 2)) contents.push({ videoRenderer: rawVideoRenderer(n) });
    contents.push({
      gridShelfViewModel: {
        contents: Array.from({ length: count }, (_, i) => ({
          shortsLockupViewModel: {
            ...rawLockup(short + i),
            inlinePlayerData: {
              onVisible: {
                innertubeCommand: {
                  watchEndpoint: { videoId: rawId(short + i), playerParams: `${CANARY}inline` },
                },
              },
              maxPlaybackLengthSec: SEARCH_INLINE_SECONDS,
            },
            badge: { badgeViewModel: { badgeText: `${CANARY} badge` } },
            stackedFrameData: { frameUrl: `https://i.ytimg.com/vi/${rawId(short + i)}/frame.jpg` },
            titleTruncationStyle: 'SHORTS_LOCKUP_TITLE_TRUNCATION_STYLE_TWO_LINE',
          },
        })),
        header: { gridShelfHeaderViewModel: { title: { content: `${CANARY} Shorts` } } },
        contentAspectRatio: 'GRID_SHELF_CONTENT_ASPECT_RATIO_TWO_BY_THREE',
        enableVerticalExpansion: true,
        minCollapsedItemCount: 5,
        showMoreButton: {
          buttonViewModel: { title: `${CANARY} More`, trackingParams: PLANTED.trackingParams },
        },
        showLessButton: {
          buttonViewModel: { title: `${CANARY} Less`, trackingParams: PLANTED.trackingParams },
        },
        loggingDirectives: { trackingParams: PLANTED.trackingParams },
      },
    });
    short += count;
    const row = shortRows.shift();
    if (row !== undefined) contents.push({ videoRenderer: rawVideoRenderer(row, 'reel') });
  }
  // A page without a shelf lists its Shorts as rows only (seen live 2026-12-23, signed out).
  for (const n of shortRows) contents.push({ videoRenderer: rawVideoRenderer(n, 'reel') });
  for (const n of videos) contents.push({ videoRenderer: rawVideoRenderer(n) });
  return {
    responseContext: rawResponseContext(),
    estimatedResults: '1234567',
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              { itemSectionRenderer: { contents, trackingParams: PLANTED.trackingParams } },
              {
                continuationItemRenderer: {
                  continuationEndpoint: { continuationCommand: { token: `${CANARY}continuationToken` } },
                },
              },
            ],
            trackingParams: PLANTED.trackingParams,
          },
        },
      },
    },
    header: { searchHeaderRenderer: { chipBar: { chipCloudRenderer: { chips: [] } } } },
    refinements: [`${CANARY} refinement one`, `${CANARY} refinement two`],
    trackingParams: PLANTED.trackingParams,
  };
}

export interface PlayerOptions {
  id?: number;
  lengthSeconds?: number;
  /** `undefined` leaves the flag out, as some responses do. */
  shortsEligible?: boolean | undefined;
  vertical?: boolean;
  status?: string;
  ads?: boolean;
}

/** A player response: the watch page's `ytInitialPlayerResponse` and the answer of the player endpoint. */
export function rawPlayerResponse(options: PlayerOptions = {}): Record<string, unknown> {
  const id = rawId(options.id ?? 1);
  const vertical = options.vertical ?? true;
  const [width, height] = vertical ? [360, 640] : [640, 360];
  const length = options.lengthSeconds ?? 21;
  const shortsEligible = 'shortsEligible' in options ? options.shortsEligible : true;
  return {
    responseContext: rawResponseContext(),
    playabilityStatus: {
      status: options.status ?? 'OK',
      playableInEmbed: true,
      contextParams: `${CANARY}contextParams`,
      miniplayer: { miniplayerRenderer: { playbackMode: 'PLAYBACK_MODE_ALLOW' } },
    },
    streamingData: {
      expiresInSeconds: '21540',
      formats: [
        {
          itag: 18,
          url: PLANTED.mediaUrl,
          mimeType: 'video/mp4',
          width,
          height,
          quality: 'medium',
          approxDurationMs: String(length * 1000),
        },
      ],
      adaptiveFormats: [
        {
          itag: 247,
          url: PLANTED.mediaUrl,
          mimeType: 'video/webm',
          width: width * 2,
          height: height * 2,
          signatureCipher: `${CANARY}cipher`,
        },
        { itag: 251, url: PLANTED.mediaUrl, mimeType: 'audio/webm', audioQuality: 'AUDIO_QUALITY_MEDIUM' },
      ],
      serverAbrStreamingUrl: PLANTED.mediaUrl,
    },
    ...(options.ads
      ? {
          adPlacements: [
            { adPlacementRenderer: { config: { adPlacementConfig: { kind: 'AD_PLACEMENT_KIND_START' } } } },
          ],
          playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
        }
      : {}),
    playbackTracking: {
      videostatsPlaybackUrl: { baseUrl: `https://s.youtube.com/api/stats/playback?cl=1&ei=${CANARY}` },
    },
    videoDetails: {
      videoId: id,
      title: `${CANARY} video title`,
      lengthSeconds: String(length),
      keywords: [`${CANARY} keyword`],
      channelId: PLANTED.channelId,
      isOwnerViewing: false,
      shortDescription: `${CANARY} description with ${PLANTED.email}`,
      isCrawlable: true,
      thumbnail: {
        thumbnails: [{ url: `https://i.ytimg.com/vi/${id}/hq2.jpg?sqp=${CANARY}`, width: 480, height: 360 }],
      },
      allowRatings: true,
      viewCount: '2612345',
      author: `${CANARY} Channel`,
      isPrivate: false,
      isUnpluggedCorpus: false,
      isLiveContent: false,
    },
    microformat: {
      playerMicroformatRenderer: {
        thumbnail: {
          thumbnails: [{ url: `https://i.ytimg.com/vi/${id}/oar2.jpg`, width: 1080, height: 1920 }],
        },
        embed: { iframeUrl: `https://www.youtube.com/embed/${id}`, width: 1080, height: 1920 },
        title: { simpleText: `${CANARY} video title` },
        description: { simpleText: `${CANARY} description` },
        lengthSeconds: String(length),
        ownerProfileUrl: `http://www.youtube.com/${PLANTED.handle}`,
        externalChannelId: PLANTED.channelId,
        isFamilySafe: true,
        availableCountries: ['CA', 'US'],
        isUnlisted: false,
        viewCount: '2612345',
        category: `${CANARY} category`,
        publishDate: '2026-11-30T08:00:00-08:00',
        ownerChannelName: `${CANARY} Channel`,
        ...(shortsEligible === undefined ? {} : { isShortsEligible: shortsEligible }),
        externalVideoId: id,
      },
    },
    trackingParams: PLANTED.trackingParams,
    attestation: { playerAttestationRenderer: { challenge: `${CANARY}challenge` } },
  };
}

/** `ytInitialData` of a watch page: the sidebar with ordinary recommendations and one Shorts shelf. */
export function rawWatchNextData(
  options: { shelf?: number; firstShort?: number } = {},
): Record<string, unknown> {
  const shelf = options.shelf ?? 4;
  const firstShort = options.firstShort ?? 30;
  const compact = (n: number): Record<string, unknown> => ({
    compactVideoRenderer: {
      videoId: rawId(n),
      title: { simpleText: `${CANARY} recommendation ${n}` },
      longBylineText: { runs: [{ text: `${CANARY} Channel` }] },
      navigationEndpoint: { watchEndpoint: { videoId: rawId(n) } },
    },
  });
  const results: unknown[] = [compact(80), compact(81)];
  if (shelf > 0) {
    results.push({
      reelShelfRenderer: {
        title: { runs: [{ text: `${CANARY} sidebar Shorts` }] },
        items: Array.from({ length: shelf }, (_, i) => ({
          shortsLockupViewModel: rawLockup(firstShort + i),
        })),
        trackingParams: PLANTED.trackingParams,
        icon: { iconType: 'YOUTUBE_SHORTS_BRAND_24' },
      },
    });
  }
  results.push(compact(82), {
    continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: `${CANARY}token` } } },
  });
  return {
    responseContext: rawResponseContext(),
    contents: {
      twoColumnWatchNextResults: {
        results: {
          results: {
            contents: [
              { videoPrimaryInfoRenderer: { title: { runs: [{ text: `${CANARY} video title` }] } } },
            ],
          },
        },
        secondaryResults: { secondaryResults: { results, trackingParams: PLANTED.trackingParams } },
        autoplay: {
          autoplay: { sets: [{ mode: 'NORMAL', autoplayVideo: { watchEndpoint: { videoId: rawId(80) } } }] },
        },
      },
    },
    currentVideoEndpoint: { watchEndpoint: { videoId: rawId(1) } },
    trackingParams: PLANTED.trackingParams,
  };
}

function rawEndpoint(kind: 'watch' | 'shorts' | 'home', id: string): Record<string, unknown> {
  if (kind === 'home') {
    return {
      clickTrackingParams: PLANTED.trackingParams,
      commandMetadata: {
        webCommandMetadata: {
          url: '/',
          webPageType: 'WEB_PAGE_TYPE_BROWSE',
          rootVe: 3854,
          apiUrl: '/youtubei/v1/browse',
        },
      },
      browseEndpoint: { browseId: 'FEwhat_to_watch' },
    };
  }
  if (kind === 'shorts') {
    return {
      clickTrackingParams: PLANTED.trackingParams,
      commandMetadata: {
        webCommandMetadata: { url: `/shorts/${id}`, webPageType: 'WEB_PAGE_TYPE_SHORTS', rootVe: 37414 },
      },
      reelWatchEndpoint: {
        videoId: id,
        playerParams: `${CANARY}playerParams`,
        sequenceParams: `${CANARY}sequence`,
      },
    };
  }
  return {
    clickTrackingParams: PLANTED.trackingParams,
    commandMetadata: {
      webCommandMetadata: {
        url: `/watch?v=${id}&pp=${CANARY}pp`,
        webPageType: 'WEB_PAGE_TYPE_WATCH',
        rootVe: 3832,
      },
    },
    watchEndpoint: {
      videoId: id,
      params: `${CANARY}params`,
      playerParams: `${CANARY}playerParams`,
      watchEndpointSupportedOnesieConfig: {
        html5PlaybackOnesieConfig: { commonConfig: { url: PLANTED.mediaUrl } },
      },
    },
  };
}

export function rawNavStart(kind: 'watch' | 'shorts' | 'home', n = 1): Record<string, unknown> {
  const id = rawId(n);
  const url = kind === 'home' ? '/' : kind === 'shorts' ? `/shorts/${id}` : `/watch?v=${id}&pp=${CANARY}pp`;
  return {
    endpoint: rawEndpoint(kind, id),
    pageType: kind === 'home' ? 'browse' : kind,
    url,
    reload: false,
    noProgressBar: false,
  };
}

export function rawNavFinish(
  kind: 'watch' | 'home',
  options: PlayerOptions & { fromHistory?: boolean } = {},
): Record<string, unknown> {
  const id = rawId(options.id ?? 1);
  const endpoint = rawEndpoint(kind, id);
  const url = kind === 'home' ? '/' : `/watch?v=${id}&pp=${CANARY}pp`;
  return {
    endpoint,
    pageType: kind === 'home' ? 'browse' : 'watch',
    fromHistory: options.fromHistory ?? false,
    navigationDoneMs: 1234.5,
    response: {
      rootVe: kind === 'home' ? 3854 : 3832,
      url,
      endpoint,
      page: kind === 'home' ? 'browse' : 'watch',
      ...(kind === 'watch'
        ? { playerResponse: rawPlayerResponse(options), response: rawWatchNextData() }
        : { response: rawHomeInitialData() }),
      expirationTime: 1790000000000,
      csn: `${CANARY}csn`,
    },
  };
}
