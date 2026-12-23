/**
 * The report's beginning and end. Kept free of page code so that the background worker and the kit's
 * own page can use it.
 */
import { SANITIZER_VERSION } from '../../sanitizer/synth.ts';
import { KIT_VERSION, type KitReport, type RunMode } from './protocol.ts';

/** Today's date where the browser is, `YYYY-MM-DD`. */
export const localDate = (): string => {
  const today = new Date();
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${today.getFullYear()}-${two(today.getMonth() + 1)}-${two(today.getDate())}`;
};

export function emptyReport(mode: RunMode): KitReport {
  return {
    kit: { version: KIT_VERSION, sanitizerVersion: SANITIZER_VERSION },
    run: { mode, captureDate: localDate(), session: 'unknown', completed: false, phases: [] },
    fixtures: [],
    spikes: {},
    errors: [],
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the report's spike section is loose JSON
type Loose = Record<string, any>;

/** What the run saw of advertisements, over all its steps. Counts only. */
export interface AdSummary {
  /** Steps in which a video played. */
  videos: number;
  /** Steps in which an advertisement was seen. */
  withAd: number;
  /** Player data the run looked at, and how much of it named, filled or had lost its ad fields (`AdFieldsShape`). */
  playerData: number;
  adFieldsNamed: number;
  adFieldsFilled: number;
  adFieldsReplaced: number;
}

const AD_SUMMARY = 'ad-summary';

export function adSummary(report: Pick<KitReport, 'spikes'>): AdSummary {
  const summary: AdSummary = {
    videos: 0,
    withAd: 0,
    playerData: 0,
    adFieldsNamed: 0,
    adFieldsFilled: 0,
    adFieldsReplaced: 0,
  };
  const countFields = (player: Loose | null | undefined): void => {
    const fields = player?.adFields as Loose | undefined;
    if (fields === undefined || fields === null) return;
    summary.playerData += 1;
    if (fields.named > 0) summary.adFieldsNamed += 1;
    if (fields.filled > 0) summary.adFieldsFilled += 1;
    if (fields.replaced > 0) summary.adFieldsReplaced += 1;
  };
  for (const [key, value] of Object.entries(report.spikes)) {
    if (key === AD_SUMMARY || typeof value !== 'object' || value === null) continue;
    const spike = value as Loose;
    if (spike.playback?.playing === true || spike.playback?.contentPlaying === true) summary.videos += 1;
    if (spike.playback?.adSeen === true || spike.timeline?.adSeen === true) summary.withAd += 1;
    countFields(spike.player);
    for (const nav of (spike.timeline?.navs as Loose[] | undefined) ?? []) countFields(nav.shape?.player);
  }
  return summary;
}

/** One line for the kit's page when a signed-out run, which is the one meant to see an ad, saw none. */
export function adNote(summary: AdSummary): string | null {
  if (summary.withAd > 0 || summary.videos === 0) return null;
  const start = `no advertisement played in ${summary.videos} video(s)`;
  if (summary.adFieldsReplaced > 0 || summary.adFieldsNamed > summary.adFieldsFilled)
    return `${start}, and ad fields of the page data had been emptied or replaced, which is what an ad blocker does: the ad check needs a browser without one`;
  if (summary.adFieldsFilled > 0) return `${start}, although the page data announced one`;
  return `${start}, and the page data announced none`;
}

/** The last write of a run, wherever it ends: the ad summary, its note, and the mark that the run is complete. */
export function closeReport(report: KitReport): void {
  const summary = adSummary(report);
  report.spikes[AD_SUMMARY] = summary;
  const line = report.run.session === 'logged-out' ? adNote(summary) : null;
  if (line !== null && !report.errors.includes(line)) report.errors.push(line);
  report.run.completed = true;
}
