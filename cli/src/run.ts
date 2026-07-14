#!/usr/bin/env node
import path from "node:path";
import { prisma } from "@dtw/db";
import { crawlSite, discoverSubdomains, loadSiteConfig, REPO_ROOT, type SiteConfig, type ViewDefinition } from "@dtw/crawler";
import { classifyPagesForView, generateHubPages, prefilterPagesForView, publishHubPages } from "@dtw/pipeline";
import {
  clusterQueries,
  discoverAndPersistViews,
  filterSignificantClusters,
  generateSyntheticAnalytics,
  matchQueriesToPages,
  MIN_CLUSTER_VOLUME,
} from "@dtw/analytics";

// Pipeline/DB modules read API keys lazily (never at import time), so
// loading .env here — after imports but before command dispatch in
// main() — is safe regardless of ES module import ordering.
try {
  process.loadEnvFile(path.join(REPO_ROOT, ".env"));
} catch {
  // No local .env (e.g. env vars supplied externally) — not fatal.
}

const [, , command, ...rest] = process.argv;

const commands = [
  "crawl",
  "discover-subdomains",
  "prefilter",
  "classify",
  "generate",
  "publish",
  "run",
  "generate-analytics",
  "discover-views",
  "approve-view",
  "sync",
] as const;

function parseArgs(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const arg of args) {
    const withValue = arg.match(/^--([^=]+)=(.*)$/);
    if (withValue) {
      out[withValue[1]] = withValue[2];
      continue;
    }
    const bareFlag = arg.match(/^--(.+)$/);
    if (bareFlag) out[bareFlag[1]] = "true";
  }
  return out;
}

function printUsage() {
  console.log(`Usage: dtw <command> [options]\n\nCommands:\n  ${commands.join("\n  ")}`);
}

// Config.json's views[] is only the seed list for manually-authored
// views; anything past initial creation is DB-authoritative (this is
// what lets analytics-discovered views work at all — they only ever
// exist as View rows, never as config.json entries). Checks config
// first (fast path, no DB round-trip for the common case), then falls
// back to a DB lookup by slug/name so prefilter/classify/generate/
// publish still work standalone against an analytics-discovered view.
async function resolveViewSpec(config: SiteConfig, siteId: string, viewArg: string): Promise<ViewDefinition> {
  const needle = viewArg.toLowerCase();
  const configMatch = config.views.find((v) => v.slug.toLowerCase() === needle || v.name.toLowerCase() === needle);
  if (configMatch) return configMatch;

  const dbViews = await prisma.view.findMany({ where: { siteId } });
  const dbMatch = dbViews.find((v) => v.slug.toLowerCase() === needle || v.name.toLowerCase() === needle);
  if (dbMatch) return toViewSpec(dbMatch);

  const known = [...new Set([...config.views.map((v) => v.slug), ...dbViews.map((v) => v.slug)])].join(", ");
  console.error(`Unknown view "${viewArg}". Known views: ${known}`);
  process.exit(1);
}

async function getOrCreateSite(domain: string) {
  return prisma.site.upsert({
    where: { domain },
    create: { domain, configPath: `sites/${domain}/config.json` },
    update: {},
  });
}

async function getOrCreateView(siteId: string, view: ViewDefinition) {
  return prisma.view.upsert({
    where: { siteId_slug: { siteId, slug: view.slug } },
    create: { siteId, name: view.name, slug: view.slug, synonyms: view.synonyms ?? undefined },
    update: { name: view.name },
  });
}

// classifyPagesForView's ViewSpec wants synonyms as string[] | undefined;
// Prisma's generated View type has synonyms as JsonValue (from the Json?
// column), which can't structurally satisfy that without narrowing.
function toViewSpec(v: { id: string; name: string; slug: string; synonyms: unknown }): {
  id: string;
  name: string;
  slug: string;
  synonyms?: string[];
} {
  return {
    id: v.id,
    name: v.name,
    slug: v.slug,
    synonyms: Array.isArray(v.synonyms) ? (v.synonyms as string[]) : undefined,
  };
}

