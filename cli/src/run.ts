#!/usr/bin/env node
import { prisma } from "@dtw/db";
import { crawlSite, loadSiteConfig } from "@dtw/crawler";

const [, , command, ...rest] = process.argv;

const commands = [
  "crawl",
  "discover-subdomains",
  "prefilter",
  "classify",
  "generate",
  "publish",
  "run",
] as const;

function parseArgs(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const arg of args) {
    const match = arg.match(/^--([^=]+)=(.*)$/);
    if (match) out[match[1]] = match[2];
  }
  return out;
}

function printUsage() {
  console.log(`Usage: dtw <command> [options]\n\nCommands:\n  ${commands.join("\n  ")}`);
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
