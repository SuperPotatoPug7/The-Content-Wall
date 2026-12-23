/** Names, message shapes and the report format shared by the capture kit's scripts. */
import type { DomNode } from '../../sanitizer/dom.ts';
import type { FixtureHeader } from '../../sanitizer/fixture.ts';
import type { Json } from '../../sanitizer/sanitize.ts';

export const KIT_VERSION = '0.2.0';

/** Marks the kit's window messages between the two content-script worlds. */
export const CHANNEL = '__cw_capture_kit__';

export type MainOp =
  | 'status'
  | 'page-info'
  | 'initial-data'
  | 'player-response'
  | 'timeline'
  | 'guide'
  | 'navigate'
  | 'client-context'
  | 'length-fields'
  | 'reset-timeline';

export interface MainRequest {
  [CHANNEL]: 'req';
  id: number;
  op: MainOp;
  args?: Record<string, unknown>;
}

export interface MainResponse {
  [CHANNEL]: 'res';
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export type RunMode = 'owner' | 'lab';

export type Phase =
  | 'home'
  | 'subscriptions'
  | 'search'
  | 'watch-short'
  | 'inapp-long'
  | 'inapp-back'
  | 'inapp-short'
  | 'inapp-home'
  | 'cold-short'
  | 'cold-long'
  | 'done';

export const PHASES: readonly Phase[] = [
  'home',
  'subscriptions',
  'search',
  'watch-short',
  'inapp-long',
  'inapp-back',
  'inapp-short',
  'inapp-home',
  'cold-short',
  'cold-long',
  'done',
];

export interface BenchPlan {
  /** Player endpoint rounds: how many ids, at what concurrency. Each round uses ids no other round used. */
  endpoint: { ids: number; concurrency: number }[];
  /** Watch-page scrape rounds, stopping at the first match. */
  html: { ids: number; concurrency: number }[];
  /** One scrape read to the end, to learn where the fields sit. */
  htmlFull: boolean;
}

/**
 * Private run state, in the kit's own extension storage. It holds real video ids so that the run can
 * navigate. It is deleted when the run ends and no part of it is ever written to the report.
 */
export interface RunState {
  id: string;
  mode: RunMode;
  tabId: number | null;
  phase: Phase;
  /** When the current phase started (epoch ms). The background worker skips a phase that never ends. */
  phaseStartedAt: number;
  /**
   * Raised by the background worker each time it moves the run on by itself. A document that is
   * still working from an older count has been overtaken, and its writes are refused.
   */
  epoch: number;
  /** The page the run's video ids were read from, which is also a page with links to click. */
  idsFrom: 'home' | 'search' | null;
  /** How many extra ordinary videos were opened because no advertisement had been seen yet. */
  adHunt: number;
  /**
   * The kit switched YouTube's Autoplay on for the looping test, in a browser that is not signed in,
   * and has not switched it back yet.
   */
  autoplaySwitchedOn: boolean;
  /** Set just before an in-page navigation, to notice when YouTube answered with a full page load instead. */
  expectInApp: boolean;
  startedAt: number;
  bench: BenchPlan;
  /** Phases to skip, for partial runs in the lab. */
  skip: Phase[];
  /** How often each phase had to reload its page, so that a page that cannot be reached does not loop. */
  attempts: Partial<Record<Phase, number>>;
  priv: { shortIds: string[]; longIds: string[] };
}

export interface ReportFixture {
  name: string;
  header: FixtureHeader;
  data: Json | DomNode;
}

/** What the kit exports. Sanitised fixtures, and spike results made of numbers, booleans and names. */
export interface KitReport {
  kit: { version: string; sanitizerVersion: string };
  run: {
    mode: RunMode;
    captureDate: string;
    session: 'logged-in' | 'logged-out' | 'unknown';
    completed: boolean;
    phases: string[];
  };
  fixtures: ReportFixture[];
  spikes: Record<string, unknown>;
  errors: string[];
}

export type BackgroundRequest =
  | { type: 'whoami' }
  | { type: 'start-run'; mode: RunMode; bench?: BenchPlan; skip?: Phase[] }
  | { type: 'rules'; enable: boolean }
  | { type: 'rule-log' }
  /** From the run's own tab: the last step is done. */
  | { type: 'run-finished' }
  /** From the kit's page: the "Stop" button. */
  | { type: 'stop-run' };

export const STORAGE = { run: 'run', report: 'report', ruleLog: 'ruleLog' } as const;

/**
 * Where the run looks for Shorts when the home page shows none, which is the normal state of a
 * signed-out browser without watch history. One ordinary word, the same for every run.
 */
export const SEARCH_PATH = '/results?search_query=cooking';

/**
 * A phase that runs longer than this is skipped by the background worker. The longest a step can
 * legitimately take is the wait for an advertisement to end (100 s) and then its tests.
 */
export const PHASE_LIMIT_MS = 240_000;

/** A signed-out run opens at most this many extra ordinary videos while it has not seen an advertisement. */
export const AD_HUNT_LIMIT = 5;

export const nextPhase = (phase: Phase): Phase =>
  PHASES[Math.min(PHASES.indexOf(phase) + 1, PHASES.length - 1)] ?? 'done';

/** The page the run goes back to when a step had to be given up. */
export const idsPagePath = (run: Pick<RunState, 'idsFrom'>): string =>
  run.idsFrom === 'search' ? SEARCH_PATH : '/';

/** A signed-in run: 14 lookups, fewer than the wall itself will make for one page (24). */
export const OWNER_BENCH: BenchPlan = {
  endpoint: [
    { ids: 4, concurrency: 1 },
    { ids: 6, concurrency: 4 },
  ],
  html: [{ ids: 3, concurrency: 2 }],
  htmlFull: true,
};

/** The lab, and every signed-out run: 21 lookups. There is no account whose activity they could touch. */
export const LAB_BENCH: BenchPlan = {
  endpoint: [
    { ids: 4, concurrency: 1 },
    { ids: 6, concurrency: 4 },
    { ids: 6, concurrency: 8 },
  ],
  html: [{ ids: 4, concurrency: 2 }],
  htmlFull: true,
};
