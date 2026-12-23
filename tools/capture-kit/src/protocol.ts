/** Names, message shapes and the report format shared by the capture kit's scripts. */
import type { DomNode } from '../../sanitizer/dom.ts';
import type { FixtureHeader } from '../../sanitizer/fixture.ts';
import type { Json } from '../../sanitizer/sanitize.ts';

export const KIT_VERSION = '0.1.0';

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
  | { type: 'open-panel' };

export const STORAGE = { run: 'run', report: 'report', ruleLog: 'ruleLog' } as const;

export const OWNER_BENCH: BenchPlan = {
  endpoint: [{ ids: 6, concurrency: 4 }],
  html: [{ ids: 2, concurrency: 2 }],
  htmlFull: false,
};

export const LAB_BENCH: BenchPlan = {
  endpoint: [
    { ids: 4, concurrency: 1 },
    { ids: 6, concurrency: 4 },
    { ids: 6, concurrency: 8 },
  ],
  html: [{ ids: 4, concurrency: 2 }],
  htmlFull: true,
};
