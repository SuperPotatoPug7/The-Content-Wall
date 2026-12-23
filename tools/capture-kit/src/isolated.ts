/**
 * Capture kit, isolated world (`document_start`): the entry point of the scripted run.
 *
 * It does nothing unless the kit's own page started a run for this very tab. `env.ts` is imported
 * first, for what has to happen before YouTube's scripts run.
 */
import { loadRun, noteRestore, RunStopped, seen, StaleDocument } from './env.ts';
import { drive } from './phases.ts';
import { STORAGE } from './protocol.ts';

/** A run that has not finished after this long is abandoned, and its private state deleted. */
const MAX_RUN_MS = 20 * 60_000;

async function main(): Promise<void> {
  const run = await loadRun();
  if (run === undefined) return;
  if (run.phase === 'done' || Date.now() - run.startedAt > MAX_RUN_MS) {
    await chrome.storage.local.remove(STORAGE.run);
    return;
  }
  const me = (await chrome.runtime.sendMessage({ type: 'whoami' })) as { tabId?: number | null } | undefined;
  if (typeof me?.tabId !== 'number' || me.tabId !== run.tabId) return;

  // The run moves through several documents. One that is brought back from the back/forward cache
  // would carry on from an old step, so it is stopped (env.ts refuses its writes) and reloaded.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    seen.restoredFromCache = true;
    void noteRestore()
      .catch(() => undefined)
      .finally(() => location.reload());
  });

  try {
    await drive(run);
  } catch (error) {
    if (!(error instanceof StaleDocument) && !(error instanceof RunStopped)) throw error;
  }
}

void main();
