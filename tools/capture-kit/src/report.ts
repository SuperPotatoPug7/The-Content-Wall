/** The empty report. Kept free of page code so the background worker and the kit's own page can use it. */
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
