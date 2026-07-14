import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@dtw/db";
import { CATEGORIES } from "./classify.js";
import { checkHubPageQuality } from "./qa.js";

// Sonnet, not Haiku — this is user-facing published prose, not a bounded
// classification task, so generation quality matters more than cost here.
const MODEL = "claude-sonnet-5";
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RelevantPage {
  pageId: string;
  url: string;
  title: string | null;
  category: string;
  score: number;
  excerpt: string;
}

async function writeIntro(prompt: string): Promise<string> {
  const client = getClient();
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const message = await client.messages.create({
        model: MODEL,
        max_tokens: 600,
        messages: [{ role: "user", content: prompt }],
      });
      const text = message.content.find((b): b is Anthropic.TextBlock => b.type === "text");
      return text?.text.trim() ?? "";
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 429 && attempt < MAX_RETRIES) {
        const delay = DEFAULT_RETRY_DELAY_MS * 2 ** attempt;
        console.warn(`[generate] rate limited, retrying in ${(delay / 1000).toFixed(0)}s (attempt ${attempt + 1}/${MAX_RETRIES})...`);
        await sleep(delay);
        continue;
      }
      throw err;
    }
  }
  throw new Error("writeIntro: exhausted retries after repeated rate limiting");
}

export function slugifyCategory(category: string): string {
  return category
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function firstSentence(text: string, maxLength: number): string {
  const sentence = text.split(/(?<=[.!?])\s/)[0] ?? text;
  return sentence.length > maxLength ? `${sentence.slice(0, maxLength - 1)}…` : sentence;
}

/**
 * The QA "thin content" check needs to reflect the actual substance a
 * visitor/crawler sees — intro prose plus the real cards rendered from
 * PageViewRelevance — even though only the prose lives in bodyMdx (cards
 * are rendered by the web app, not embedded as generated markdown). Used
 * at publish time, when the in-memory page/category data from generation
 * is no longer available and must be re-fetched.
 */
export async function computePublishQaText(viewId: string, slug: string, bodyMdx: string): Promise<string> {
  if (slug === "") {
    const top = await prisma.pageViewRelevance.findMany({
      where: { viewId, score: { gt: 0 } },
      orderBy: { score: "desc" },
      take: 6,
    });
    return `${bodyMdx} ${top.map((p) => p.excerpt).join(" ")}`;
  }

  const categoryName = CATEGORIES.find((c) => slugifyCategory(c) === slug);
  if (!categoryName) return bodyMdx;

  const rows = await prisma.pageViewRelevance.findMany({
    where: { viewId, category: categoryName, score: { gt: 0 } },
  });
  return `${bodyMdx} ${rows.map((p) => p.excerpt).join(" ")}`;
}

function buildLandingPrompt(viewName: string, byCategory: Map<string, RelevantPage[]>): string {
  const summary = [...byCategory.entries()]
    .map(
      ([cat, pages]) =>
        `${cat} (${pages.length} pages): ${pages
          .slice(0, 5)
          .map((p) => `"${p.title}" — ${p.excerpt}`)
          .join(" | ")}`,
    )
    .join("\n");

  return `You are writing the introduction for a "${viewName}" hub page that curates and organizes existing content from a university website around this theme. This hub page links out to the original pages — it does not replace or duplicate them.

Grounded material found, organized by category:
${summary}

Write a substantive 2-3 paragraph introduction (150-250 words) for this "${viewName}" hub page. It should:
- Synthesize genuinely specific facts from the material above (program names, facility names, notable details) — do not invent anything not grounded in the material.
- Explain what a visitor will find organized on this hub.
- Avoid generic filler ("explore our vibrant community" style language) — be concrete and specific.

Write only the introduction prose. No heading, no bullet list of links (those are added separately).`;
}

function buildCategoryPrompt(viewName: string, category: string, pages: RelevantPage[]): string {
  const summary = pages.map((p) => `"${p.title}" — ${p.excerpt}`).join("\n");

  return `You are writing a short introduction for the "${category}" section of a "${viewName}" hub page on a university website. This section curates existing pages — it does not replace or duplicate them.

Grounded material for this section:
${summary}

Write a substantive 1-2 paragraph introduction (80-150 words) for this "${category}" section. Synthesize genuinely specific facts from the material above. Avoid generic filler. Write only the introduction prose, no heading.`;
}

export interface GenerateResult {
  viewSlug: string;
  pagesGenerated: number;
  qaWarnings: { slug: string; issues: string[] }[];
}

export async function generateHubPages(view: { id: string; name: string; slug: string }): Promise<GenerateResult> {
  const relevance = await prisma.pageViewRelevance.findMany({
    where: { viewId: view.id, score: { gt: 0 } },
    orderBy: { score: "desc" },
    include: { page: { select: { url: true, title: true } } },
  });

  if (relevance.length === 0) {
    throw new Error(`No relevant pages found for view "${view.name}" — run classify first.`);
  }

  const pages: RelevantPage[] = relevance.map((r) => ({
    pageId: r.pageId,
    url: r.page.url,
    title: r.page.title,
    category: r.category,
    score: r.score,
    excerpt: r.excerpt,
  }));

  const byCategory = new Map<string, RelevantPage[]>();
  for (const p of pages) {
    const list = byCategory.get(p.category) ?? [];
    list.push(p);
    byCategory.set(p.category, list);
  }

  const qaWarnings: { slug: string; issues: string[] }[] = [];
  let pagesGenerated = 0;

  // Landing page. bodyMdx is *only* the intro prose — category nav and
  // featured cards are rendered by the web app straight from
  // PageViewRelevance, not embedded as LLM-written links/markdown, so a
  // stale or malformed link can't get baked into generated content. QA
  // still checks against intro + card excerpts combined (the actual
  // substance a visitor/crawler sees), even though only the intro is
  // stored in bodyMdx.
  {
    const intro = await writeIntro(buildLandingPrompt(view.name, byCategory));
    const title = `${view.name} at Illinois`;
    const metaDescription = firstSentence(intro, 200);

    const qaText = `${intro} ${pages.slice(0, 6).map((p) => p.excerpt).join(" ")}`;
    const qa = checkHubPageQuality(qaText, title, metaDescription);
    if (!qa.passed) qaWarnings.push({ slug: "(landing)", issues: qa.issues });

    await prisma.hubPage.upsert({
      where: { viewId_slug: { viewId: view.id, slug: "" } },
      create: { viewId: view.id, slug: "", title, metaDescription, bodyMdx: intro, status: "draft" },
      update: { title, metaDescription, bodyMdx: intro, status: "draft", generatedAt: new Date() },
    });
    pagesGenerated++;
  }

  // Category pages — same principle: bodyMdx is prose only, cards are
  // rendered from PageViewRelevance by the web app.
  for (const [category, catPages] of byCategory) {
    const intro = await writeIntro(buildCategoryPrompt(view.name, category, catPages));
    const title = `${category} — ${view.name} at Illinois`;
    const metaDescription = firstSentence(intro, 200);
    const slug = slugifyCategory(category);

    const qaText = `${intro} ${catPages.map((p) => p.excerpt).join(" ")}`;
    const qa = checkHubPageQuality(qaText, title, metaDescription);
    if (!qa.passed) qaWarnings.push({ slug, issues: qa.issues });

    await prisma.hubPage.upsert({
      where: { viewId_slug: { viewId: view.id, slug } },
      create: { viewId: view.id, slug, title, metaDescription, bodyMdx: intro, status: "draft" },
      update: { title, metaDescription, bodyMdx: intro, status: "draft", generatedAt: new Date() },
    });
    pagesGenerated++;
  }

  await prisma.view.update({ where: { id: view.id }, data: { status: "generated" } });

  return { viewSlug: view.slug, pagesGenerated, qaWarnings };
}
