const VOYAGE_API_URL = "https://api.voyageai.com/v1/embeddings";
export const EMBEDDING_MODEL_NAME = "voyage-3.5-lite";

// Sized to stay well under Voyage's no-payment-method tier limits (3 RPM,
// 10K TPM at time of writing): 6 texts * ~2000 chars (~500 tokens each)
// keeps a single batch to ~3K tokens, so even back-to-back requests within
// one minute stay under the token cap — a 32-text batch blew straight
// through 10K TPM in one request, which backoff/retry can never fix since
// the same oversized request re-fails no matter how long you wait.
const MAX_CHARS_PER_TEXT = 2000;
const BATCH_SIZE = 6;
const MAX_RETRIES = 6;
const DEFAULT_RETRY_DELAY_MS = 20_000;
const INTER_BATCH_DELAY_MS = 21_000;

interface VoyageEmbeddingItem {
  embedding: number[];
  index: number;
}

interface VoyageEmbeddingResponse {
  data: VoyageEmbeddingItem[];
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(res: Response, attempt: number): number {
  const retryAfter = res.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (!Number.isNaN(seconds)) return seconds * 1000;
  }
  // Exponential backoff as a fallback (Voyage's free-tier limit is a low
  // requests-per-minute cap, so this needs to be able to wait tens of
  // seconds, not milliseconds).
  return DEFAULT_RETRY_DELAY_MS * 2 ** attempt;
}

async function embedBatch(batch: string[], apiKey: string): Promise<number[][]> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const res = await fetch(VOYAGE_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ input: batch, model: EMBEDDING_MODEL_NAME }),
    });

    if (res.status === 429 && attempt < MAX_RETRIES) {
      const delay = retryDelayMs(res, attempt);
      console.warn(`[embeddings] rate limited, retrying in ${(delay / 1000).toFixed(0)}s (attempt ${attempt + 1}/${MAX_RETRIES})...`);
      await sleep(delay);
      continue;
    }

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Voyage embeddings request failed: HTTP ${res.status} ${body}`);
    }

    const data = (await res.json()) as VoyageEmbeddingResponse;
    return [...data.data].sort((a, b) => a.index - b.index).map((item) => item.embedding);
  }
  throw new Error("Voyage embeddings request failed: exhausted retries after repeated rate limiting");
}

/** Batched Voyage AI embeddings. API key is read lazily (never at import time). */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  const apiKey = process.env.VOYAGE_API_KEY;
  if (!apiKey) {
    throw new Error("VOYAGE_API_KEY is not set");
  }

  const results: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    if (i > 0) await sleep(INTER_BATCH_DELAY_MS); // proactive pacing, not just reactive to 429s
    const batch = texts.slice(i, i + BATCH_SIZE).map((t) => truncate(t, MAX_CHARS_PER_TEXT));
    results.push(...(await embedBatch(batch, apiKey)));
  }
  return results;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
