export interface QAResult {
  passed: boolean;
  wordCount: number;
  issues: string[];
}

const MIN_WORD_COUNT = 150;
const MAX_META_DESCRIPTION_LENGTH = 300;

/**
 * Guards against "scaled content abuse" (Google's term for templated,
 * thin, ranking-oriented content) — the residual SEO risk of the
 * portal/hub model even though it avoids classic duplicate-content
 * problems. A page that's just a card grid with no real prose fails this.
 */
export function checkHubPageQuality(bodyMdx: string, title: string, metaDescription: string): QAResult {
  const issues: string[] = [];
  const wordCount = bodyMdx.split(/\s+/).filter(Boolean).length;

  if (wordCount < MIN_WORD_COUNT) {
    issues.push(`Body has only ${wordCount} words (minimum ${MIN_WORD_COUNT}) — looks thin/templated rather than substantive.`);
  }
  if (!title.trim()) issues.push("Missing title.");
  if (!metaDescription.trim()) issues.push("Missing meta description.");
  if (metaDescription.length > MAX_META_DESCRIPTION_LENGTH) {
    issues.push(`Meta description is ${metaDescription.length} chars (over ${MAX_META_DESCRIPTION_LENGTH}).`);
  }

  return { passed: issues.length === 0, wordCount, issues };
}