async function cmdCrawl(args: Record<string, string>) {
  const domain = args.site;
  if (!domain) {
    console.error("Missing --site=<domain>");
    process.exit(1);
  }

  const config = await loadSiteConfig(domain);
  const site = await prisma.site.upsert({
    where: { domain },
    create: { domain, configPath: `sites/${domain}/config.json` },
    update: {},
  });

  const maxPages = args["max-pages"] ? Number(args["max-pages"]) : undefined;
  const maxDepth = args["max-depth"] ? Number(args["max-depth"]) : undefined;

  console.log(`[dtw] Crawling ${domain} (seeds: ${config.seeds.join(", ")})...`);
  const stats = await crawlSite(site.id, config, { maxPages, maxDepth });

  console.log("\n[dtw] Crawl complete:");
  console.log(`  Pages crawled:              ${stats.pagesCrawled}`);
  console.log(`  Pages skipped (robots.txt): ${stats.pagesSkippedRobots}`);
  console.log(`  Pages failed:               ${stats.pagesFailed}`);
  console.log(`  Rendered via Playwright:    ${stats.pagesRenderedWithPlaywright}`);
  console.log(`  Out-of-scope links found:   ${stats.outOfScopeLinksFound}`);
  console.log(`  Candidate subdomains:       ${stats.candidateSubdomains.join(", ") || "(none)"}`);
  console.log(`  Duration:                   ${(stats.durationMs / 1000).toFixed(1)}s`);
}

async function cmdDiscoverSubdomains(args: Record<string, string>) {
  const domain = args.domain;
  if (!domain) {
    console.error("Missing --domain=<domain>");
    process.exit(1);
  }

  console.log(`[dtw] Looking up certificate-transparency records for *.${domain}...`);
  const hosts = await discoverSubdomains(domain);
  console.log(`\n[dtw] Found ${hosts.length} candidate subdomain(s):`);
  for (const host of hosts) console.log(`  ${host}`);
  console.log(
    `\n[dtw] These are candidates only — review and add the ones you want crawled to sites/${domain}/config.json (seeds + allowedSubdomains).`,
  );
}

async function cmdPrefilter(args: Record<string, string>) {
  const domain = args.site;
  const viewArg = args.view;
  if (!domain || !viewArg) {
    console.error("Usage: dtw prefilter --site=<domain> --view=<slug-or-name>");
    process.exit(1);
  }

  const config = await loadSiteConfig(domain);
  const site = await getOrCreateSite(domain);
  const view = await resolveViewSpec(config, site.id, viewArg);
  await getOrCreateView(site.id, view);

  console.log(`[dtw] Prefiltering "${view.name}" (site: ${domain})...`);
  const result = await prefilterPagesForView(site.id, view);

  console.log(`\n[dtw] Prefilter complete:`);
  console.log(`  Total pages in site:      ${result.totalPages}`);
  console.log(`  Embeddings computed now:  ${result.embeddingsComputed}`);
  console.log(`  Shortlisted candidates:   ${result.candidates.length}`);
  console.log(`\n  Top candidates:`);
  for (const c of result.candidates.slice(0, 20)) {
    console.log(
      `    [${c.combinedScore.toFixed(3)}] (embed ${c.embeddingScore.toFixed(3)}, kw ${c.keywordScore}) ${c.title ?? "(untitled)"} -> ${c.url}`,
    );
  }
}

