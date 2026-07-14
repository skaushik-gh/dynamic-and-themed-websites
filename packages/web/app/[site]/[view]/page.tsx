import type { Metadata } from "next";
import { notFound } from "next/navigation";
import CardGrid from "../../../components/CardGrid";
import { getFeaturedCards, getPublishedHubPage } from "../../../lib/data";
import { renderMarkdown } from "../../../lib/markdown";

interface Props {
  params: Promise<{ site: string; view: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { site, view } = await params;
  const data = await getPublishedHubPage(site, view, "");
  if (!data) return {};

  const path = `/${site}/${view}`;
  return {
    title: data.hubPage.title,
    description: data.hubPage.metaDescription,
    alternates: { canonical: path },
  };
}

export default async function ViewLandingPage({ params }: Props) {
  const { site, view } = await params;
  const data = await getPublishedHubPage(site, view, "");
  if (!data) notFound();

  const featured = await getFeaturedCards(data.view.id, 6);
  const path = `/${site}/${view}`;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: data.hubPage.title,
    description: data.hubPage.metaDescription,
    url: path,
  };

  return (
    <main>
      {/* eslint-disable-next-line react/no-danger */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <div className="hero">
        <h1>{data.hubPage.title}</h1>
        {/* eslint-disable-next-line react/no-danger */}
        <article dangerouslySetInnerHTML={{ __html: renderMarkdown(data.hubPage.bodyMdx) }} />
      </div>
      {featured.length > 0 && (
        <>
          <h2 className="section-heading">Featured</h2>
          <CardGrid cards={featured} />
        </>
      )}
    </main>
  );
}
