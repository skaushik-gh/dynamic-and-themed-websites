import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prisma } from "@dtw/db";
import { getAvailablePeriods, getLatestPeriod, getRankedPages, groupByCategory } from "../../../lib/liveData";

interface Props {
  params: Promise<{ site: string }>;
  searchParams: Promise<{ period?: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { site } = await params;
  return { title: `Directory — ${site} (analytics-ranked)` };
}

const MAX_DIRECTORY_PAGES = 200;

export default async function SiteDirectoryPage({ params, searchParams }: Props) {
  const { site } = await params;
  const { period: periodParam } = await searchParams;

  const siteRow = await prisma.site.findUnique({ where: { domain: site } });
  if (!siteRow) notFound();

  const periods = await getAvailablePeriods(siteRow.id);
  const latest = await getLatestPeriod(siteRow.id);
  const period = periodParam && periods.includes(periodParam) ? periodParam : latest;
  if (!period) notFound();

  const pages = await getRankedPages(siteRow.id, period, MAX_DIRECTORY_PAGES);
  const byCategory = [...groupByCategory(pages).entries()].sort(
    (a, b) => b[1].reduce((s, p) => s + p.pageviews, 0) - a[1].reduce((s, p) => s + p.pageviews, 0),
  );

  return (
    <>
      <header className="live-header">
        <div className="live-header-inner">
          <div>
            <strong>{site} — directory</strong>
            <span className="live-badge">ranked by traffic, not static nav</span>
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
        <p className="breadcrumb">
          <a href={`/${site}`}>{site}</a> / Directory
        </p>
        <h1>Every crawled page, ranked by real traffic — {period}</h1>
        <p style={{ maxWidth: "68ch" }}>
          The site&rsquo;s original navigation is a fixed hierarchy someone designed once. This directory instead
          orders every page this tool has crawled by actual visits for the selected period, grouped by inferred
          topic — nothing here appears because of where it sits in a menu.
        </p>

        {byCategory.map(([category, catPages]) => (
          <div className="category-block" key={category}>
            <h3>
              {category} ({catPages.length})
            </h3>
            <ul className="ranked-list">
              {catPages.map((p, i) => (
                <li key={p.url}>
                  <span className="rank">{i + 1}</span>
                  <a href={p.url} target="_blank" rel="noopener noreferrer">
                    {p.title}
                  </a>
                  <span className="source">{p.sourceHost}</span>
                  <span className="pageviews">{p.pageviews.toLocaleString()} views</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  );
}
