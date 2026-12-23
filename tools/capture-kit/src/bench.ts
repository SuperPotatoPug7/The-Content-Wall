/**
 * Duration lookups, measured the way the product will make them: from the isolated world of a
 * content script, same-origin, with the page's cookies, never following a redirect
 * (ARCHITECTURE.md sections 5 and 8.5). The results are timings, sizes and flags. No id, no title
 * and no duration is kept: a sample's length is only compared in the page and then dropped.
 */

const round = (ms: number): number => Math.round(ms);

export interface EndpointSample {
  ok: boolean;
  status: number;
  /** The response type, to notice an opaque redirect. */
  type: string;
  msHeaders: number | null;
  ms: number;
  chars: number;
  hasLength: boolean;
  /** PRIVATE: the length in seconds, compared in the page with the item's own fields. Never written to the report. */
  length: number | null;
  shortsFlag: boolean | 'missing';
  playability: string | null;
  error: string | null;
}

const PLAYABILITY = /^[A-Z][A-Z_]{0,39}$/;
const errorName = (error: unknown): string => (error instanceof Error ? error.name : 'Error');

/** `POST /youtubei/v1/player` with the page's own client context: the lookup's first source. */
export async function playerEndpoint(
  videoId: string,
  context: unknown,
  timeoutMs: number,
): Promise<EndpointSample> {
  const started = performance.now();
  const sample: EndpointSample = {
    ok: false,
    status: 0,
    type: 'none',
    msHeaders: null,
    ms: 0,
    chars: 0,
    hasLength: false,
    length: null,
    shortsFlag: 'missing',
    playability: null,
    error: null,
  };
  try {
    const response = await fetch('/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ context, videoId }),
      credentials: 'same-origin',
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    sample.msHeaders = round(performance.now() - started);
    sample.status = response.status;
    sample.type = response.type;
    const body = await response.text();
    sample.chars = body.length;
    if (response.ok) {
      const parsed = JSON.parse(body) as {
        videoDetails?: { lengthSeconds?: unknown };
        microformat?: { playerMicroformatRenderer?: { isShortsEligible?: unknown } };
        playabilityStatus?: { status?: unknown };
      } | null;
      const length = parsed?.videoDetails?.lengthSeconds;
      const flag = parsed?.microformat?.playerMicroformatRenderer?.isShortsEligible;
      const status = parsed?.playabilityStatus?.status;
      sample.hasLength =
        (typeof length === 'string' && /^[0-9]+$/.test(length)) || typeof length === 'number';
      sample.length = sample.hasLength && Number.isFinite(Number(length)) ? Number(length) : null;
      sample.shortsFlag = typeof flag === 'boolean' ? flag : 'missing';
      sample.playability = typeof status === 'string' && PLAYABILITY.test(status) ? status : null;
      sample.ok = sample.hasLength;
    }
  } catch (error) {
    sample.error = errorName(error);
  }
  sample.ms = round(performance.now() - started);
  return sample;
}

export interface HtmlSample {
  ok: boolean;
  status: number;
  type: string;
  msHeaders: number | null;
  /** Time and position at which `lengthSeconds` was found. */
  msMatch: number | null;
  charsAtMatch: number | null;
  /** Position of the Shorts flag, when the page was read that far. */
  charsAtFlag: number | null;
  ms: number;
  /** Characters read; the whole page when the read was not stopped early. */
  chars: number;
  stoppedEarly: boolean;
  error: string | null;
}

const LENGTH = /"lengthSeconds":"[0-9]+"/;
const FLAG = /"isShortsEligible":(?:true|false)/;
const WINDOW = 64;

/** `GET /watch?v=<id>`, read as a stream and searched for `lengthSeconds`: the lookup's fallback source. */
export async function watchHtml(
  videoId: string,
  stopAtMatch: boolean,
  timeoutMs: number,
): Promise<HtmlSample> {
  const started = performance.now();
  const sample: HtmlSample = {
    ok: false,
    status: 0,
    type: 'none',
    msHeaders: null,
    msMatch: null,
    charsAtMatch: null,
    charsAtFlag: null,
    ms: 0,
    chars: 0,
    stoppedEarly: false,
    error: null,
  };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const response = await fetch(`/watch?v=${videoId}`, {
      credentials: 'same-origin',
      redirect: 'manual',
      cache: 'no-store',
      signal: abort.signal,
    });
    sample.msHeaders = round(performance.now() - started);
    sample.status = response.status;
    sample.type = response.type;
    if (response.ok && response.body !== null) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let tail = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        const windowed = tail + text;
        if (sample.charsAtMatch === null) {
          const found = LENGTH.exec(windowed);
          if (found) {
            sample.charsAtMatch = sample.chars - tail.length + found.index;
            sample.msMatch = round(performance.now() - started);
          }
        }
        if (sample.charsAtFlag === null) {
          const found = FLAG.exec(windowed);
          if (found) sample.charsAtFlag = sample.chars - tail.length + found.index;
        }
        sample.chars += text.length;
        tail = windowed.slice(-WINDOW);
        if (stopAtMatch && sample.charsAtMatch !== null) {
          sample.stoppedEarly = true;
          abort.abort();
          break;
        }
      }
      sample.ok = sample.charsAtMatch !== null;
    }
  } catch (error) {
    if (!sample.stoppedEarly) sample.error = errorName(error);
  } finally {
    clearTimeout(timer);
  }
  sample.ms = round(performance.now() - started);
  return sample;
}

/** Runs `work` over `items` with at most `concurrency` in flight, and times the whole batch. */
export async function pool<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T) => Promise<R>,
): Promise<{ results: R[]; wallMs: number }> {
  const started = performance.now();
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await work(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return { results, wallMs: round(performance.now() - started) };
}

export interface Distribution {
  n: number;
  min: number | null;
  p50: number | null;
  p90: number | null;
  max: number | null;
}

export function distribution(values: readonly (number | null)[]): Distribution {
  const sorted = values.filter((value): value is number => typeof value === 'number').sort((a, b) => a - b);
  const at = (q: number): number | null =>
    sorted.length === 0 ? null : (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? null);
  return { n: sorted.length, min: sorted[0] ?? null, p50: at(0.5), p90: at(0.9), max: sorted.at(-1) ?? null };
}
