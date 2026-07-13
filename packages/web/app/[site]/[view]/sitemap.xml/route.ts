import { prisma } from "@dtw/db";

export async function GET(request: Request, { params }: { params: Promise<{ site: string; view: string }> }) {
  const { site, view } = await params;

  const siteRow = await prisma.site.findUnique({ where: { domain: site } });
  if (!siteRow) return new Response("Not found", { status: 404 });

  const viewRow = await prisma.view.findUnique({
    where: { siteId_slug: { siteId: siteRow.id, slug: view } },
  });
  if (!viewRow) return new Response("Not found", { status: 404 });

  const hubPages = await prisma.hubPage.findMany({
    where: { viewId: viewRow.id, status: "published" },
  });

  const origin = new URL(request.url).origin;
  const urls = hubPages
    .map((hp) => {
      const loc = `${origin}/${site}/${view}${hp.slug ? `/${hp.slug}` : ""}`;
      return `<url><loc>${loc}</loc><lastmod>${hp.generatedAt.toISOString()}</lastmod></url>`;
    })
    .join("");

  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`;

  return new Response(xml, { headers: { "Content-Type": "application/xml" } });
}
