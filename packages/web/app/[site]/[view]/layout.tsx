import type { CSSProperties, ReactNode } from "react";
import { notFound } from "next/navigation";
import { prisma } from "@dtw/db";
import SiteHeader from "../../../components/SiteHeader";
import Footer from "../../../components/Footer";
import { getPublishedCategoryPages } from "../../../lib/data";
import { hashHue } from "../../../lib/color";

interface Props {
  children: ReactNode;
  params: Promise<{ site: string; view: string; category?: string }>;
}

export default async function ViewLayout({ children, params }: Props) {
  const { site, view, category } = await params;

  const siteRow = await prisma.site.findUnique({ where: { domain: site } });
  if (!siteRow) notFound();

  const viewRow = await prisma.view.findUnique({
    where: { siteId_slug: { siteId: siteRow.id, slug: view } },
  });
  if (!viewRow) notFound();

  const categoryPages = await getPublishedCategoryPages(viewRow.id);
  const accentStyle = { "--accent-hue": hashHue(viewRow.slug) } as CSSProperties;

  return (
    <div className="accent-scope" style={accentStyle}>
      <SiteHeader
        siteDomain={site}
        viewName={viewRow.name}
        viewSlug={view}
        categories={categoryPages.map((c) => ({ slug: c.slug, title: c.title }))}
        activeSlug={category ?? ""}
      />
      <div className="container">{children}</div>
      <Footer siteDomain={site} />
    </div>
  );
}
