import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { prisma } from "@dtw/db";
import type { PrefilterCandidate, ViewSpec } from "./prefilter.js";

export const CATEGORIES = ["Programs", "Faculty", "Research", "News", "Admissions", "Other"] as const;

const ClassificationSchema = z.object({
  isRelevant: z.boolean(),
  score: z.number().min(0).max(1),
  category: z.enum(CATEGORIES),
  excerpt: z.string(),
});

// Haiku is cheap/fast and plenty for a bounded classify-with-tool-schema
// task; this isn't hub-page prose generation (that's M5, which needs the
// stronger model).
const MODEL = "claude-haiku-4-5-20251001";
const MAX_PAGE_CHARS = 6000;
const MAX_RETRIES = 5;
const DEFAULT_RETRY_DELAY_MS = 5_000;

let cachedClient: Anthropic | null = null;
function getClient(): Anthropic {
  if (!cachedClient) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    cachedClient = new Anthropic({ apiKey });
  }
  return cachedClient;
}

const CLASSIFY_TOOL: Anthropic.Tool = {
  name: "classify_page",
  description:
    "Classify whether a crawled web page is genuinely relevant to a given thematic view, and if so, categorize and excerpt it.",
  input_schema: {
    type: "object",
    properties: {
      isRelevant: {
        type: "boolean",
        description: "Whether this page has genuine, substantive relevance to the view — not just a passing mention.",
      },
      score: {
        type: "number",
        description: "Relevance score from 0 (not relevant) to 1 (highly relevant).",
      },
      category: {
        type: "string",
        enum: [...CATEGORIES],
        description: "Which category bucket this page belongs to, for organizing the view's hub navigation.",
      },
      excerpt: {
        type: "string",
        description:
          "A short 1-2 sentence excerpt or paraphrase, grounded strictly in the page's actual content, suitable as a card summary linking to this page.",
      },
    },
    required: ["isRelevant", "score", "category", "excerpt"],
  },
};

function buildPrompt(view: ViewSpec, page: { title: string | null; url: string; mainText: string }): string {
  const synonyms = view.synonyms?.length ? ` (related terms: ${view.synonyms.join(", ")})` : "";
  return `View: "${view.name}"${synonyms}

Page title: ${page.title ?? "(untitled)"}
Page URL: ${page.url}
Page content:
"""
${page.mainText.slice(0, MAX_PAGE_CHARS)}
"""

Classify this page's relevance to the "${view.name}" view.`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function classifyOnePage(
  view: ViewSpec,
  page: { title: string | null; url: string; mainText: string },
): Promise<z.infer<typeof ClassificationSchema> | null> {
  const client = getClient();
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const message = await client.messages.create({
        model: MODEL,
        max_tokens: 500,
        tools: [CLASSIFY_TOOL],
        tool_choice: { type: "tool", name: "classify_page" },
        messages: [{ role: "user", content: buildPrompt(view, page) }],
      });

      const toolUse = message.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (!toolUse) return null;

      const parsed = ClassificationSchema.safeParse(toolUse.input);
      return parsed.success ? parsed.data : null;
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 429 && attempt < MAX_RETRIES) {
        const delay = DEFAULT_RETRY_DELAY_MS * 2 ** attempt;
        console.warn(`[classify] rate limited, retrying in ${(delay / 1000).toFixed(0)}s (attempt ${attempt + 1}/${MAX_RETRIES})...`);
        await sleep(delay);
        continue;
      }
      throw err;
    }
  }
  throw new Error("classify_page: exhausted retries after repeated rate limiting");
}

export interface ClassifyResult {
  totalCandidates: number;
  skippedUnchanged: number;
  classified: number;
  relevant: number;
}

/**
 * Classifies the prefilter shortlist for a view via Claude, one page at a
 * time (synchronous Messages API, not the Batches API — at this corpus
 * size, ~90-150 pages/view, Batches' unpredictable minutes-to-hours
 * completion window costs more in iteration time than its ~50% API
 * discount saves; worth revisiting once corpus size actually demands it).
 * Skips any page whose content hash hasn't changed since it was last
 * classified for this view.
 */
export async function classifyPagesForView(
  view: { id: string; name: string; slug: string; synonyms?: string[] },
  candidates: PrefilterCandidate[],
): Promise<ClassifyResult> {
  const pageIds = candidates.map((c) => c.pageId);
  const pages = await prisma.page.findMany({
    where: { id: { in: pageIds } },
    include: { content: true },
  });
  const existing = await prisma.pageViewRelevance.findMany({
    where: { viewId: view.id, pageId: { in: pageIds } },
  });
  const existingByPage = new Map(existing.map((e) => [e.pageId, e]));

  let skippedUnchanged = 0;
  let classified = 0;

  for (const page of pages) {
    if (!page.content || !page.contentHash) continue;

    const prior = existingByPage.get(page.id);
    if (prior && prior.contentHashAtClassification === page.contentHash) {
      skippedUnchanged++;
      continue;
    }

    const result = await classifyOnePage(view, {
      title: page.title,
      url: page.url,
      mainText: page.content.mainText,
    });
    if (!result) continue;

    await prisma.pageViewRelevance.upsert({
      where: { pageId_viewId: { pageId: page.id, viewId: view.id } },
      create: {
        pageId: page.id,
        viewId: view.id,
        score: result.isRelevant ? result.score : 0,
        category: result.category,
        excerpt: result.excerpt,
        contentHashAtClassification: page.contentHash,
      },
      update: {
        score: result.isRelevant ? result.score : 0,
        category: result.category,
        excerpt: result.excerpt,
        contentHashAtClassification: page.contentHash,
        classifiedAt: new Date(),
      },
    });

    classified++;
  }

  await prisma.view.update({ where: { id: view.id }, data: { status: "classified" } });

  const relevant = await prisma.pageViewRelevance.count({
    where: { viewId: view.id, pageId: { in: pageIds }, score: { gt: 0 } },
  });

  return { totalCandidates: candidates.length, skippedUnchanged, classified, relevant };
}
