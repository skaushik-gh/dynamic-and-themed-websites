import { prisma } from "@dtw/db";
import { CATEGORIES, slugifyCategory } from "@dtw/pipeline";

export async function getPublishedHubPage(siteDomain: string, viewSlug: string, hubSlug: string) {
  const site = await prisma.site.findUnique({ where: { domain: siteDomain } });
  if (!site) return null;

  const view = await prisma.view.findUnique({
    where: { siteId_slug: { siteId: site.id, slug: viewSlug } },
  });
  if (!view) return null;

  const hubPage = await prisma.hubPage.findUnique({
    where: { viewId_slug: { viewId: view.id, slug: hubSlug } },
  });
  if (!hubPage || hubPage.status !== "published") return null;

  return { site, view, hubPage };
}

export async function getPublishedCategoryPages(viewId: string) {
  return prisma.hubPage.findMany({
    where: { viewId, status: "published", slug: { not: "" } },
    orderBy: { slug: "asc" },
  });
}

/** Reverses generate.ts's slugifyCategory over the fixed CATEGORIES set. */
export function resolveCategoryName(slug: string): string | null {
  return CATEGORIES.find((c) => slugifyCategory(c) === slug) ?? null;
}

export interface Card {
  title: string;
  url: string;
  excerpt: string;
  sourceHost: string;
  imageUrl?: string;
}

function toCard(row: { excerpt: string; page: { title: string | null; url: string; content: { metaTags: unknown } | null } }): Card {
  let sourceHost = "";
  try {
    sourceHost = new URL(row.page.url).hostname;
  } catch {
    // leave blank if somehow unparseable
  }

  const metaTags = row.page.content?.metaTags as Record<string, string> | undefined;
  const imageUrl = metaTags?.["og:image"];

  return {
    title: row.page.title ?? row.page.url,
    url: row.page.url,
    excerpt: row.excerpt,
    sourceHost,
    imageUrl: imageUrl && /^https?:\/\//.test(imageUrl) ? imageUrl : undefined,
  };
}

export async function getFeaturedCards(viewId: string, limit: number): Promise<Card[]> {
  const rows = await prisma.pageViewRelevance.findMany({
    where: { viewId, score: { gt: 0 } },
    orderBy: { score: "desc" },
    take: limit,
    include: { page: { select: { title: true, url: true, content: { select: { metaTags: true } } } } },
  });
  return rows.map(toCard);
}

export async function getCategoryCards(viewId: string, categoryName: string): Promise<Card[]> {
  const rows = await prisma.pageViewRelevance.findMany({
    where: { viewId, category: categoryName, score: { gt: 0 } },
    orderBy: { score: "desc" },
    include: { page: { select: { title: true, url: true, content: { select: { metaTags: true } } } } },
  });
  return rows.map(toCard);
}
