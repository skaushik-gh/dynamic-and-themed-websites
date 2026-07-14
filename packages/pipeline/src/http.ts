/**
 * Shared 429 retry/backoff, previously duplicated near-verbatim across
 * embeddings.ts, classify.ts, and generate.ts. Handles both shapes seen in
 * this codebase: SDK calls that throw an error with a `.status` property
 * (Anthropic SDK), and raw `fetch` calls that return a Response with
 * `res.status` (Voyage) — the latter must throw a RetryableError to be
 * caught uniformly, since a 429 Response isn't itself an exception.
 */
export class RetryableError extends Error {
  retryAfterMs?: number;
  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryable(err: unknown): boolean {
  if (err instanceof RetryableError) return true;
  const status = (err as { status?: number } | undefined)?.status;
  return status === 429;
}

export interface WithRetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  label: string;
}

export async function withRetry<T>(fn: () => Promise<T>, opts: WithRetryOptions): Promise<T> {
  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryable(err) || attempt >= opts.maxRetries) throw err;
      const delay = err instanceof RetryableError && err.retryAfterMs != null ? err.retryAfterMs : opts.baseDelayMs * 2 ** attempt;
      console.warn(`[${opts.label}] rate limited, retrying in ${(delay / 1000).toFixed(0)}s (attempt ${attempt + 1}/${opts.maxRetries})...`);
      await sleep(delay);
    }
  }
  throw new Error(`${opts.label}: exhausted retries after repeated rate limiting`);
}
