/**
 * Capture kit, isolated world: what must happen at `document_start`, and the plumbing the run uses.
 *
 * Importing this module has side effects, on purpose. They run before any of YouTube's scripts:
 * the origin marker is stripped the way the product's Router will strip it (ARCHITECTURE.md
 * section 4.1), and a counter starts for navigations the kit did not ask for.
 */
import { stripMarker } from '../../../src/yt/adapters.ts';
import {
  CHANNEL,
  STORAGE,
  type KitReport,
  type MainOp,
  type MainResponse,
  type RunState,
} from './protocol.ts';
import { emptyReport } from './report.ts';

export { localDate } from './report.ts';

export const isolatedStart = Math.round(performance.now());

export interface MarkerResult {
  /** The URL carried the marker when the document started. */
  had: boolean;
  origin?: 'shorts' | 'wall' | null;
  /** When the marker was stripped, in ms since navigation start. */
  at?: number;
  /** `history.state` before the strip. */
  stateWasNull?: boolean;
  failed?: boolean;
}

export const marker: MarkerResult = (() => {
  const stripped = stripMarker(location.search);
  if (!stripped.marked) return { had: false };
  const stateWasNull = history.state === null;
  try {
    history.replaceState(history.state, '', `${location.pathname}${stripped.search}${location.hash}`);
  } catch {
    return { had: true, origin: stripped.origin, failed: true };
  }
  return { had: true, origin: stripped.origin, at: Math.round(performance.now()), stateWasNull };
})();

/** Events seen by this world since the document started. */
export const seen = { navStarts: 0, navFinishes: 0, restoredFromCache: false };
document.addEventListener('yt-navigate-start', () => (seen.navStarts += 1), true);
document.addEventListener('yt-navigate-finish', () => (seen.navFinishes += 1), true);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) seen.restoredFromCache = true;
});

/**
 * A document that comes back from the back/forward cache resumes its old script where it stopped,
 * while the run has moved on in other documents. Such a document must not write anything.
 */
export class StaleDocument extends Error {
  constructor() {
    super('this document was restored from the back/forward cache');
    this.name = 'StaleDocument';
  }
}
const assertLive = (): void => {
  if (seen.restoredFromCache) throw new StaleDocument();
};

/** The run was stopped, replaced or moved on by the background worker while this document was working on it. */
export class RunStopped extends Error {
  constructor() {
    super('the run was stopped');
    this.name = 'RunStopped';
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `condition` until it holds or the time is up. Returns whether it held. */
export async function until(
  condition: () => unknown | Promise<unknown>,
  timeoutMs: number,
  stepMs = 150,
): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    try {
      if (await condition()) return true;
    } catch {
      // a failing check counts as "not yet"
    }
    if (performance.now() >= deadline) return false;
    await sleep(stepMs);
  }
}

interface Waiter {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const waiters = new Map<number, Waiter>();
let nextRequest = 1;

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const message = event.data as Partial<MainResponse> | null;
  if (
    typeof message !== 'object' ||
    message === null ||
    message[CHANNEL] !== 'res' ||
    typeof message.id !== 'number'
  )
    return;
  const waiter = waiters.get(message.id);
  if (waiter === undefined) return;
  waiters.delete(message.id);
  clearTimeout(waiter.timer);
  if (message.ok) waiter.resolve(message.result);
  else waiter.reject(new Error(typeof message.error === 'string' ? message.error : 'page-world error'));
});

/** Asks the kit's page-world script for something. See main-world.ts for what each request returns. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are loose JSON, checked where they are used
export function rpc<T = any>(op: MainOp, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = nextRequest;
    nextRequest += 1;
    const timer = setTimeout(() => {
      waiters.delete(id);
      reject(new Error(`no answer from the page world: ${op}`));
    }, timeoutMs);
    waiters.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    window.postMessage({ [CHANNEL]: 'req', id, op, args }, location.origin);
  });
}

export async function loadRun(): Promise<RunState | undefined> {
  const stored = await chrome.storage.local.get(STORAGE.run);
  return stored[STORAGE.run] as RunState | undefined;
}

/** Throws unless `run` is still the stored run, and the background worker has not moved it on since. */
export async function assertCurrent(run: RunState): Promise<void> {
  const stored = await loadRun();
  if (stored?.id !== run.id || stored.epoch !== run.epoch) throw new RunStopped();
}

/** Saves the run's progress, unless the run was stopped, replaced or moved on in the meantime. */
export async function saveRun(run: RunState): Promise<void> {
  assertLive();
  await assertCurrent(run);
  await chrome.storage.local.set({ [STORAGE.run]: run });
}

export async function loadReport(mode: RunState['mode'] = 'owner'): Promise<KitReport> {
  const stored = await chrome.storage.local.get(STORAGE.report);
  return (stored[STORAGE.report] as KitReport | undefined) ?? emptyReport(mode);
}

/** Read, change and write the report. The run is a single tab working in sequence, so this does not race. */
export async function updateReport(
  edit: (report: KitReport) => void,
  mode: RunState['mode'] = 'owner',
): Promise<void> {
  assertLive();
  const report = await loadReport(mode);
  edit(report);
  assertLive();
  await chrome.storage.local.set({ [STORAGE.report]: report });
}

/** The one write a restored document makes: a line in the report saying that it happened. */
export async function noteRestore(): Promise<void> {
  const report = await loadReport();
  report.errors.push('a page of the run came back from the back/forward cache and was reloaded');
  await chrome.storage.local.set({ [STORAGE.report]: report });
}

/** Error text for the report: the kind of error and a message reduced to plain words. */
export function describeError(error: unknown): string {
  const name = error instanceof Error ? error.name : 'Error';
  const message = error instanceof Error ? error.message : String(error);
  return `${name}: ${message.replace(/[^A-Za-z0-9 _.,:()'-]/g, '?').slice(0, 160)}`;
}

export const note = (text: string): Promise<void> =>
  updateReport((report) => void report.errors.push(text.slice(0, 240)));
