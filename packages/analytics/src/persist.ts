import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { prisma } from "@dtw/db";
import { withRetry } from "@dtw/pipeline";
import { clusterQueries, filterSignificantClusters, matchQueriesToPages } from "./discover.js";
import type { QueryCluster } from "./discover.js";

// Cheap bounded structured-output task (same reasoning as classify.ts's
// choice of Haiku over Sonnet) — naming a cluster isn't prose generation.
const MODEL = "claude-haiku-4-5-20251001";
const MAX_RETRIES = 5;
const DEFAULT_RETRY_DELAY_MS = 5_000;

// A candidate cluster whose matched-page set overlaps an existing view's
// already-classified pages by at least this much is "already covered" —
// not a new topic. See discover.ts's matching step for why this can't be
// caught earlier (some cluster bridging into an existing view's own
// vocabulary is expected; this is the actual safety net).
const OVERLAP_THRESHOLD = 0.5;

const RESERVED_SLUGS = new Set(["directory", "sitemap", "sitemap.xml", "robots.txt", "api"]);

let cachedClient: Anthropic | null = null;
function getClient(): Anthropic {
  if (!cachedClient) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    cachedClient = new Anthropic({ apiKey });
  }
  return cachedClient;
}

const NameSchema = z.object({
  name: z.string(),
  slug: z.string(),
  synonyms: z.array(z.string()),
});

const NAME_CLUSTER_TOOL: Anthropic.Tool = {
  name: "name_view_cluster",
  description:
    "Given a cluster of related search queries and the titles of pages they matched, propose a clean thematic view name for a hub microsite covering this topic.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "A short, human-readable theme name, e.g. 'Admissions' or 'Robotics'." },
      slug: { type: "string", description: "URL-safe slug for the name: lowercase, hyphenated, e.g. 'admissions'." },
      synonyms: {
        type: "array",
        items: { type: "string" },
        description: "3-6 related terms/synonyms for this theme, used later to help classify pages against it.",
      },
    },
    required: ["name", "slug", "synonyms"],
  },
};

async function nameCluster(cluster: QueryCluster, pageTitles: string[]): Promise<z.infer<typeof NameSchema>> {
  const prompt = `Search queries in this cluster (with counts):
${cluster.queries.map((q) => `- "${q.term}" (${q.count})`).join("\n")}

Titles of pages these queries matched:
${pageTitles.map((t) => `- ${t}`).join("\n")}

Propose a clean thematic view name for a hub page covering this topic.`;

  return withRetry(
    async () => {
      const client = getClient();
      const message = await client.messages.create({
        model: MODEL,
        max_tokens: 300,
        tools: [NAME_CLUSTER_TOOL],
        tool_choice: { type: "tool", name: "name_view_cluster" },
        messages: [{ role: "user", content: prompt }],
      });

      const toolUse = message.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (!toolUse) throw new Error("name_view_cluster: no tool_use block in response");

      const parsed = NameSchema.safeParse(toolUse.input);
      if (!parsed.success) throw new Error(`name_view_cluster: invalid response shape: ${parsed.error.message}`);
      return parsed.data;
    },
    { maxRetries: MAX_RETRIES, baseDelayMs: DEFAULT_RETRY_DELAY_MS, label: "discover-naming" },
  );
}

// Overlap (Szymkiewicz-Simpson) coefficient, not Jaccard: a small
// candidate cluster (5-6 pages) checked against a large established
// view's corpus (25+ pages) can be 80% contained in that view yet still
// score under 0.15 on Jaccard, since Jaccard's denominator is the union
// and gets dominated by the larger set. Dividing by the smaller set's
// size instead directly answers "is this candidate mostly already
// covered?", which is the actual question dedup needs to answer.
function overlapCoefficient(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const x of a) if (b.has(x)) intersection++;
  return intersection / Math.min(a.size, b.size);
}

interface OverlapCheck {
  overlaps: boolean;
  viewName?: string;
  overlapScore?: number;
}

