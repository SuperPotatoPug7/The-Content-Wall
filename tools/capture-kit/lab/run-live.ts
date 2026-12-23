/**
 * The lab's signed-out run on live YouTube: the capture kit (lab build) in a throwaway Chromium
 * profile, then the redirect-rule probe.
 *
 *   npm run kit:live                 # everything
 *   npm run kit:live -- --no-kit     # routing probe only
 *   npm run kit:live -- --no-routing --skip cold-short,cold-long
 *   npm run kit:live -- --no-routing --locale de-DE     # YouTube's interface in another language
 *   npm run kit:live -- --owner      # the owner's run, rehearsed: owner build, "Start capture",
 *                                    # and the report as "Download report" hands it out
 *
 * Output goes to .captures/live/ (ignored by git): `report.json` is the kit's sanitised report,
 * `lab.json` holds the probe results and a tally of failed requests by kind of host. Nothing else
 * is written: no page, no response body, no id. The one real id this script handles, the Short it
 * probes the rules with, is read from the signed-out home or search page and kept in memory.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildCaptureKit } from '../../../scripts/build-capture-kit.ts';
import { checkFixtureText } from '../../sanitizer/check.ts';
import { serializeFixture } from '../../sanitizer/fixture.ts';
import { guardExport } from '../src/guard.ts';
import { PHASES, SEARCH_PATH, type Phase } from '../src/protocol.ts';
import { urlShape } from '../src/urlshape.ts';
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
} from './session.ts';

const { values } = parseArgs({
  options: {
    skip: { type: 'string', default: '' },
    'no-kit': { type: 'boolean', default: false },
    'no-routing': { type: 'boolean', default: false },
    out: { type: 'string' },
    'ignore-https-errors': { type: 'boolean', default: false },
    locale: { type: 'string' },
    owner: { type: 'boolean', default: false },
  },
});
const owner = values.owner;
if (owner && values.skip !== '') {
  console.error('--owner runs the whole run, as the owner does. It cannot be combined with --skip.');
  process.exit(2);
}
if (values.locale !== undefined && !/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(values.locale)) {
  console.error('--locale takes a language tag such as de-DE');
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const outDir = values.out ?? join(root, '.captures/live');
mkdirSync(outDir, { recursive: true });

/** A host reduced to its kind, such as `[googlevideo]`, so that the tally names no particular server. */
function hostKind(raw: string): string {
  try {
    const host = new URL(raw).hostname;
    if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(host)) return host;
    for (const suffix of [
      'googlevideo.com',
      'ytimg.com',
      'ggpht.com',
      'youtube.com',
      'google.com',
      'googleapis.com',
      'gstatic.com',
      'doubleclick.net',
      'googlesyndication.com',
      'youtube-nocookie.com',
    ])
      if (host === suffix || host.endsWith(`.${suffix}`)) return `[${suffix.split('.')[0] ?? 'other'}]`;
    return 'other';
  } catch {
    return 'unparseable';
  }
}

function watchNetwork(session: KitSession): {
  failed: Record<string, number>;
  status: Record<string, number>;
} {
  const failed: Record<string, number> = {};
  const status: Record<string, number> = {};
  const bump = (tally: Record<string, number>, key: string): void => {
    tally[key] = (tally[key] ?? 0) + 1;
  };
  session.context.on('requestfailed', (request) => {
    const reason = (request.failure()?.errorText ?? 'unknown').replace(/[^A-Za-z_:.]/g, '').slice(0, 40);
    bump(failed, `${hostKind(request.url())} ${request.resourceType()} ${reason}`);
  });
  session.context.on('response', (response) => {
    if (response.status() >= 400)
      bump(status, `${hostKind(response.url())} ${response.request().resourceType()} ${response.status()}`);
  });
  return { failed, status };
}

interface FoundShort {
  id: string | null;
  /** The page the Short was found on. */
  source: 'home' | 'search' | null;
  landed: string;
  shortsLinks: number;
  signedIn: boolean | null;
}