async function cmdClassify(args: Record<string, string>) {
  const domain = args.site;
  const viewArg = args.view;
  if (!domain || !viewArg) {
    console.error("Usage: dtw classify --site=<domain> --view=<slug-or-name>");
    process.exit(1);
  }

  const config = await loadSiteConfig(domain);
  const site = await getOrCreateSite(domain);
  const view = await resolveViewSpec(config, site.id, viewArg);
  const viewRow = await getOrCreateView(site.id, view);

  console.log(`[dtw] Prefiltering "${view.name}" before classification...`);
  const prefiltered = await prefilterPagesForView(site.id, view);
  console.log(`  Shortlisted ${prefiltered.candidates.length} of ${prefiltered.totalPages} pages.`);

  console.log(`\n[dtw] Classifying "${view.name}" via Claude...`);
  const result = await classifyPagesForView(toViewSpec(viewRow), prefiltered.candidates);

  console.log("\n[dtw] Classification complete:");
  console.log(`  Candidates considered:   ${result.totalCandidates}`);
  console.log(`  Skipped (unchanged):     ${result.skippedUnchanged}`);
  console.log(`  Newly classified:        ${result.classified}`);
  console.log(`  Relevant pages (total):  ${result.relevant}`);

  const topRelevant = await prisma.pageViewRelevance.findMany({
    where: { viewId: viewRow.id, score: { gt: 0 } },
    orderBy: { score: "desc" },
    take: 20,
    include: { page: { select: { title: true, url: true } } },
  });
  console.log(`\n  Top relevant pages:`);
  for (const r of topRelevant) {
    console.log(`    [${r.score.toFixed(2)}] (${r.category}) ${r.page.title ?? "(untitled)"} -> ${r.page.url}`);
    console.log(`      "${r.excerpt}"`);
  }
}

async function cmdGenerate(args: Record<string, string>) {
  const domain = args.site;
  const viewArg = args.view;
  if (!domain || !viewArg) {
    console.error("Usage: dtw generate --site=<domain> --view=<slug-or-name>");
    process.exit(1);
  }

  const config = await loadSiteConfig(domain);
  const site = await getOrCreateSite(domain);
  const view = await resolveViewSpec(config, site.id, viewArg);
  const viewRow = await getOrCreateView(site.id, view);

  console.log(`[dtw] Generating hub pages for "${view.name}"...`);
  const result = await generateHubPages(viewRow);

  console.log("\n[dtw] Generation complete:");
  console.log(`  Pages generated: ${result.pagesGenerated} (status: draft)`);
  if (result.qaWarnings.length > 0) {
    console.log(`  QA warnings:`);
    for (const w of result.qaWarnings) {
      console.log(`    [${w.slug || "(landing)"}] ${w.issues.join("; ")}`);
    }
  } else {
    console.log(`  QA: all pages passed (word count, title, meta description).`);
  }

  const hubPages = await prisma.hubPage.findMany({ where: { viewId: viewRow.id }, orderBy: { slug: "asc" } });
  console.log(`\n  Generated pages:`);
  for (const hp of hubPages) {
    console.log(`    /${view.slug}${hp.slug ? `/${hp.slug}` : ""} — "${hp.title}" (${hp.bodyMdx.split(/\s+/).length} words)`);
  }
}

async function cmdPublish(args: Record<string, string>) {
  const domain = args.site;
  const viewArg = args.view;
  if (!domain || !viewArg) {
    console.error("Usage: dtw publish --site=<domain> --view=<slug-or-name>");
    process.exit(1);
  }

  const config = await loadSiteConfig(domain);
  const site = await getOrCreateSite(domain);
  const view = await resolveViewSpec(config, site.id, viewArg);
  const viewRow = await getOrCreateView(site.id, view);

  const result = await publishHubPages(viewRow.id);
  console.log(`[dtw] Published ${result.published.length} page(s): ${result.published.join(", ") || "(none)"}`);
  if (result.heldBack.length > 0) {
    console.log(`[dtw] Held back ${result.heldBack.length} page(s) (failed QA):`);
    for (const h of result.heldBack) console.log(`    [${h.slug}] ${h.issues.join("; ")}`);
  }
}

