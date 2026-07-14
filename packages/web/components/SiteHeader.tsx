interface Props {
  siteDomain: string;
  viewName: string;
  viewSlug: string;
  categories: { slug: string; title: string }[];
  activeSlug: string; // "" for the landing page
}

export default function SiteHeader({ siteDomain, viewName, viewSlug, categories, activeSlug }: Props) {
  const base = `/${siteDomain}/${viewSlug}`;

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <a className="brand" href={base}>
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">{viewName}</span>
          <span className="brand-badge">unofficial guide</span>
        </a>
        <nav aria-label="Categories">
          <a className={activeSlug === "" ? "active" : undefined} href={base}>
            Overview
          </a>
          {categories.map((c) => (
            <a key={c.slug} className={activeSlug === c.slug ? "active" : undefined} href={`${base}/${c.slug}`}>
              {c.title.split("—")[0].trim()}
            </a>
          ))}
        </nav>
      </div>
    </header>
  );
}