/**
 * One Short for the routing probe, from the home page or, when that shows none (a profile without
 * history), from the same search the kit makes. Kept in memory.
 */
async function findShortId(session: KitSession): Promise<FoundShort> {
  const page = await session.context.newPage();
  const found: FoundShort = { id: null, source: null, landed: '', shortsLinks: 0, signedIn: null };
  try {
    for (const [source, url] of [
      ['home', 'https://www.youtube.com/'],
      ['search', `https://www.youtube.com${SEARCH_PATH}`],
    ] as const) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page
        .waitForSelector('a[href^="/shorts/"]', { timeout: 15_000, state: 'attached' })
        .catch(() => undefined);
      const seen = await page.evaluate(() => {
        const hrefs = [...document.querySelectorAll('a[href^="/shorts/"]')].map(
          (anchor) => anchor.getAttribute('href') ?? '',
        );
        const id =
          hrefs
            .map((href) => /^\/shorts\/([A-Za-z0-9_-]{11})$/.exec(href)?.[1])
            .find((match) => match !== undefined) ?? null;
        const signedIn = (window as unknown as { ytcfg?: { get?: (key: string) => unknown } }).ytcfg?.get?.(
          'LOGGED_IN',
        );
        return {
          id,
          landed: location.href,
          shortsLinks: hrefs.length,
          signedIn: typeof signedIn === 'boolean' ? signedIn : null,
        };
      });
      Object.assign(found, seen, { source: seen.id === null ? null : source });
      if (found.id !== null || found.signedIn === true) break;
    }
    return found;
  } finally {
    await page.close();
  }
}

const lab: Record<string, unknown> = { date: new Date().toISOString().slice(0, 10) };
const built = await buildCaptureKit();
const session = await launchKit({
  extensionDir: owner ? built.owner : built.lab,
  ...(process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY } } : {}),
  ignoreHTTPSErrors: values['ignore-https-errors'],
  ...(values.locale ? { locale: values.locale } : {}),
});
const network = watchNetwork(session);
lab.browser = session.context.browser()?.version() ?? null;

