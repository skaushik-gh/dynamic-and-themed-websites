import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@dtw/db";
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

// Card text reuses the excerpt Claude already grounded during
// classification (M4) rather than re-generating it here — one fewer LLM
// call per page and one fewer chance to drift from the source content.
function renderCard(page: RelevantPage): string {
  let host = "";
  try {
    host = new URL(page.url).hostname;
  } catch {
    // leave host blank if the URL is somehow unparseable
  }
  return `### [${page.title ?? page.url}](${page.url})\n\n${page.excerpt}\n\n*Source: ${host}*`;
}

function slugifyCategory(category: string): string {
  return category
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function firstSentence(text: string, maxLength: number): string {
  const sentence = text.split(/(?<=[.!?])\s/)[0] ?? text;
  return sentence.length > maxLength ? `${sentence.slice(0, maxLength - 1)}…` : sentence;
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

  // Landing page
  {
    const intro = await writeIntro(buildLandingPrompt(view.name, byCategory));
    const categoryLinks = [...byCategory.keys()]
      .map((cat) => `- [${cat}](/${view.slug}/${slugifyCategory(cat)}) (${byCategory.get(cat)?.length ?? 0} pages)`)
      .join("\n");
    const featured = pages.slice(0, 6).map(renderCard).join("\n\n");
    const bodyMdx = `${intro}\n\n## Explore by category\n\n${categoryLinks}\n\n## Featured\n\n${featured}`;
    const title = `${view.name} at Illinois`;
    const metaDescription = firstSentence(intro, 200);

    const qa = checkHubPageQuality(bodyMdx, title, metaDescription);
    if (!qa.passed) qaWarnings.push({ slug: "(landing)", issues: qa.issues });

    await prisma.hubPage.upsert({
      where: { viewId_slug: { viewId: view.id, slug: "" } },
      create: { viewId: view.id, slug: "", title, metaDescription, bodyMdx, status: "draft" },
      update: { title, metaDescription, bodyMdx, status: "draft", generatedAt: new Date() },
    });
    pagesGenerated++;
  }

  // Category pages
  for (const [category, catPages] of byCategory) {
    const intro = await writeIntro(buildCategoryPrompt(view.name, category, catPages));
    const cards = catPages.map(renderCard).join("\n\n");
    const bodyMdx = `${intro}\n\n## Pages\n\n${cards}`;
    const title = `${category} — ${view.name} at Illinois`;
    const metaDescription = firstSentence(intro, 200);
    const slug = slugifyCategory(category);

    const qa = checkHubPageQuality(bodyMdx, title, metaDescription);
    if (!qa.passed) qaWarnings.push({ slug, issues: qa.issues });

    await prisma.hubPage.upsert({
      where: { viewId_slug: { viewId: view.id, slug } },
      create: { viewId: view.id, slug, title, metaDescription, bodyMdx, status: "draft" },
      update: { title, metaDescription, bodyMdx, status: "draft", generatedAt: new Date() },
    });
    pagesGenerated++;
  }

  await prisma.view.update({ where: { id: view.id }, data: { status: "generated" } });

  return { viewSlug: view.slug, pagesGenerated, qaWarnings };
}