async function cmdGenerateAnalytics(args: Record<string, string>) {
  const domain = args.site;
  const period = args.period;
  if (!domain || !period) {
    console.error("Usage: dtw generate-analytics --site=<domain> --period=<label>");
    process.exit(1);
  }

  const site = await getOrCreateSite(domain);

  console.log(`[dtw] Generating synthetic analytics for ${domain} (period: ${period})...`);
  const result = await generateSyntheticAnalytics(site.id, period);

  console.log("\n[dtw] Synthetic analytics generated:");
  console.log(`  Search queries:  ${result.queriesCreated}`);
  console.log(`  Page metrics:    ${result.pageMetricsCreated}`);
  console.log(`  Topic volumes (sum of query counts):`);
  for (const [topic, volume] of Object.entries(result.topicVolumes)) {
    console.log(`    ${topic}: ${volume}`);
  }
}

async function cmdDiscoverViews(args: Record<string, string>) {
  const domain = args.site;
  const period = args.period;
  if (!domain || !period) {
    console.error("Usage: dtw discover-views --site=<domain> --period=<label> [--dry-run]");
    process.exit(1);
  }

  const site = await getOrCreateSite(domain);

  if (args["dry-run"] !== undefined) {
    console.log(`[dtw] (dry-run) Matching analytics queries to crawled pages for ${domain} (period: ${period})...`);
    const { matched, unmatchedTerms } = await matchQueriesToPages(site.id, period);
    console.log(`  Matched: ${matched.length}, unmatched: ${unmatchedTerms.length}`);
    if (unmatchedTerms.length > 0) {
      console.log(`  Unmatched terms: ${unmatchedTerms.join(", ")}`);
    }

    const clusters = clusterQueries(matched).sort((a, b) => b.volume - a.volume);
    const significant = filterSignificantClusters(clusters);

    console.log(
      `\n[dtw] Formed ${clusters.length} cluster(s); ${significant.length} meet the volume threshold (${MIN_CLUSTER_VOLUME}):\n`,
    );
    for (const c of clusters) {
      const passed = c.volume >= MIN_CLUSTER_VOLUME;
      console.log(`  [${passed ? "PASS" : "below threshold"}] volume=${c.volume}, matched pages=${c.matchedPageIds.length}`);
      for (const q of c.queries) console.log(`      "${q.term}" (${q.count})`);
      console.log("");
    }
    console.log("[dtw] Dry run — no views were created.");
    return;
  }

  console.log(`[dtw] Discovering views for ${domain} (period: ${period})...`);
  const result = await discoverAndPersistViews(site.id, period);

  console.log(`\n[dtw] Proposed ${result.proposed.length} new view(s):`);
  for (const p of result.proposed) {
    console.log(`  "${p.name}" (${p.slug}) — volume ${p.volume} — status: proposed (run approve-view to activate)`);
  }
  if (result.suppressed.length > 0) {
    console.log(`\n[dtw] Suppressed ${result.suppressed.length} cluster(s):`);
    for (const s of result.suppressed) {
      console.log(`  volume=${s.volume}: ${s.reason}`);
      console.log(`    queries: ${s.queries.join(", ")}`);
    }
  }
}

async function cmdApproveView(args: Record<string, string>) {
  const domain = args.site;
  const viewArg = args.view;
  if (!domain || !viewArg) {
    console.error("Usage: dtw approve-view --site=<domain> --view=<slug-or-name>");
    process.exit(1);
  }

  const site = await getOrCreateSite(domain);
  const needle = viewArg.toLowerCase();
  const proposed = await prisma.view.findMany({ where: { siteId: site.id, status: "proposed" } });
  const view = proposed.find((v) => v.slug.toLowerCase() === needle || v.name.toLowerCase() === needle);

  if (!view) {
    const known = proposed.map((v) => v.slug).join(", ") || "(none)";
    console.error(`No proposed view "${viewArg}" found. Proposed views: ${known}`);
    process.exit(1);
  }

  await prisma.view.update({ where: { id: view.id }, data: { status: "pending" } });
  console.log(`[dtw] Approved "${view.name}" (${view.slug}) — status: proposed -> pending.`);
  console.log(`[dtw] Run \`dtw sync --site=${domain}\` to build and publish it.`);
}

