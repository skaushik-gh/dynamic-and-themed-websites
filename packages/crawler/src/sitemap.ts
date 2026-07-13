import * as cheerio from "cheerio";

const SITEMAP_PATHS = ["/sitemap.xml", "/sitemap_index.xml"];
const MAX_CHILD_SITEMAPS = 5;
const MAX_URLS = 150;

async function fetchXml(url: string, userAgent: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": userAgent } });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

/**
 * Fetches page URLs from a subdomain's sitemap (if any) to seed BFS more
 * completely than pure link-following. Correctly distinguishes a sitemap
 * *index* (a list of other sitemaps, no real pages) from a leaf sitemap (a
 * list of actual page URLs) — an index's own <loc> entries point at XML
 * files, not pages, so returning them directly would enqueue sitemap
 * documents as if they were content pages. Follows a bounded number of
 * child sitemaps and caps total URLs returned, since a leaf sitemap (or an
 * index's full fan-out) can list tens of thousands of URLs.
 */
export async function fetchSitemapUrls(origin: string, userAgent: string): Promise<string[]> {
  for (const path of SITEMAP_PATHS) {
    const xml = await fetchXml(new URL(path, origin).toString(), userAgent);
    if (!xml) continue;

    const $ = cheerio.load(xml, { xmlMode: true });

    if ($("sitemapindex").length > 0) {
      const childSitemaps = $("sitemap > loc")
        .map((_, el) => $(el).text().trim())
        .get()
        .filter(Boolean)
        .slice(0, MAX_CHILD_SITEMAPS);

      const urls: string[] = [];
      for (const childUrl of childSitemaps) {
        const childXml = await fetchXml(childUrl, userAgent);
        if (!childXml) continue;
        const $child = cheerio.load(childXml, { xmlMode: true });
        const locs = $child("url > loc")
          .map((_, el) => $child(el).text().trim())
          .get()
          .filter(Boolean);
        urls.push(...locs);
        if (urls.length >= MAX_URLS) break;
      }
      if (urls.length > 0) return urls.slice(0, MAX_URLS);
      continue;
    }

    const locs = $("url > loc")
      .map((_, el) => $(el).text().trim())
      .get()
      .filter(Boolean);
    if (locs.length > 0) return locs.slice(0, MAX_URLS);
  }
  return [];
}
