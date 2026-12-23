/**
 * Self-test of the capture kit: the whole run, in a real browser, against the mock YouTube.
 *
 *   npm run kit:selftest
 *
 * The mock's pages are full of planted "private" values. The test passes only if the kit's run
 * completes, finds what the mock holds, and the report contains none of the planted values. It
 * runs the lab build signed out (with the redirect-rule probe) and the owner build signed in.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCaptureKit } from '../../../scripts/build-capture-kit.ts';
import { PLANTED, rawId } from '../../../test/helpers/raw-samples.ts';
import { checkFixtureText } from '../../sanitizer/check.ts';
import { serializeFixture } from '../../sanitizer/fixture.ts';
import { launchKit, probeUrl, runKit, setRules, type ProbeResult } from '../lab/session.ts';
import { guardExport } from '../src/guard.ts';
import { PHASES, type KitReport, type RunMode } from '../src/protocol.ts';
import { startMock } from './mock-youtube.ts';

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

function checkReport(
  scenario: string,
  mode: RunMode,
  session: 'logged-in' | 'logged-out',
  report: KitReport | undefined,
): void {
  if (report === undefined) {
    check(scenario, 'the run produced a report', false);
    return;
  }
  const text = JSON.stringify(report);
  check(scenario, 'the run completed', report.run.completed);
  check(
    scenario,
    'every step ran',
    report.run.phases.join(',') === PHASES.filter((phase) => phase !== 'done').join(','),
    report.run.phases.join(','),
  );
  check(scenario, 'the session was recognised', report.run.session === session, report.run.session);
  check(scenario, 'no planted value in the report', leaksIn(text).length === 0, leaksIn(text).join(', '));
  check(
    scenario,
    'the report matches no forbidden pattern',
    guardExport(report, null).ok,
    guardExport(report, null).reasons.join(', '),
  );
  check(
    scenario,
    'the guard refused nothing',
    countRefusals(report.spikes) === 0,
    `${countRefusals(report.spikes)} refusals`,
  );
  check(scenario, 'no notes', report.errors.length === 0, report.errors.join(' | '));

  for (const fixture of report.fixtures) {
    const problems = checkFixtureText(serializeFixture({ _fixture: fixture.header, data: fixture.data }));
    check(
      scenario,
      `fixture ${fixture.name} passes the fixture check`,
      problems.length === 0,
      problems
        .slice(0, 3)
        .map((problem) => `${problem.where}: ${problem.rule}`)
        .join('; '),
    );
  }
  const names = new Set(report.fixtures.map((fixture) => fixture.name));
  const expected = [
    'home.S.initial-data',
    'home-grid.S.dom',
    'guide-expanded.S.dom',
    'guide-mini.S.dom',
    'watch-short.S.player-response',
    'watch-short.S.initial-data',
    'watch-short-page.S.dom',
    'watch-short-nav-finish.S.nav-detail',
    'inapp-long-nav-start.S.nav-detail',
    'inapp-long-nav-finish.S.nav-detail',
    'watch-long-inapp.S.initial-data',
    'inapp-back-nav-finish.S.nav-detail',
    'cold-short-nav-finish.S.nav-detail',
    'inapp-home-nav-finish.S.nav-detail',
    'home-inapp.S.initial-data',
    'watch-long.S.player-response',
    'watch-long-cold-page.S.dom',
    ...(session === 'logged-in' ? ['subscriptions.S.initial-data', 'subscriptions-grid.S.dom'] : []),
  ].map((name) => name.replace('.S.', `.${session}.`));
  for (const name of expected) check(scenario, `fixture ${name} exists`, names.has(name));

  const s = report.spikes as Loose;
  const is = (name: string, actual: unknown, wanted: unknown): void =>
    check(scenario, name, actual === wanted, `got ${JSON.stringify(actual)}`);
  is('home: 18 Shorts in the page data', s.home?.pageData?.lockups, 18);
  is(
    'home: two Shorts shelves in the page data',
    s.home?.pageData?.shelves?.filter((shelf: Loose) => shelf.iconType === 'YOUTUBE_SHORTS_BRAND_24').length,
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
  is('home: guide opened by the kit', s.home?.guide?.openedByKit, true);
  is(
    'home: expanded guide Shorts entry matches the selector',
    s.home?.guide?.selectorMatches?.guideShortsEntry,
    1,
  );
  is(
    'home: mini guide Shorts entry matches the selector',
    s.home?.guide?.selectorMatches?.miniGuideShortsEntry,
    1,
  );
  is('home: both Shorts entries found through their data', s.home?.guide?.data?.shorts?.length, 2);
  const firstRound = s.home?.benchmark?.endpoint?.[0];
  check(
    scenario,
    'home: endpoint benchmark answered',
    firstRound !== undefined && firstRound.ok === firstRound.requests && firstRound.requests > 0,
    JSON.stringify(firstRound),
  );
  const htmlRound = s.home?.benchmark?.html?.[0];
  check(
    scenario,
    'home: HTML benchmark answered',
    htmlRound !== undefined && htmlRound.ok === htmlRound.requests && htmlRound.requests > 0,
    JSON.stringify(htmlRound),
  );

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

  const long = s['inapp-long'];
  is('inapp-long: navigation finished', long?.finished, true);
  is('inapp-long: by clicking a recommendation', long?.action, 'clicked-a-recommendation');
  is('inapp-long: same video element', long?.videoElement?.sameElement, true);
  is('inapp-long: leftover loop noticed', long?.videoElement?.loopAfterNavigation, true);
  is(
    'inapp-long: first event with player data',
    long?.timeline?.firstEventWithPlayer?.type,
    'yt-page-data-fetched',
  );
  check(
    scenario,
    'inapp-long: playing was timed',
    typeof long?.timeline?.firstPlayingAfterLoadstart === 'number',
    JSON.stringify(long?.timeline?.firstPlayingAfterLoadstart),
  );
  is('inapp-long: content played', long?.playback?.contentPlaying, true);

  const back = s['inapp-back'];
  is('inapp-back: finished', back?.finished, true);
  is('inapp-back: back on the Short', back?.backOnTheShort, true);
  is('inapp-back: marker did not come back', back?.searchHasMarker, false);
  is('inapp-short: router reacted', s['inapp-short']?.action?.strategy, 'yt-navigate');
  is('inapp-short: on the Short', s['inapp-short']?.onTheShort, true);
  is('inapp-home: on home', s['inapp-home']?.onHome, true);
  is('inapp-home: shelf appeared', s['inapp-home']?.shelfAppeared, true);
  is('inapp-home: Shorts in the navigation data', s['inapp-home']?.shortsInPageData, 18);
  is('cold-short: content played', s['cold-short']?.playback?.contentPlaying, true);
  if (mode === 'lab')
    is(
      'cold-short: without loop the page moves on',
      s['cold-short']?.advanceWithoutLoop?.navigationStarted,
      true,
    );
  else is('cold-short: no control case in the owner run', s['cold-short']?.advanceWithoutLoop, undefined);
  is('cold-long: ad seen', s['cold-long']?.timeline?.adSeen, true);
  check(
    scenario,
    'cold-long: playing during the ad was timed',
    typeof s['cold-long']?.timeline?.firstPlayingDuringAd === 'number',
  );
  is('cold-long: content played after the ad', s['cold-long']?.playback?.contentPlaying, true);
  is('cold-long: player says not a Short', s['cold-long']?.player?.shortsEligible, false);
  is('cold-long: no loop on a long video', s['cold-long']?.loopOnLongForm, false);
  if (session === 'logged-in') {
    is('subscriptions: Shorts shelf in the page data', s.subscriptions?.pageData?.lockups, 6);
    is('subscriptions: shelf selector matches', s.subscriptions?.dom?.probe?.homeShelf, 1);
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

async function scenario(name: string, mode: RunMode, signedIn: boolean, extensionDir: string): Promise<void> {
  const mock = await startMock({ session: signedIn ? 'logged-in' : 'logged-out' });
  const session = await launchKit({ extensionDir, args: mock.browserArgs, ignoreHTTPSErrors: true });
  try {
    console.log(`${name}: running the kit`);
    const result = await runKit(session, mode, { log: console.log, timeoutMs: 240_000 });
    console.log(`${name}: ${result.timedOut ? 'timed out' : 'finished'} after ${result.seconds}s`);
    if (process.env.KIT_SELFTEST_OUT !== undefined && result.report !== undefined) {
      // The mock's data is made up, so this report is safe to keep around while debugging.
      mkdirSync(process.env.KIT_SELFTEST_OUT, { recursive: true });
      writeFileSync(
        join(process.env.KIT_SELFTEST_OUT, `${mode}.json`),
        `${JSON.stringify(result.report, null, 2)}\n`,
      );
    }
    check(name, 'the run ended in time', !result.timedOut);
    check(name, 'the private run state was deleted', !result.runStateLeft);
    checkReport(name, mode, signedIn ? 'logged-in' : 'logged-out', result.report);
    const origins = [...session.origins].filter((origin) => origin !== 'https://www.youtube.com');
    check(name, 'no request left the mock YouTube', origins.length === 0, origins.join(', '));
    const lookups = mock.requests.filter(
      (line) => line === 'POST www.youtube.com /youtubei/v1/player',
    ).length;
    check(name, 'the benchmark asked the player endpoint', lookups > 0, String(lookups));

    const rules = await setRules(session, true);
    if (mode === 'owner') {
      check(name, 'the owner build has no redirect rules', rules.available === false);
      return;
    }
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

const built = await buildCaptureKit();
await scenario('signed out, lab build', 'lab', false, built.lab);
await scenario('signed in, owner build', 'owner', true, built.owner);

if (failures.length > 0) {
  console.error(`\nCapture kit self-test FAILED: ${failures.length} problem(s)`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log('\nCapture kit self-test passed.');
