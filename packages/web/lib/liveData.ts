import { prisma } from "@dtw/db";

/**
 * Period labels are opaque strings (e.g. "period-1", "period-2") that
 * happen to sort correctly lexicographically for this project's naming
 * convention — "latest" here means lexicographically greatest, not
 * date-parsed. Good enough for the illustrative periods this tool
 * generates; a real analytics integration would use actual dates.
 */
export async function getLatestPeriod(siteId: string): Promise<string | null> {
  const row = await prisma.analyticsSearchQuery.findFirst({
    where: { siteId },
    orderBy: { period: "desc" },
    select: { period: true },
  });
  return row?.period ?? null;
}

export async function getAvailablePeriods(siteId: string): Promise<string[]> {
  const rows = await prisma.analyticsSearchQuery.findMany({
    where: { siteId },
    distinct: ["period"],
    select: { period: true },
    orderBy: { period: "asc" },
  });
  return rows.map((r) => r.period);
}

export interface TrendingQuery {
  term: string;
  count: number;
}

export async function getTrendingQueries(siteId: string, period: string, limit: number): Promise<TrendingQuery[]> {
  const rows = await prisma.analyticsSearchQuery.findMany({
    where: { siteId, period },
    orderBy: { count: "desc" },
    take: limit,
  });
  return rows.map((r) => ({ term: r.term, count: r.count }));
}

export interface RankedPage {
  url: string;
  title: string;
  pageviews: number;
  category: string;
  sourceHost: string;
}

const UNCATEGORIZED = "Uncategorized";

/**
 * Every crawled page's traffic for a period, ranked by pageviews — the
 * dynamic counterpart to the site's fixed navigation. Reuses whatever
 * category a page was already classified into by an existing view
 * (PageViewRelevance), rather than running any new classification.
 */
export async function getRankedPages(siteId: string, period: string, limit: number): Promise<RankedPage[]> {
  const metrics = await prisma.analyticsPageMetric.findMany({
    where: { siteId, period },
    orderBy: { pageviews: "desc" },
    take: limit,
  });
  if (metrics.length === 0) return [];

  const pages = await prisma.page.findMany({
    where: { url: { in: metrics.map((m) => m.url) } },
    select: {
      url: true,
      title: true,
      relevance: { where: { score: { gt: 0 } }, select: { category: true }, take: 1 },
    },
  });
  const pageByUrl = new Map(pages.map((p) => [p.url, p]));

  return metrics.map((m) => {
    const page = pageByUrl.get(m.url);
    let sourceHost = "";
    try {
      sourceHost = new URL(m.url).hostname;
    } catch {
      // leave blank if somehow unparseable
    }
    return {
      url: m.url,
      title: page?.title ?? m.url,
      pageviews: m.pageviews,
      category: page?.relevance[0]?.category ?? UNCATEGORIZED,
      sourceHost,
    };
  });
}

export function groupByCategory(pages: RankedPage[]): Map<string, RankedPage[]> {
  const map = new Map<string, RankedPage[]>();
  for (const p of pages) {
    const list = map.get(p.category) ?? [];
    list.push(p);
    map.set(p.category, list);
  }
  return map;
}
