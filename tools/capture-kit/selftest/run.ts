/**
 * Self-test of the capture kit: the whole run, in a real browser, against the mock YouTube.
 *
 *   npm run kit:selftest
 *   npm run kit:selftest -- --only redirected     # one run, while working on it
 *
 * The mock's pages are full of planted "private" values. The test passes only if the kit's run
 * completes, finds what the mock holds, and the report contains none of the planted values.
 *
 * Seven runs: the lab build signed out in a browser without history (empty home page, so the run
 * searches; then the redirect-rule probe), the owner build signed in (a home page with Shorts), the
 * owner build signed out, the owner build on a network whose watch pages are redirected to another
 * site, a run that is ended with the "Stop" button, and the two things the owner's first signed-out
 * run met: a search page that lists its Shorts as ordinary rows only, in a browser whose Autoplay is
 * off, and a browser that blocks ads.
 *
 * The owner build is driven the way the owner drives it: the run starts with the "Start capture"
 * button on the kit's page, and the report is the file that "Download report" hands out.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildCaptureKit } from '../../../scripts/build-capture-kit.ts';
import { PLANTED, rawId } from '../../../test/helpers/raw-samples.ts';
import { checkFixtureText } from '../../sanitizer/check.ts';
import { serializeFixture } from '../../sanitizer/fixture.ts';
import {
  downloadReport,
  kitPageState,
  launchKit,
  probeUrl,
  runKit,
  sameReport,
  setRules,
  type KitSession,
  type ProbeResult,
} from '../lab/session.ts';
import { guardExport } from '../src/guard.ts';
import { PHASES, type KitReport, type RunMode } from '../src/protocol.ts';
import { OFFSITE_HOST, startMock } from './mock-youtube.ts';

/** `--only <part of a run's name>` makes that run alone. */
const only = parseArgs({ options: { only: { type: 'string' } } }).values.only;

