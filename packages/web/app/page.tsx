import { prisma } from "@dtw/db";

export default async function HomePage() {
  const views = await prisma.view.findMany({
    where: { status: "published" },
    include: { site: true },
  });

  const sites = await prisma.site.findMany({
    where: { searchQueries: { some: {} } },
  });

  return (
    <main className="container">
      <h1>Dynamic &amp; Themed Websites</h1>

      {sites.length > 0 && (
        <>
          <p>Live, analytics-driven homepages:</p>
          <ul className="home-list">
            {sites.map((s) => (
              <li key={s.id}>
                <a href={`/${s.domain}`}>{s.domain} — dynamic homepage</a>
              </li>
            ))}
          </ul>
        </>
      )}

      <p style={{ marginTop: "2rem" }}>Published topic microsites:</p>
      <ul className="home-list">
        {views.map((v) => (
          <li key={v.id}>
            <a href={`/${v.site.domain}/${v.slug}`}>
              {v.name} — {v.site.domain}
            </a>
          </li>
        ))}
      </ul>
      {views.length === 0 && <p>No published views yet.</p>}
    </main>
  );
}