try {
  if (!values['no-kit']) {
    const skip = values.skip
      .split(',')
      .filter((name): name is Phase => (PHASES as readonly string[]).includes(name));
    console.log(`Running the kit on live YouTube (signed out, ${owner ? 'owner' : 'lab'} build)`);
    const result = await runKit(session, owner ? 'owner' : 'lab', {
      skip,
      log: console.log,
      timeoutMs: 600_000,
      pressStart: owner,
    });
    console.log(`${result.timedOut ? 'Timed out' : 'Finished'} after ${result.seconds}s`);
    lab.run = {
      seconds: result.seconds,
      timedOut: result.timedOut,
      runStateLeft: result.runStateLeft,
      tabMuted: result.tabMuted,
      tabClosed: result.tabClosed,
    };
    if (owner) {
      // What the owner sees and gets: the status on the kit's page, and the downloaded file.
      const page = await kitPageState(session);
      const file = page.downloadDisabled ? null : await downloadReport(session).catch(() => null);
      lab.kitPage = {
        openedByItself: session.openedByItself,
        headline: page.headline,
        cameToFront: page.kitPageInFront,
        downloadOffered: !page.downloadDisabled,
        downloaded: file !== null,
        fileName: file?.name ?? null,
        sameAsStored: file !== null && sameReport(file.text, result.report),
      };
      console.log(`Kit page: ${JSON.stringify(lab.kitPage)}`);
    }
    if (result.report) {
      const problems: string[] = [];
      for (const fixture of result.report.fixtures) {
        const found = checkFixtureText(serializeFixture({ _fixture: fixture.header, data: fixture.data }));
        for (const problem of found.slice(0, 5))
          problems.push(`${fixture.name}: ${problem.where}: ${problem.rule}`);
      }
      const { fixtures: _fixtures, ...rest } = result.report;
      problems.push(...guardExport(rest, null).reasons.map((reason) => `report: ${reason}`));
      lab.reportProblems = problems;
      if (problems.length === 0) {
        writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(result.report, null, 2)}\n`);
        console.log(
          `Wrote ${join(outDir, 'report.json')}: ${result.report.fixtures.length} fixtures, session ${result.report.run.session}, ${result.report.errors.length} notes`,
        );
      } else {
        // A report that fails the final check is not kept at all.
        console.error(`The report failed its final check and was not written:\n  ${problems.join('\n  ')}`);
      }
    }
  }

  if (!values['no-routing'] && !owner) {
    console.log('Probing the redirect rules');
    const found = await findShortId(session);
    lab.shortForProbe = {
      source: found.source,
      landed: urlShape(found.landed),
      shortsLinks: found.shortsLinks,
      signedIn: found.signedIn,
      found: found.id !== null,
    };
    const id = found.id;
    if (found.signedIn === true) {
      console.error('The lab profile is signed in. Stopping: the lab run is a signed-out run.');
    } else if (id === null) {
      console.error(
        'No Short was found on the home page or by the search, so the routing probe was skipped.',
      );
    } else {
      // What YouTube answers by itself, before any rule: no browser, redirects not followed.
      const direct: Record<string, unknown> = {};
      for (const [name, url] of [
        ['bare /shorts/{id}', `https://youtube.com/shorts/${id}`],
        ['mobile /shorts/{id}', `https://m.youtube.com/shorts/${id}`],
        ['www /shorts/{id}', `https://www.youtube.com/shorts/${id}`],
        ['www /watch with marker', `https://www.youtube.com/watch?v=${id}&cw_src=shorts`],
        ['bare /watch', `https://youtube.com/watch?v=${id}`],
      ] as const) {
        try {
          const response = await session.context.request.get(url, { maxRedirects: 0, timeout: 30_000 });
          const location = response.headers().location;
          direct[name] = {
            status: response.status(),
            location: location === undefined ? null : urlShape(new URL(location, url).href),
          };
        } catch (error) {
          direct[name] = { error: error instanceof Error ? error.name : 'Error' };
        }
      }
      lab.direct = direct;

      const probes: Record<string, ProbeResult | unknown> = {};
      probes.rules = await setRules(session, true);
      probes['shorts plain'] = await probeUrl(session, `https://www.youtube.com/shorts/${id}`, id);
      probes['shorts with query'] = await probeUrl(
        session,
        `https://www.youtube.com/shorts/${id}?feature=share`,
        id,
      );
      probes['shorts bare domain'] = await probeUrl(session, `https://youtube.com/shorts/${id}`, id);
      probes['shorts mobile domain'] = await probeUrl(session, `https://m.youtube.com/shorts/${id}`, id);
      probes['shorts root'] = await probeUrl(session, 'https://www.youtube.com/shorts/', null);
      probes['shorts extra segment'] = await probeUrl(
        session,
        `https://www.youtube.com/shorts/${id}/extra`,
        id,
      );
      probes['watch control'] = await probeUrl(session, `https://www.youtube.com/watch?v=${id}`, id);
      // By now YouTube's own service worker may control the pages. Same request again.
      probes['shorts plain, later'] = await probeUrl(session, `https://www.youtube.com/shorts/${id}`, id);
      await setRules(session, false);
      probes['shorts plain, rules off'] = await probeUrl(session, `https://www.youtube.com/shorts/${id}`, id);
      lab.probes = probes;
    }
  }
} finally {
  lab.network = network;
  lab.origins = [...new Set([...session.origins].map((origin) => hostKind(origin)))].sort();
  const problems = guardExport(lab, null).reasons;
  if (problems.length === 0) writeFileSync(join(outDir, 'lab.json'), `${JSON.stringify(lab, null, 2)}\n`);
  else console.error(`lab.json was not written: ${problems.join(', ')}`);
  await session.close();
}
console.log(`Done. Results are in ${outDir}`);
