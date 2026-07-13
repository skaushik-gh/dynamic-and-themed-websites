import { prisma } from "@dtw/db";

export default async function HomePage() {
  const views = await prisma.view.findMany({
    where: { status: "published" },
    include: { site: true },
  });

  return (
    <main>
      <h1>Dynamic &amp; Themed Websites</h1>
      <p>Published microsites:</p>
      <ul>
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