const failures: string[] = [];
const check = (scenario: string, name: string, ok: boolean, detail = ''): void => {
  if (!ok) failures.push(`${scenario}: ${name}${detail === '' ? '' : ` (${detail})`}`);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the report's spike section is loose JSON
type Loose = any;

function countRefusals(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((sum, entry) => sum + countRefusals(entry), 0);
  if (typeof value !== 'object' || value === null) return 0;
  let found = 'refusedByGuard' in value ? 1 : 0;
  for (const child of Object.values(value)) found += countRefusals(child);
  return found;
}

/** Names of the planted values found in `text`. The names, not the values. */
function leaksIn(text: string): string[] {
  const found: string[] = [];
  for (const [name, value] of Object.entries(PLANTED))
    if (text.includes(value)) found.push(`planted ${name}`);
  if (/canary/i.test(text)) found.push('canary text');
  if (/RAW-vid_[0-9]{2}Z/.test(text)) found.push('raw video id');
  return found;
}

interface Scenario {
  name: string;
  mode: RunMode;
  session: 'logged-in' | 'logged-out';
  /** The home page has a feed with Shorts shelves; otherwise it is empty and the run searches. */
  feed: boolean;
  guide: 'classic' | 'wide';
  /** Full loads of watch pages lead to another site, so the steps that need one are given up. */
  watchRedirect: boolean;
  /** Probe the redirect rules afterwards (lab build). */
  routing: boolean;
  /** Press "Stop" this long after the start. The run then ends early and its report stays open. */
  stopAfterMs?: number;
  /** The search page has no Shorts shelf: its Shorts are ordinary rows, and it lists two ordinary videos. */
  rowsOnly?: boolean;
  /** The Autoplay switch is off when the run starts. */
  autoplayOff?: boolean;
  /** The browser blocks ads. */
  adBlock?: boolean;
}

const GIVEN_UP: readonly string[] = ['watch-short', 'cold-short', 'cold-long'];

function expectedPhases(scenario: Scenario): string[] {
  return PHASES.filter((phase) => {
    if (phase === 'done') return false;
    if (phase === 'search') return !scenario.feed || scenario.mode === 'lab';
    return !(scenario.watchRedirect && GIVEN_UP.includes(phase));
  });
}

function expectedFixtures(scenario: Scenario): string[] {
  const names = ['home-grid.S.dom', 'guide-expanded.S.dom', 'guide-mini.S.dom'];
  if (scenario.feed) names.push('home.S.initial-data', 'home-inapp.S.initial-data');
  if (!scenario.feed || scenario.mode === 'lab') names.push('search.S.initial-data', 'search-results.S.dom');
  if (scenario.session === 'logged-in')
    names.push('subscriptions.S.initial-data', 'subscriptions-grid.S.dom');
  names.push(
    'inapp-long-nav-start.S.nav-detail',
    'inapp-long-nav-finish.S.nav-detail',
    'watch-long-inapp.S.player-response',
    'watch-long-inapp.S.initial-data',
    'watch-long-page.S.dom',
    'inapp-back-nav-finish.S.nav-detail',
    'inapp-short-nav-finish.S.nav-detail',
    'watch-short-inapp.S.player-response',
    'watch-short-inapp.S.initial-data',
    'watch-short-inapp-page.S.dom',
    'inapp-home-nav-finish.S.nav-detail',
  );
  if (!scenario.watchRedirect)
    names.push(
      'watch-short.S.player-response',
      'watch-short.S.initial-data',
      'watch-short-page.S.dom',
      'watch-short-nav-finish.S.nav-detail',
      'cold-short-nav-finish.S.nav-detail',
      'watch-short-unmarked.S.player-response',
      'watch-long.S.player-response',
      'watch-long.S.initial-data',
      'watch-long-cold-page.S.dom',
    );
  return names.map((name) => name.replace('.S.', `.${scenario.session}.`));
}

function checkReport(scenario: Scenario, report: KitReport | undefined): void {
  const name = scenario.name;
  if (report === undefined) {
    check(name, 'the run produced a report', false);
    return;
  }
  const text = JSON.stringify(report);
  check(name, 'the run completed', report.run.completed);
  check(
    name,
    'the expected steps ran',
    report.run.phases.join(',') === expectedPhases(scenario).join(','),
    report.run.phases.join(','),
  );
  check(name, 'the session was recognised', report.run.session === scenario.session, report.run.session);
  check(name, 'no planted value in the report', leaksIn(text).length === 0, leaksIn(text).join(', '));
  check(
    name,
    'the report matches no forbidden pattern',
    guardExport(report, null).ok,
    guardExport(report, null).reasons.join(', '),
  );
  check(
    name,
    'the guard refused nothing',
    countRefusals(report.spikes) === 0,
    `${countRefusals(report.spikes)} refusals`,
  );
  // A signed-out run that saw no advertisement says so, and says what the page data showed of one.
  const wanted: string[] = [];
  if (scenario.watchRedirect) {
    wanted.push(...GIVEN_UP.map((phase) => `${phase}: given up, its page left www.youtube.com`));
    wanted.push('no advertisement played in 2 video(s), and the page data announced none');
  }
  if (scenario.adBlock)
    wanted.push(
      'no advertisement played in 6 video(s), and ad fields of the page data had been emptied or replaced, which is what an ad blocker does: the ad check needs a browser without one',
    );
  check(
    name,
    wanted.length === 0 ? 'no notes' : 'the notes say what was given up or not seen, and nothing else',
    report.errors.join(' | ') === wanted.join(' | '),
    report.errors.join(' | '),
  );

  for (const fixture of report.fixtures) {
    const problems = checkFixtureText(serializeFixture({ _fixture: fixture.header, data: fixture.data }));
    check(
      name,
      `fixture ${fixture.name} passes the fixture check`,
      problems.length === 0,
      problems
        .slice(0, 3)
        .map((problem) => `${problem.where}: ${problem.rule}`)
        .join('; '),
    );
  }
  const names = new Set(report.fixtures.map((fixture) => fixture.name));
  for (const wanted of expectedFixtures(scenario)) check(name, `fixture ${wanted} exists`, names.has(wanted));

  const s = report.spikes as Loose;
  const is = (what: string, actual: unknown, wanted: unknown): void =>
    check(name, what, actual === wanted, `got ${JSON.stringify(actual)}`);
  const answered = (what: string, round: Loose): void =>
    check(
      name,
      what,
      round !== undefined && round.ok === round.requests && round.requests > 0,
      JSON.stringify(round),
    );

  // --- Home, and the search that replaces it when the home page is empty ---
  is('home: the page element says which page it is', s.home?.dom?.probe?.homePage, 1);
  if (scenario.feed) {
    is('home: 18 Shorts in the page data', s.home?.pageData?.lockups, 18);
    is(
      'home: two Shorts shelves in the page data',
      s.home?.pageData?.shelves?.filter((shelf: Loose) => shelf.iconType === 'YOUTUBE_SHORTS_BRAND_24')
        .length,
      2,
    );
    is('home: shelf selector matches both shelves', s.home?.dom?.probe?.homeShelf, 2);
    is('home: tile link selector matches every tile', s.home?.dom?.probe?.shortsTileLink, 18);
    is('home: show more found', s.home?.showMore?.button, true);
    is('home: 5 tiles shown before show more', s.home?.showMore?.before?.displayed, 5);
    is('home: 9 tiles shown after show more', s.home?.showMore?.after?.displayed, 9);
    is(
      'home: show more made no request',
      s.home?.showMore?.after?.browseRequests,
      s.home?.showMore?.before?.browseRequests,
    );
    is('home: shelf put back', s.home?.showMore?.restoredTo, 5);
    answered('home: endpoint benchmark answered', s.home?.benchmark?.endpoint?.[0]);
    answered('home: HTML benchmark answered', s.home?.benchmark?.html?.[0]);
  } else {
    is('home: no Shorts in the page data', s.home?.pageData?.lockups, 0);
    is('home: no shelf on the page', s.home?.dom?.probe?.homeShelf, 0);
    is('home: the grid is there all the same', s.home?.dom?.probe?.homeGrid, 1);
    is('home: no benchmark without Shorts', s.home?.benchmark, undefined);
  }
  if (!scenario.feed && scenario.rowsOnly) {
    is('search: no Shorts shelf in the page data', s.search?.pageData?.lockups, 0);
    is(
      'search: eighteen Shorts listed as video rows',
      s.search?.pageData?.videoRows?.rows?.['videoRenderer reel'],
      18,
    );
    is('search: the run takes its Shorts from those rows', s.search?.shortsTakenFrom, 'rows');
    is('search: no shelf on the page', s.search?.dom?.probe?.searchShelf, 0);
    is('search: rows that link to a Short', s.search?.dom?.videoRows?.linkingToShorts, 18);
    answered('search: endpoint benchmark answered', s.search?.benchmark?.endpoint?.[0]);
    is('search: all three endpoint rounds ran', s.search?.benchmark?.endpoint?.length, 3);
    answered('search: HTML benchmark answered', s.search?.benchmark?.html?.[0]);
  } else if (!scenario.feed) {
    is('search: 15 Shorts in the page data', s.search?.pageData?.lockups, 15);
    is('search: the run takes its Shorts from the shelves', s.search?.shortsTakenFrom, 'shelves');
    is(
      'search: three shelves in the page data',
      s.search?.pageData?.shelves?.filter((shelf: Loose) => shelf.container === 'gridShelfViewModel').length,
      3,
    );
    is(
      'search: Shorts listed as video rows are told apart',
      s.search?.pageData?.videoRows?.rows?.['videoRenderer reel'],
      3,
    );
    is('search: shelf selector matches the shelves', s.search?.dom?.probe?.searchShelf, 3);
    is('search: tile link selector matches every tile', s.search?.dom?.probe?.shortsTileLink, 15);
    is('search: rows that link to a Short', s.search?.dom?.videoRows?.linkingToShorts, 3);
    answered('search: endpoint benchmark answered', s.search?.benchmark?.endpoint?.[0]);
    const field = s.search?.benchmark?.lengthFieldsInItems?.[0];
    is(
      'search: the duration-like field of the items was found',
      field?.key,
      'inlinePlayerData.maxPlaybackLengthSec',
    );
    is('search: every item carries it', field?.readable, 15);
    check(
      name,
      'search: it was compared with the lengths that were looked up, and is not the length',
      field?.compared > 0 && field?.equal === 0 && field?.notShorter === field?.compared,
      JSON.stringify(field),
    );
    // The mock answers a watch-page lookup with a redirect in this scenario, as YouTube does for a robot.
    if (scenario.watchRedirect)
      is(
        'search: an HTML lookup that is redirected away counts as failed',
        s.search?.benchmark?.html?.[0]?.ok,
        0,
      );
    else answered('search: HTML benchmark answered', s.search?.benchmark?.html?.[0]);
  }

  // --- Guide: both layouts, both states ---
  const guide = s.home?.guide;
  is('guide: button pressed', guide?.toggledByKit, true);
  is('guide: put back', guide?.restored, true);
  const wide = scenario.guide === 'wide' ? guide?.initial : guide?.afterToggle;
  const narrow = scenario.guide === 'wide' ? guide?.afterToggle : guide?.initial;
  check(
    name,
    'guide: wide guide shown in one state',
    wide?.expandedDisplayed > 0,
    String(wide?.expandedDisplayed),
  );
  check(
    name,
    'guide: narrow guide shown in one state',
    narrow?.miniDisplayed > 0,
    String(narrow?.miniDisplayed),
  );
  is('guide: narrow Shorts entry matches the selector', narrow?.selectorMatches?.miniGuideShortsEntry, 1);
  is(
    'guide: wide Shorts entry and the selector',
    wide?.selectorMatches?.guideShortsEntry,
    scenario.guide === 'wide' ? 0 : 1,
  );
  is('guide: wide Shorts entry found through its data', wide?.shortsEntries?.expanded?.length, 1);
  is('guide: both Shorts entries found through their data', guide?.afterToggle?.data?.shorts?.length, 2);
  if (scenario.guide === 'wide') {
    is('guide: no narrow guide before the button is pressed', guide?.initial?.miniEntries, 0);
    const entry = guide?.initial?.data?.shorts?.[0];
    is('guide: wide Shorts entry has no link target', entry?.anchorHref, 'none');
    is('guide: wide Shorts entry is known by its icon', entry?.iconType, 'TAB_SHORTS_CAIRO');
    is(
      'guide: the entries that are not links are listed by icon',
      JSON.stringify(guide?.initial?.data?.linkless?.['ytd-guide-entry-renderer']),
      JSON.stringify(['TAB_SHORTS_CAIRO']),
    );
  }

  // --- The watch page of a Short, loaded cold with the marker ---
  if (!scenario.watchRedirect) {
    const short = s['watch-short'];
    is('watch-short: marker seen', short?.marker?.had, true);
    is('watch-short: marker origin', short?.marker?.origin, 'shorts');
    is('watch-short: marker gone after load', short?.marker?.searchHasMarkerAfterLoad, false);
    is('watch-short: no navigation nobody asked for', short?.marker?.navigationsNobodyAskedFor, 0);
    is('watch-short: content played', short?.playback?.contentPlaying, true);
    is('watch-short: player says Short', short?.player?.shortsEligible, true);
    is('watch-short: sidebar shelf selector matches', short?.dom?.sidebar?.shelfElements, 1);
    is('watch-short: canonical link shape', short?.canonical, '/shorts/{id}');
    is('watch-short: loop wrapped', short?.loop?.wrapped, true);
    is('watch-short: no ended event while looping', short?.loop?.endedEvents, 0);
    is('watch-short: page did not move on', short?.loop?.navigationStarted, false);
    is('watch-short: Autoplay was on', short?.loop?.autoplayToggle, true);
    is(
      'watch-short: where the kit found the Autoplay switch',
      short?.loop?.autoplay?.before,
      scenario.autoplayOff !== true,
    );
    is(
      'watch-short: the kit switches Autoplay on only where it is off and nobody is signed in',
      short?.loop?.autoplay?.switchedOnByKit,
      scenario.autoplayOff === true && scenario.session === 'logged-out',
    );
    is(
      'watch-short: the player never reached its ended state while looping',
      short?.loop?.playerStates?.['0'],
      undefined,
    );
    check(
      name,
      'watch-short: the player states were recorded',
      short?.loop?.playerStates?.['1'] > 0,
      JSON.stringify(short?.loop?.playerStates),
    );
    is('watch-short: no ad during the looping test', short?.loop?.adDuringTest, false);
  }

  // --- Navigation inside the app ---
  const long = s['inapp-long'];
  is('inapp-long: navigation finished', long?.finished, true);
  is('inapp-long: started on', long?.startedOn, scenario.watchRedirect ? 'results' : 'watch');
  is(
    'inapp-long: what was clicked',
    long?.action,
    scenario.watchRedirect ? 'clicked-a-video-link' : 'clicked-a-recommendation',
  );
  is('inapp-long: on a watch page', long?.onWatchPage, true);
  is(
    'inapp-long: first event with player data',
    long?.timeline?.firstEventWithPlayer?.type,
    'yt-page-data-fetched',
  );
  check(
    name,
    'inapp-long: playing was timed',
    typeof long?.timeline?.firstPlayingAfterLoadstart === 'number',
    JSON.stringify(long?.timeline?.firstPlayingAfterLoadstart),
  );
  is('inapp-long: content played', long?.playback?.contentPlaying, true);
  is('inapp-long: player says not a Short', long?.player?.shortsEligible, false);
  if (!scenario.watchRedirect) {
    is('inapp-long: same video element', long?.videoElement?.sameElement, true);
    is('inapp-long: leftover loop noticed', long?.videoElement?.loopAfterNavigation, true);
  }

  const back = s['inapp-back'];
  is('inapp-back: finished', back?.finished, true);
  is('inapp-back: returned to', back?.returnedTo, scenario.watchRedirect ? 'results' : 'watch');
  is('inapp-back: back on the Short', back?.backOnTheShort, !scenario.watchRedirect);
  is('inapp-back: marker did not come back', back?.searchHasMarker, false);
  is('inapp-short: router reacted', s['inapp-short']?.action?.strategy, 'yt-navigate');
  is('inapp-short: on the Short', s['inapp-short']?.onTheShort, true);
  is('inapp-short: player says Short', s['inapp-short']?.player?.shortsEligible, true);
  is('inapp-short: sidebar shelf selector matches', s['inapp-short']?.dom?.sidebar?.shelfElements, 1);
  is('inapp-home: on home', s['inapp-home']?.onHome, true);
  is('inapp-home: shelf appeared', s['inapp-home']?.shelfAppeared, scenario.feed);
  is('inapp-home: Shorts in the navigation data', s['inapp-home']?.shortsInPageData, scenario.feed ? 18 : 0);

  // --- Cold loads ---
  if (!scenario.watchRedirect) {
    is('cold-short: content played', s['cold-short']?.playback?.contentPlaying, true);
    // The control case lets YouTube pick a video. It runs only where no account would see that video.
    if (scenario.mode === 'lab' || scenario.session === 'logged-out') {
      const control = s['cold-short']?.advanceWithoutLoop;
      is('cold-short: without loop the page moves on', control?.navigationStarted, true);
      is('cold-short: Autoplay was on for the control', control?.autoplay?.during, true);
      // The browser remembers the switch, so the control finds it on and has nothing to press.
      is('cold-short: the control did not have to switch Autoplay on again', control?.autoplay?.before, true);
      is(
        'cold-short: the Autoplay switch is put back where the kit found it',
        s['cold-short']?.autoplayPutBack?.after,
        scenario.autoplayOff ? false : undefined,
      );
    } else is('cold-short: no control case signed in', s['cold-short']?.advanceWithoutLoop, undefined);
    is('cold-short: the loop test is not repeated once it has run', s['cold-short']?.loop, undefined);
    if (scenario.adBlock) {
      is('cold-long: no ad in a browser that blocks ads', s['cold-long']?.timeline?.adSeen, false);
      is(
        'cold-long: a script stands in for all three ad fields',
        s['cold-long']?.player?.adFields?.replaced,
        3,
      );
      is('cold-long: no further video once a blocker is evident', s['cold-long-2'], undefined);
      is('ad summary: no ad seen', s['ad-summary']?.withAd, 0);
      check(name, 'ad summary: the blocker is counted', s['ad-summary']?.adFieldsReplaced > 0);
    } else {
      // With the feed the first ordinary video has an ad. From a search with shelves the first has
      // none and the second has. From a search that lists two ordinary videos the run goes on with
      // the recommendations of the watch pages, and the third video has one.
      const hunted = !scenario.feed && scenario.session === 'logged-out';
      const adAt = !hunted ? 1 : scenario.rowsOnly ? 3 : 2;
      const key = (n: number): string => (n === 1 ? 'cold-long' : `cold-long-${n}`);
      const withAd = s[key(adAt)];
      for (let n = 1; n < adAt; n += 1)
        is(`cold-long: no ad on video ${n}, so another is opened`, s[key(n)]?.timeline?.adSeen, false);
      is(`cold-long: ad seen on video ${adAt}`, withAd?.timeline?.adSeen, true);
      is('cold-long: and no video after it', s[key(adAt + 1)], undefined);
      check(
        name,
        'cold-long: playing during the ad was timed',
        typeof withAd?.timeline?.firstPlayingDuringAd === 'number',
      );
      is('cold-long: content played after the ad', withAd?.playback?.contentPlaying, true);
      is('cold-long: the player data announces the ad', withAd?.player?.adPlacements > 0, true);
      is('cold-long: two of the three ad fields are filled', withAd?.player?.adFields?.filled, 2);
      is('cold-long: no script stands in for an ad field', withAd?.player?.adFields?.replaced, 0);
      check(name, 'ad summary: an ad was seen', s['ad-summary']?.withAd >= 1);
    }
    is('cold-long: content played', s['cold-long']?.playback?.contentPlaying, true);
    is('cold-long: player says not a Short', s['cold-long']?.player?.shortsEligible, false);
    is('cold-long: no loop on a long video', s['cold-long']?.loopOnLongForm, false);
  }
  if (scenario.session === 'logged-in') {
    is('subscriptions: Shorts shelf in the page data', s.subscriptions?.pageData?.lockups, 6);
    is('subscriptions: shelf selector matches', s.subscriptions?.dom?.probe?.homeShelf, 1);
    is('subscriptions: the page element says so', s.subscriptions?.dom?.probe?.subscriptionsPage, 1);
    is('subscriptions: and it is not the home page', s.subscriptions?.dom?.probe?.homePage, 0);
  }
}

function checkProbe(
  name: string,
  probe: ProbeResult,
  wanted: Partial<ProbeResult> & { rule?: number | null },
): void {
  const scenario = `routing ${name}`;
  check(scenario, 'no error', probe.error === null, String(probe.error));
  for (const [key, value] of Object.entries(wanted)) {
    if (key === 'rule') continue;
    check(
      scenario,
      key,
      JSON.stringify(probe[key as keyof ProbeResult]) === JSON.stringify(value),
      `got ${JSON.stringify(probe[key as keyof ProbeResult])}`,
    );
  }
  if (wanted.rule === null)
    check(scenario, 'no rule matched', probe.rulesMatched.length === 0, JSON.stringify(probe.rulesMatched));
  else if (wanted.rule !== undefined)
    check(
      scenario,
      `rule ${wanted.rule} matched once`,
      probe.rulesMatched.length === 1 && probe.rulesMatched[0]?.ruleId === wanted.rule,
      JSON.stringify(probe.rulesMatched),
    );
}

const FINISHED = 'Finished. The report passed its final check.';
const STOPPED = 'The last run stopped before the end. What it collected is below.';

/** The owner's way through the kit's page after a run: read the status, download the report. */
async function checkKitPage(scenario: Scenario, session: KitSession, report: KitReport): Promise<void> {
  const name = scenario.name;
  const stopped = scenario.stopAfterMs !== undefined;
  const page = await kitPageState(session, stopped ? STOPPED : undefined);
  if (stopped) {
    check(
      name,
      'the kit page says the run stopped early',
      page.headline === STOPPED,
      page.headline.slice(0, 80),
    );
  } else {
    check(
      name,
      'the kit page says the report passed its final check',
      page.headline === FINISHED,
      page.headline.slice(0, 80),
    );
    check(name, 'the kit page came to the front when the run ended', page.kitPageInFront);
  }
  check(name, 'the download button is on', !page.downloadDisabled);
  if (page.downloadDisabled) return;
  const file = await downloadReport(session).catch((error: unknown) => String(error).slice(0, 120));
  if (typeof file === 'string') {
    check(name, 'the report downloads', false, file);
    return;
  }
  check(
    name,
    'the downloaded file is named after the session and the date',
    file.name === `content-wall-capture-${scenario.session}-${report.run.captureDate}.json`,
    file.name,
  );
  check(name, 'the downloaded file is the report', sameReport(file.text, report));
  const leaks = leaksIn(file.text);
  check(name, 'no planted value in the downloaded file', leaks.length === 0, leaks.join(', '));
}

async function run(scenario: Scenario, extensionDir: string): Promise<void> {
  const name = scenario.name;
  const mode = scenario.mode;
  const mock = await startMock({
    session: scenario.session,
    home: scenario.feed ? 'feed' : 'empty',
    guide: scenario.guide,
    watchRedirect: scenario.watchRedirect,
    search: scenario.rowsOnly ? 'rows' : 'shelves',
    autoplay: scenario.autoplayOff ? 'off' : 'on',
    adBlock: scenario.adBlock === true,
  });
  const session = await launchKit({ extensionDir, args: mock.browserArgs, ignoreHTTPSErrors: true });
  try {
    check(name, 'the kit opened its page by itself when it was loaded', session.openedByItself);
    console.log(`${name}: running the kit`);
    const result = await runKit(session, mode, {
      log: console.log,
      timeoutMs: 300_000,
      pressStart: mode === 'owner',
      ...(scenario.stopAfterMs === undefined ? {} : { stopAfterMs: scenario.stopAfterMs }),
    });
    console.log(`${name}: ${result.timedOut ? 'timed out' : 'finished'} after ${result.seconds}s`);
    if (process.env.KIT_SELFTEST_OUT !== undefined && result.report !== undefined) {
      // The mock's data is made up, so this report is safe to keep around while debugging.
      mkdirSync(process.env.KIT_SELFTEST_OUT, { recursive: true });
      writeFileSync(
        join(process.env.KIT_SELFTEST_OUT, `${name.replace(/[^a-z0-9]+/gi, '-')}.json`),
        `${JSON.stringify(result.report, null, 2)}\n`,
      );
    }
    check(name, 'the run ended in time', !result.timedOut);
    check(name, 'the private run state was deleted', !result.runStateLeft);
    check(name, "the run's tab was muted throughout", result.tabMuted === true, String(result.tabMuted));
    check(
      name,
      "the run's tab was closed when the run ended",
      result.tabClosed === true,
      String(result.tabClosed),
    );
    check(name, 'the build decides the mode of the run', result.report?.run.mode === mode);
    if (scenario.stopAfterMs !== undefined) {
      // A stopped run: nothing is expected of its content, only that it ended cleanly and leaks nothing.
      check(name, 'there is a report', result.report !== undefined);
      check(name, 'the report is not marked completed', result.report?.run.completed === false);
      const leaks = leaksIn(JSON.stringify(result.report ?? null));
      check(name, 'no planted value in the report', leaks.length === 0, leaks.join(', '));
      if (result.report !== undefined) await checkKitPage(scenario, session, result.report);
      return;
    }
    checkReport(scenario, result.report);
    if (mode === 'owner' && result.report !== undefined) await checkKitPage(scenario, session, result.report);
    // The "other site" of a redirected watch page is this mock as well.
    const allowed = [
      'https://www.youtube.com',
      ...(scenario.watchRedirect ? [`https://${OFFSITE_HOST}`] : []),
    ];
    const origins = [...session.origins].filter((origin) => !allowed.includes(origin));
    check(name, 'no request left the mock YouTube', origins.length === 0, origins.join(', '));
    const lookups = mock.requests.filter(
      (line) => line === 'POST www.youtube.com /youtubei/v1/player',
    ).length;
    check(name, 'the benchmark asked the player endpoint', lookups > 0, String(lookups));
    const offsite = mock.requests.filter((line) => line.includes(` ${OFFSITE_HOST} `)).length;
    check(
      name,
      'the other site was reached only when the mock redirects there',
      scenario.watchRedirect ? offsite > 0 : offsite === 0,
      String(offsite),
    );
    if (!scenario.routing) {
      if (mode === 'owner')
        check(
          name,
          'the owner build has no redirect rules',
          (await setRules(session, true)).available === false,
        );
      return;
    }

    const rules = await setRules(session, true);
    console.log(`${name}: probing the redirect rules`);
    check(name, 'the lab build has the redirect rules', rules.available && rules.enabled);
    const id = rawId(1);
    const watch = {
      finalUrl: 'www.youtube.com/watch?v',
      markerLeft: false,
      loadedWithMarker: true,
      shortsPlayerElements: 0,
      watchPlayer: true,
      videoMatches: true,
    };
    checkProbe('plain', await probeUrl(session, `https://www.youtube.com/shorts/${id}`, id, 1500), {
      ...watch,
      rule: 1,
    });
    checkProbe(
      'query',
      await probeUrl(session, `https://www.youtube.com/shorts/${id}?si=abc&t=5`, id, 1500),
      { ...watch, finalUrl: 'www.youtube.com/watch?v&si&t', rule: 3 },
    );
    checkProbe('bare domain', await probeUrl(session, `https://youtube.com/shorts/${id}`, id, 1500), {
      ...watch,
      rule: 1,
    });
    checkProbe('mobile domain', await probeUrl(session, `https://m.youtube.com/shorts/${id}`, id, 1500), {
      ...watch,
      rule: 1,
    });
    checkProbe('root', await probeUrl(session, 'https://www.youtube.com/shorts/', null, 1500), {
      finalUrl: 'www.youtube.com/',
      shortsPlayerElements: 0,
      rule: 2,
    });
    checkProbe('control', await probeUrl(session, `https://www.youtube.com/watch?v=${id}`, id, 1500), {
      finalUrl: 'www.youtube.com/watch?v',
      loadedWithMarker: false,
      markerLeft: false,
      videoMatches: true,
      rule: null,
    });
    await setRules(session, false);
    // With the rules off the Shorts player loads: this is what the probe looks like when the redirect fails.
    checkProbe('rules off', await probeUrl(session, `https://www.youtube.com/shorts/${id}`, id, 1500), {
      finalUrl: 'www.youtube.com/shorts/{id}',
      shortsPlayerElements: 2,
      rule: null,
    });
  } finally {
    await session.close();
    await mock.close();
  }
}

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'signed out with no history, lab build',
    mode: 'lab',
    session: 'logged-out',
    feed: false,
    guide: 'wide',
    watchRedirect: false,
    routing: true,
  },
  {
    name: 'signed in, owner build',
    mode: 'owner',
    session: 'logged-in',
    feed: true,
    guide: 'classic',
    watchRedirect: false,
    routing: false,
  },
  {
    name: 'signed out with a feed, owner build',
    mode: 'owner',
    session: 'logged-out',
    feed: true,
    guide: 'wide',
    watchRedirect: false,
    routing: false,
  },
  {
    name: 'watch pages redirected to another site, owner build',
    mode: 'owner',
    session: 'logged-out',
    feed: false,
    guide: 'wide',
    watchRedirect: true,
    routing: false,
  },
  {
    name: 'stopped with the Stop button, owner build',
    mode: 'owner',
    session: 'logged-in',
    feed: true,
    guide: 'classic',
    watchRedirect: false,
    routing: false,
    stopAfterMs: 12_000,
  },
  {
    name: 'signed out, Shorts only as search rows, Autoplay off, owner build',
    mode: 'owner',
    session: 'logged-out',
    feed: false,
    guide: 'wide',
    watchRedirect: false,
    routing: false,
    rowsOnly: true,
    autoplayOff: true,
  },
  {
    name: 'signed out in a browser that blocks ads, owner build',
    mode: 'owner',
    session: 'logged-out',
    feed: false,
    guide: 'wide',
    watchRedirect: false,
    routing: false,
    rowsOnly: true,
    adBlock: true,
  },
];

const chosen = SCENARIOS.filter((scenario) => only === undefined || scenario.name.includes(only));
if (chosen.length === 0) {
  console.error(
    `--only matches no run. The runs are:\n${SCENARIOS.map(({ name }) => `  ${name}`).join('\n')}`,
  );
  process.exit(2);
}
const built = await buildCaptureKit();
for (const scenario of chosen) await run(scenario, scenario.mode === 'lab' ? built.lab : built.owner);

if (failures.length > 0) {
  console.error(`\nCapture kit self-test FAILED: ${failures.length} problem(s)`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  chosen.length === SCENARIOS.length
    ? '\nCapture kit self-test passed.'
    : `\nPassed, but only ${chosen.length} of the ${SCENARIOS.length} runs were made.`,
);
