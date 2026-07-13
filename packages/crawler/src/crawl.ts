import { createHash } from "node:crypto";
import { prisma } from "@dtw/db";
import type { SiteConfig } from "./config.js";
import { extractPage } from "./extract.js";
import { fetchPage } from "./fetch.js";
import { closeBrowser, fetchWithPlaywright } from "./playwrightFallback.js";
import { getRobots } from "./robots.js";
import { fetchSitemapUrls } from "./sitemap.js";

export interface CrawlOptions {
  maxPages?: number;
  maxDepth?: number;
}

export interface CrawlStats {
  pagesCrawled: number;
  pagesSkippedRobots: number;
  pagesFailed: number;
  pagesRenderedWithPlaywright: number;
  outOfScopeLinksFound: number;
  candidateSubdomains: string[];
  durationMs: number;
}

const MIN_TEXT_LENGTH_BEFORE_FALLBACK = 150;

export async function crawlSite(
  siteId: string,
  config: SiteConfig,
  options: CrawlOptions = {},
): Promise<CrawlStats> {
  const start = Date.now();
  const maxPages = options.maxPages ?? config.maxPages;
  const maxDepth = options.maxDepth ?? config.maxDepth;
  const delayMs = 1000 / Math.max(config.rateLimit.requestsPerSecond, 0.1);

  // The frontier is partitioned by seed lineage (which config.seeds entry a
  // page was ultimately discovered from) and drained round-robin across
  // lineages, FIFO within each. A single flat FIFO queue lets whichever
  // seed happens to have a wide depth-1 fan-out (e.g. a homepage that links
  // to dozens of sibling sites) starve a seed with a narrower but deeper
  // tree — round-robin-by-lineage instead gives every requested seed (and
  // therefore every requested view's primary source) a fair share of the
  // page budget, while still letting BFS go deep *within* each seed's own
  // tree rather than skimming one page per host.
  const visited = new Set<string>();
  const queued = new Set<string>();
  const buckets = new Map<string, { url: string; depth: number }[]>();
  const bucketOrder: string[] = [];
  let pendingCount = 0;
  let rrPointer = -1;

  const enqueue = (raw: string, depth: number, lineage: string) => {
    const normalized = normalizeUrl(raw, raw);
    if (!normalized || queued.has(normalized)) return;
    let host: string;
    try {
      host = new URL(normalized).hostname;
    } catch {
      return;
    }
    if (!isInScope(host, config.allowedSubdomains)) return;
    queued.add(normalized);
    let bucket = buckets.get(lineage);
    if (!bucket) {
      bucket = [];
      buckets.set(lineage, bucket);
      bucketOrder.push(lineage);
    }
    bucket.push({ url: normalized, depth });
    pendingCount++;
  };

  const dequeue = (): { url: string; depth: number; lineage: string } | undefined => {
    for (let i = 0; i < bucketOrder.length; i++) {
      rrPointer = (rrPointer + 1) % bucketOrder.length;
      const lineage = bucketOrder[rrPointer];
      const bucket = buckets.get(lineage);
      if (bucket && bucket.length > 0) {
        pendingCount--;
        const item = bucket.shift();
        if (!item) continue;
        return { ...item, lineage };
      }
    }
    return undefined;
  };

  for (const seed of config.seeds) {
    const lineage = new URL(seed).hostname;
    enqueue(seed, 0, lineage);
  }

  // Pull each seed origin's sitemap to seed BFS more completely than pure
  // link-following (e.g. content not reachable from the homepage nav).
  const seedOrigins = new Set(config.seeds.map((s) => new URL(s).origin));
  for (const origin of seedOrigins) {
    const lineage = new URL(origin).hostname;
    try {
      const sitemapUrls = await fetchSitemapUrls(origin, config.userAgent);
      for (const url of sitemapUrls) enqueue(url, 0, lineage);
    } catch {
      // sitemap is an optional aid; ignore failures
    }
  }

  const candidateSubdomains = new Set<string>();
  let pagesCrawled = 0;
  let pagesSkippedRobots = 0;
  let pagesFailed = 0;
  let pagesRenderedWithPlaywright = 0;
  let outOfScopeLinksFound = 0;

  while (pendingCount > 0 && pagesCrawled < maxPages) {
    const item = dequeue();
    if (!item) break;
    if (visited.has(item.url)) continue;
    visited.add(item.url);

    let url: URL;
    try {
      url = new URL(item.url);
    } catch {
      continue;
    }

    if (!isInScope(url.hostname, config.allowedSubdomains)) continue;

    const robots = await getRobots(url.origin, config.userAgent);
    if (!robots.isAllowed(item.url, config.userAgent)) {
      pagesSkippedRobots++;
      continue;
    }

    await sleep(delayMs);

    let html: string;
    let httpStatus: number;
    let renderedWith: "http" | "playwright" = "http";
    try {
      const fast = await fetchPage(item.url, config.userAgent);
      html = fast.html;
      httpStatus = fast.httpStatus;
    } catch {
      pagesFailed++;
      continue;
    }

    let extracted = extractPage(html, item.url);
    if (extracted.mainText.length < MIN_TEXT_LENGTH_BEFORE_FALLBACK) {
      try {
        const rendered = await fetchWithPlaywright(item.url, config.userAgent);
        html = rendered.html;
        httpStatus = rendered.httpStatus;
        renderedWith = "playwright";
        pagesRenderedWithPlaywright++;
        extracted = extractPage(html, item.url);
      } catch {
        // Keep the fast-path result if Playwright rendering fails.
      }
    }

    const contentHash = createHash("sha256").update(extracted.mainText).digest("hex");

    const page = await prisma.page.upsert({
      where: { url: item.url },
      create: {
        siteId,
        url: item.url,
        subdomain: url.hostname,
        path: url.pathname,
        title: extracted.title,
        httpStatus,
        contentHash,
        renderedWith,
      },
      update: {
        title: extracted.title,
        httpStatus,
        contentHash,
        renderedWith,
        crawledAt: new Date(),
      },
    });

    await prisma.pageContent.upsert({
      where: { pageId: page.id },
      create: {
        pageId: page.id,
        mainText: extracted.mainText,
        headings: extracted.headings,
        metaTags: extracted.metaTags,
      },
      update: {
        mainText: extracted.mainText,
        headings: extracted.headings,
        metaTags: extracted.metaTags,
      },
    });

    await prisma.link.deleteMany({ where: { sourcePageId: page.id } });

    for (const link of extracted.links) {
      const target = normalizeUrl(link.href, item.url);
      if (!target) continue;

      let targetHost: string;
      try {
        targetHost = new URL(target).hostname;
      } catch {
        continue;
      }

      const inScope = isInScope(targetHost, config.allowedSubdomains);
      const withinRootDomain = rootDomainMatches(targetHost, config.domain);

      await prisma.link.create({
        data: {
          sourcePageId: page.id,
          targetUrl: target,
          anchorText: link.text || null,
          inScope,
        },
      });

      if (!inScope && withinRootDomain) {
        outOfScopeLinksFound++;
        candidateSubdomains.add(targetHost);
      }

      if (inScope && item.depth < maxDepth && !visited.has(target)) {
        enqueue(target, item.depth + 1, item.lineage);
      }
    }

    pagesCrawled++;
  }

  await closeBrowser();

  return {
    pagesCrawled,
    pagesSkippedRobots,
    pagesFailed,
    pagesRenderedWithPlaywright,
    outOfScopeLinksFound,
    candidateSubdomains: [...candidateSubdomains],
    durationMs: Date.now() - start,
  };
}

function normalizeUrl(raw: string, base: string): string | null {
  try {
    const u = new URL(raw, base);
    u.hash = "";
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function isInScope(hostname: string, allowedSubdomains: string[]): boolean {
  return allowedSubdomains.some((d) => hostname === d || hostname.endsWith(`.${d}`));
}

function rootDomainMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
