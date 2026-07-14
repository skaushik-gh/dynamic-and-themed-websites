import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@dtw/db";
import { getAvailablePeriods, getLatestPeriod, getRankedPages, getTrendingQueries, groupByCategory } from "../../lib/liveData";

interface Props {
  params: Promise<{ site: string }>;
  searchParams: Promise<{ period?: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { site } = await params;
  return {
    title: `${site} — live homepage`,
    description: `A homepage for ${site} assembled from real-time search and traffic data instead of a fixed navigation.`,
  };
}

export default async function SiteLivePage({ params, searchParams }: Props) {
  const { site } = await params;
  const { period: periodParam } = await searchParams;

  const siteRow = await prisma.site.findUnique({ where: { domain: site } });
  if (!siteRow) notFound();

  const periods = await getAvailablePeriods(siteRow.id);
  const latest = await getLatestPeriod(siteRow.id);
  const period = periodParam && periods.includes(periodParam) ? periodParam : latest;

  const views = await prisma.view.findMany({ where: { siteId: siteRow.id, status: "published" } });

  if (!period) {
    return (
      <main className="container">
        <h1>{site}</h1>
        <p>No analytics data yet for this site — run `dtw generate-analytics` to populate it.</p>
      </main>
    );
  }

  const [trending, topPages] = await Promise.all([
    getTrendingQueries(siteRow.id, period, 8),
    getRankedPages(siteRow.id, period, 12),
  ]);
  const byCategory = groupByCategory(topPages);

  return (
    <>
      <header className="live-header">
        <div className="live-header-inner">
          <div>
            <strong>{site}</strong>
            <span className="live-badge">live · analytics-driven</span>
          </div>
          {periods.length > 1 && (
            <nav className="period-toggle" aria-label="Period">
              {periods.map((p) => (
                <a key={p} href={`?period=${p}`} className={p === period ? "active" : undefined}>
                  {p}
                </a>
              ))}
            </nav>
          )}
        </div>
      </header>
      <div className="container">
        <h1>What people are looking for right now</h1>
        <p style={{ maxWidth: "68ch" }}>
          This page isn&rsquo;t hand-built. Every section below is assembled fresh from {site}&rsquo;s search and
          traffic data for <strong>{period}</strong> — switch periods above and the layout itself changes, not just
          the numbers on it.
        </p>

        <h2 className="section-heading">Trending searches</h2>
        <ul className="trend-list">
          {trending.map((t) => (
            <li key={t.term}>
              {t.term} <span className="trend-count">{t.count}</span>
            </li>
          ))}
        </ul>

        {[...byCategory.entries()].map(([category, pages]) => (
          <div className="category-block" key={category}>
            <h3>{category}</h3>
            <ul className="ranked-list">
              {pages.map((p) => (
                <li key={p.url}>
                  <a href={p.url} target="_blank" rel="noopener noreferrer">
                    {p.title}
                  </a>
                  <span className="pageviews">{p.pageviews.toLocaleString()} views</span>
                </li>
              ))}
            </ul>
          </div>
        ))}

        {views.length > 0 && (
          <>
            <h2 className="section-heading">Curated topic guides</h2>
            <ul className="home-list">
              {views.map((v) => (
                <li key={v.id}>
                  <a href={`/${site}/${v.slug}`}>{v.name}</a>
                </li>
              ))}
            </ul>
          </>
        )}

        <p style={{ marginTop: "2.5rem" }}>
          <a href={`/${site}/directory?period=${period}`}>See the full analytics-ranked directory →</a>
        </p>
      </div>
    </>
  );
}