async function cmdSync(args: Record<string, string>) {
  const domain = args.site;
  if (!domain) {
    console.error("Usage: dtw sync --site=<domain>");
    process.exit(1);
  }

  const syncStart = Date.now();
  const config = await loadSiteConfig(domain);
  const site = await getOrCreateSite(domain);

  console.log(`[dtw] === sync: ${domain} ===`);

  console.log(`\n[dtw] Crawling ${domain}...`);
  const maxPages = args["max-pages"] ? Number(args["max-pages"]) : undefined;
  const maxDepth = args["max-depth"] ? Number(args["max-depth"]) : undefined;
  const crawlStats = await crawlSite(site.id, config, { maxPages, maxDepth });
  console.log(
    `  ${crawlStats.pagesCrawled} pages crawled in ${(crawlStats.durationMs / 1000).toFixed(1)}s (${crawlStats.pagesRenderedWithPlaywright} via Playwright)`,
  );

  // No --views flag: builds ViewSpecs from every non-proposed DB View row
  // for the site (manual + analytics alike) — this is what makes the loop
  // actually closed. "proposed" views are excluded deliberately; they wait
  // for approve-view.
  const activeViews = await prisma.view.findMany({ where: { siteId: site.id, status: { not: "proposed" } } });
  if (activeViews.length === 0) {
    console.log(`\n[dtw] No active views for ${domain} — nothing pending/classified/generated/published. Nothing to sync.`);
    return;
  }

  console.log(`\n[dtw] Active views: ${activeViews.map((v) => `${v.name} (${v.source})`).join(", ")}`);

  const perView: { name: string; slug: string; relevant: number; generated: number; published: number }[] = [];

  for (const viewRow of activeViews) {
    const view = toViewSpec(viewRow);
    console.log(`\n[dtw] --- ${view.name} (${viewRow.source}) ---`);

    const prefiltered = await prefilterPagesForView(site.id, view);
    console.log(`  Prefilter: ${prefiltered.candidates.length} candidates (${prefiltered.embeddingsComputed} embeddings computed)`);

    const classifyResult = await classifyPagesForView(view, prefiltered.candidates);
    console.log(
      `  Classify: ${classifyResult.relevant} relevant, ${classifyResult.classified} newly classified, ${classifyResult.skippedUnchanged} unchanged/skipped`,
    );

    const genResult = await generateHubPages(viewRow);
    console.log(`  Generate: ${genResult.pagesGenerated} hub pages (${genResult.qaWarnings.length} QA warnings)`);

    const pubResult = await publishHubPages(viewRow.id);
    console.log(`  Publish: ${pubResult.published.length} published, ${pubResult.heldBack.length} held back`);

    perView.push({
      name: view.name,
      slug: view.slug,
      relevant: classifyResult.relevant,
      generated: genResult.pagesGenerated,
      published: pubResult.published.length,
    });
  }

  const totalDuration = ((Date.now() - syncStart) / 1000).toFixed(1);
  console.log(`\n[dtw] === sync complete in ${totalDuration}s ===`);
  console.log(`  Pages crawled: ${crawlStats.pagesCrawled}`);
  for (const v of perView) {
    console.log(`  /${domain}/${v.slug}: ${v.relevant} relevant -> ${v.generated} generated -> ${v.published} published`);
  }
}

