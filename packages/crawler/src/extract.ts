import * as cheerio from "cheerio";
import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";

export interface ExtractedLink {
  href: string;
  text: string;
}

export interface ExtractedPage {
  title: string | null;
  mainText: string;
  headings: string[];
  metaTags: Record<string, string>;
  links: ExtractedLink[];
}

export function extractPage(html: string, url: string): ExtractedPage {
  const $ = cheerio.load(html);

  const metaTags: Record<string, string> = {};
  $("meta").each((_, el) => {
    const name = $(el).attr("name") || $(el).attr("property");
    const content = $(el).attr("content");
    if (name && content) metaTags[name] = content;
  });

  const headings = $("h1, h2, h3")
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);

  const links: ExtractedLink[] = $("a[href]")
    .map((_, el) => ({ href: $(el).attr("href") ?? "", text: $(el).text().trim() }))
    .get()
    .filter((l) => l.href.length > 0);

  const mainText = extractReadableText(html, url) ?? fallbackBodyText($);

  return {
    title: $("title").first().text().trim() || null,
    mainText,
    headings,
    metaTags,
    links,
  };
}

function extractReadableText(html: string, url: string): string | null {
  try {
    const { document } = parseHTML(html, url);
    const reader = new Readability(document as never);
    const article = reader.parse();
    const text = article?.textContent?.replace(/\s+/g, " ").trim();
    return text && text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

function fallbackBodyText($: cheerio.CheerioAPI): string {
  return $("body").text().replace(/\s+/g, " ").trim();
}