async function checkOverlapWithExistingViews(siteId: string, candidatePageIds: string[]): Promise<OverlapCheck> {
  const candidateSet = new Set(candidatePageIds);
  const existingViews = await prisma.view.findMany({
    where: { siteId, status: { not: "proposed" } },
    select: { id: true, name: true },
  });

  let best: OverlapCheck = { overlaps: false };
  let bestScore = 0;

  for (const view of existingViews) {
    const relevance = await prisma.pageViewRelevance.findMany({
      where: { viewId: view.id, score: { gt: 0 } },
      select: { pageId: true },
    });
    const existingSet = new Set(relevance.map((r) => r.pageId));
    const score = overlapCoefficient(candidateSet, existingSet);
    if (score > bestScore) {
      bestScore = score;
      best = { overlaps: score >= OVERLAP_THRESHOLD, viewName: view.name, overlapScore: score };
    }
  }

  return best;
}

export interface DiscoverResult {
  proposed: { slug: string; name: string; volume: number }[];
  suppressed: { queries: string[]; volume: number; reason: string }[];
}

/**
 * Full discovery pipeline: cluster analytics queries, dedupe each
 * significant cluster against existing views' already-classified pages,
 * and persist survivors as "proposed" View rows with evidence — pending
 * human approval (approve-view, M11) before the content pipeline touches
 * them.
 */
export async function discoverAndPersistViews(siteId: string, period: string): Promise<DiscoverResult> {
  const { matched } = await matchQueriesToPages(siteId, period);
  const significant = filterSignificantClusters(clusterQueries(matched));

  const proposed: DiscoverResult["proposed"] = [];
  const suppressed: DiscoverResult["suppressed"] = [];

  for (const cluster of significant) {
    const dedup = await checkOverlapWithExistingViews(siteId, cluster.allMatchedPageIds);
    if (dedup.overlaps) {
      suppressed.push({
        queries: cluster.queries.map((q) => q.term),
        volume: cluster.volume,
        reason: `overlaps existing view "${dedup.viewName}" (overlap ${dedup.overlapScore?.toFixed(2)})`,
      });
      continue;
    }

    const pages = await prisma.page.findMany({
      where: { id: { in: cluster.matchedPageIds } },
      select: { title: true },
    });
    const named = await nameCluster(
      cluster,
      pages.map((p) => p.title ?? "").filter(Boolean),
    );

    // Belt-and-suspenders: the DB unique constraint would reject this
    // anyway, but check first so we can log a clear reason instead of a
    // raw constraint-violation error.
    const existingSlug = await prisma.view.findUnique({ where: { siteId_slug: { siteId, slug: named.slug } } });
    if (existingSlug) {
      suppressed.push({
        queries: cluster.queries.map((q) => q.term),
        volume: cluster.volume,
        reason: `slug "${named.slug}" already exists (view "${existingSlug.name}")`,
      });
      continue;
    }

    // The web app has its own static routes at /[site]/directory (and
    // reserves a few more for future site-level pages) — an LLM-named
    // view can't be allowed to claim one, since Next.js resolves a
    // literal path segment before a dynamic [view] segment and would
    // permanently shadow the view at that URL.
    if (RESERVED_SLUGS.has(named.slug)) {
      suppressed.push({
        queries: cluster.queries.map((q) => q.term),
        volume: cluster.volume,
        reason: `slug "${named.slug}" is reserved for a site-level page`,
      });
      continue;
    }

    const view = await prisma.view.create({
      data: {
        siteId,
        name: named.name,
        slug: named.slug,
        status: "proposed",
        source: "analytics",
        synonyms: named.synonyms,
        evidenceSummary: {
          period,
          volume: cluster.volume,
          topQueries: cluster.queries.slice(0, 5).map((q) => ({ term: q.term, count: q.count })),
        },
      },
    });

    // SQLite's Prisma client doesn't support skipDuplicates on createMany
    // (Postgres/MySQL only) — cluster.queries is already deduplicated by
    // queryId within a single discovery run, so a plain createMany is fine.
    await prisma.viewDiscoveryEvidence.createMany({
      data: cluster.queries.map((q) => ({ viewId: view.id, queryId: q.queryId })),
    });

    proposed.push({ slug: named.slug, name: named.name, volume: cluster.volume });
  }

  return { proposed, suppressed };
}
