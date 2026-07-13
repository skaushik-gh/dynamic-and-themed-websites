import { prisma } from "@dtw/db";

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

export async function getPublishedCategoryLinks(viewId: string, excludeSlug: string) {
  return prisma.hubPage.findMany({
    where: { viewId, status: "published", slug: { not: excludeSlug } },
    orderBy: { slug: "asc" },
  });
}