async function cmdRun(args: Record<string, string>) {
  const domain = args.site;
  const viewsArg = args.views;
  if (!domain || !viewsArg) {
    console.error("Usage: dtw run --site=<domain> --views=<comma,separated,views>");
    process.exit(1);
  }

  const runStart = Date.now();
  const config = await loadSiteConfig(domain);
  const site = await getOrCreateSite(domain);
  const views = await Promise.all(
    viewsArg
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean)
      .map((v) => resolveViewSpec(config, site.id, v)),
  );

  console.log(`[dtw] === run: ${domain} (views: ${views.map((v) => v.name).join(", ")}) ===`);

  console.log(`\n[dtw] Crawling ${domain}...`);
  const maxPages = args["max-pages"] ? Number(args["max-pages"]) : undefined;
  const maxDepth = args["max-depth"] ? Number(args["max-depth"]) : undefined;
  const crawlStats = await crawlSite(site.id, config, { maxPages, maxDepth });
  console.log(
    `  ${crawlStats.pagesCrawled} pages crawled in ${(crawlStats.durationMs / 1000).toFixed(1)}s (${crawlStats.pagesRenderedWithPlaywright} via Playwright)`,
  );

  const perView: {
    name: string;
    slug: string;
    embeddingsComputed: number;
    classified: number;
    skippedUnchanged: number;
    relevant: number;
    generated: number;
    qaWarnings: number;
    published: number;
    heldBack: number;
  }[] = [];

  for (const view of views) {
    console.log(`\n[dtw] --- ${view.name} ---`);
    const viewRow = await getOrCreateView(site.id, view);

    const prefiltered = await prefilterPagesForView(site.id, view);
    console.log(`  Prefilter: ${prefiltered.candidates.length} candidates (${prefiltered.embeddingsComputed} embeddings computed)`);

    const classifyResult = await classifyPagesForView(toViewSpec(viewRow), prefiltered.candidates);
    console.log(
      `  Classify: ${classifyResult.relevant} relevant, ${classifyResult.classified} newly classified, ${classifyResult.skippedUnchanged} unchanged/skipped`,
    );

    const genResult = await generateHubPages(viewRow);
    console.log(`  Generate: ${genResult.pagesGenerated} hub pages (${genResult.qaWarnings.length} QA warnings)`);

    const pubResult = await publishHubPages(viewRow.id);
    console.log(`  Publish: ${pubResult.published.length} published, ${pubResult.heldBack.length} held back`);

    perView.push({
      name: view.name,
      slug: view.slug,
      embeddingsComputed: prefiltered.embeddingsComputed,
      classified: classifyResult.classified,
      skippedUnchanged: classifyResult.skippedUnchanged,
      relevant: classifyResult.relevant,
      generated: genResult.pagesGenerated,
      qaWarnings: genResult.qaWarnings.length,
      published: pubResult.published.length,
      heldBack: pubResult.heldBack.length,
    });
  }

  const totalDuration = ((Date.now() - runStart) / 1000).toFixed(1);
  console.log(`\n[dtw] === run complete in ${totalDuration}s ===`);
  console.log(`  Pages crawled: ${crawlStats.pagesCrawled}`);
  for (const v of perView) {
    console.log(`  /${domain}/${v.slug}: ${v.relevant} relevant -> ${v.generated} generated -> ${v.published} published`);
  }
}

async function main() {
  if (!command || !(commands as readonly string[]).includes(command)) {
    printUsage();
    process.exit(command ? 1 : 0);
  }

  const args = parseArgs(rest);

  switch (command) {
    case "crawl":
      await cmdCrawl(args);
      break;
    case "discover-subdomains":
      await cmdDiscoverSubdomains(args);
      break;
    case "prefilter":
      await cmdPrefilter(args);
      break;
    case "classify":
      await cmdClassify(args);
      break;
    case "generate":
      await cmdGenerate(args);
      break;
    case "publish":
      await cmdPublish(args);
      break;
    case "run":
      await cmdRun(args);
      break;
    case "generate-analytics":
      await cmdGenerateAnalytics(args);
      break;
    case "discover-views":
      await cmdDiscoverViews(args);
      break;
    case "approve-view":
      await cmdApproveView(args);
      break;
    case "sync":
      await cmdSync(args);
      break;
    default:
      console.log(
        `[dtw] "${command}" is scaffolded but not implemented yet (see plan milestone for this stage).`,
      );
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
