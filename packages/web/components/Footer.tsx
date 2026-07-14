export default function Footer({ siteDomain }: { siteDomain: string }) {
  return (
    <footer className="site-footer">
      <p>
        This page curates and links to public content from <a href={`https://${siteDomain}`}>{siteDomain}</a>. It&rsquo;s an
        independent, unofficial guide — not produced by or affiliated with {siteDomain} — and every card links back to the
        original page on its source site.
      </p>
    </footer>
  );
}
