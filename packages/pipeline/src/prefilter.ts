import { prisma } from "@dtw/db";
import { EMBEDDING_MODEL_NAME, cosineSimilarity, embedTexts } from "./embeddings.js";

export interface ViewSpec {
  name: string;
  slug: string;
  synonyms?: string[];
}

export interface PrefilterCandidate {
  pageId: string;
  url: string;
  title: string | null;
  keywordScore: number;
  embeddingScore: number;
  combinedScore: number;
}

export interface PrefilterResult {
  totalPages: number;
  embeddingsComputed: number;
  candidates: PrefilterCandidate[];
}

const KEYWORD_BOOST = 0.15;
const SHORTLIST_SIZE = 150;

/**
 * Computes embeddings for any page in the site that doesn't have one yet
 * (or whose content changed since its last embedding). Embeddings are
 * computed once per page, not once per view — reused across every view
 * requested for a site.
 */
export async function ensurePageEmbeddings(siteId: string): Promise<number> {
  const pages = await prisma.page.findMany({
    where: { siteId },
    include: { content: true, embedding: true },
  });

  const missing = pages.filter((p) => p.content && !p.embedding);
  if (missing.length === 0) return 0;

  const texts = missing.map((p) => buildEmbeddingText(p.title, p.content?.mainText ?? ""));
  const vectors = await embedTexts(texts);

  for (let i = 0; i < missing.length; i++) {
    await prisma.pageEmbedding.upsert({
      where: { pageId: missing[i].id },
      create: { pageId: missing[i].id, vector: vectors[i], model: EMBEDDING_MODEL_NAME },
      update: { vector: vectors[i], model: EMBEDDING_MODEL_NAME },
    });
  }
  return missing.length;
}

function buildEmbeddingText(title: string | null, mainText: string): string {
  return [title ?? "", mainText].filter(Boolean).join("\n\n");
}

/**
 * Cheap funnel before any Claude call: keyword match against the view name
 * + synonyms, then embedding similarity, to shortlist candidate pages for
 * classification. No LLM calls happen here.
 */
export async function prefilterPagesForView(siteId: string, view: ViewSpec): Promise<PrefilterResult> {
  const embeddingsComputed = await ensurePageEmbeddings(siteId);

  const pages = await prisma.page.findMany({
    where: { siteId },
    include: { content: true, embedding: true },
  });

  const keywords = [view.name.toLowerCase(), ...(view.synonyms ?? []).map((s) => s.toLowerCase())];
  const [viewVector] = await embedTexts([[view.name, ...(view.synonyms ?? [])].join(", ")]);

  const scored: PrefilterCandidate[] = [];
  for (const page of pages) {
    if (!page.content || !page.embedding) continue;

    const haystack = `${page.title ?? ""} ${page.content.mainText}`.toLowerCase();
    let keywordScore = 0;
    for (const kw of keywords) {
      if (kw && haystack.includes(kw)) keywordScore += 1;
    }

    const vector = page.embedding.vector as number[];
    const embeddingScore = cosineSimilarity(vector, viewVector);
    const combinedScore = embeddingScore + keywordScore * KEYWORD_BOOST;

    scored.push({
      pageId: page.id,
      url: page.url,
      title: page.title,
      keywordScore,
      embeddingScore,
      combinedScore,
    });
  }

  scored.sort((a, b) => b.combinedScore - a.combinedScore);

  return {
    totalPages: pages.length,
    embeddingsComputed,
    candidates: scored.slice(0, SHORTLIST_SIZE),
  };
}
