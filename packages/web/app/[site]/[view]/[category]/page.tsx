import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublishedHubPage } from "../../../../lib/data";
import { renderMarkdown } from "../../../../lib/markdown";

interface Props {
  params: Promise<{ site: string; view: string; category: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { site, view, category } = await params;
  const data = await getPublishedHubPage(site, view, category);
  if (!data) return {};

  const path = `/${site}/${view}/${category}`;
  return {
    title: data.hubPage.title,
    description: data.hubPage.metaDescription,
    alternates: { canonical: path },
  };
}

export default async function ViewCategoryPage({ params }: Props) {
  const { site, view, category } = await params;
  const data = await getPublishedHubPage(site, view, category);
  if (!data) notFound();

  const path = `/${site}/${view}/${category}`;
  const landingPath = `/${site}/${view}`;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: data.hubPage.title,
    description: data.hubPage.metaDescription,
    url: path,
    isPartOf: { "@type": "CollectionPage", url: landingPath },
  };

  return (
    <main>
      {/* eslint-disable-next-line react/no-danger */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <nav aria-label="Breadcrumb">
        <a href={landingPath}>{data.view.name}</a> / {data.hubPage.title}
      </nav>
      <h1>{data.hubPage.title}</h1>
      {/* eslint-disable-next-line react/no-danger */}
      <article dangerouslySetInnerHTML={{ __html: renderMarkdown(data.hubPage.bodyMdx) }} />
    </main>
  );
}
