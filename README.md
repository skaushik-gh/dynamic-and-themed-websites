# Dynamic and Themed Websites

A pipeline that crawls a real website, discovers "views" (theme-specific
audiences, e.g. *Robotics* or *Sports* on a university site) either from a
hand-authored config or straight from search analytics, and generates &
publishes themed hub pages for each view — grounded in the site's own
crawled content, with a QA gate before anything goes live.

The end state is a closed loop: crawl → prefilter (embeddings) → classify
(Claude) → generate hub pages (grounded prose + QA) → publish → repeat,
with new views proposed automatically from analytics query clusters and
promoted to active via an explicit approval step.

## How it works

1. **Crawl** (`@dtw/crawler`) — fetches a site from configured seed URLs,
   respects `robots.txt`, renders JS-heavy pages with Playwright when
   needed, extracts readable content (Mozilla Readability), and records
   pages/links in the DB. Can also discover candidate subdomains via
   certificate-transparency logs.
2. **Prefilter** (`@dtw/pipeline`) — computes/reuses page embeddings
   (Voyage AI) and narrows the crawled page set down to candidates that
   are plausibly relevant to a given view, before spending any LLM calls.
3. **Classify** (`@dtw/pipeline`) — uses Claude to decide which candidate
   pages are actually relevant to the view, and why.
4. **Generate** (`@dtw/pipeline`) — writes grounded hub-page prose from the
   relevant pages for a view, running it through a QA gate.
5. **Publish** (`@dtw/pipeline`) — promotes hub pages that pass QA to
   live, holding back anything that doesn't.
6. **Analytics** (`@dtw/analytics`) — ingests (currently synthetic) search
   query + page-metric analytics, clusters queries with Claude, matches
   clusters to existing pages, and proposes new views for clusters with
   enough volume and no existing view coverage. Proposed views are
   inert until approved.
7. **Web** (`@dtw/web`) — a Next.js app that serves the generated site:
   per-site homepage, a directory of views, and the themed view pages
   themselves (SSR, full SEO surface, per-view accent colors).

Everything is orchestrated by `@dtw/cli` (`dtw`), which wraps each stage as
a standalone command plus two end-to-end commands (`run`, `sync`).

## Repo layout

```
cli/                  dtw CLI — command dispatch (cli/src/run.ts)
packages/
  db/                 Prisma schema + client (@dtw/db)
  crawler/            crawling, robots.txt, subdomain discovery (@dtw/crawler)
  pipeline/           prefilter/classify/generate/publish (@dtw/pipeline)
  analytics/          synthetic analytics, clustering, view discovery (@dtw/analytics)
  web/                Next.js SSR frontend (@dtw/web)
sites/
  <domain>/config.json  per-site crawl config + seed view definitions
```

## Prerequisites

- Node.js >= 20
- npm (workspaces-based monorepo)
- API keys for Anthropic (Claude) and Voyage AI (embeddings)

## Setup

```bash
npm install
cp .env.example .env   # then fill in the values below
```

`.env`:

```
ANTHROPIC_API_KEY=
VOYAGE_API_KEY=
DATABASE_URL="file:./dev.db"
```

Initialize the database (SQLite by default via `DATABASE_URL`):

```bash
npm run db:generate   # prisma generate
npm run db:push       # prisma db push
```

## Adding a site

Create `sites/<domain>/config.json`:

```json
{
  "domain": "example.com",
  "seeds": ["https://example.com/"],
  "allowedSubdomains": ["example.com"],
  "rateLimit": { "requestsPerSecond": 1, "concurrency": 2 },
  "userAgent": "DynamicThemedWebsitesBot/0.1 (research prototype; contact: you@example.com)",
  "maxDepth": 4,
  "maxPages": 2000,
  "views": [
    { "name": "Example View", "slug": "example-view", "synonyms": ["alt name"] }
  ]
}
```

`views[]` is only the seed list for manually-authored views — anything
created after initial setup (e.g. analytics-discovered views) lives in the
DB (`View` rows) and doesn't need a config entry.

## CLI usage

Run via `npm run run -- <command> [options]`, or `tsx cli/src/run.ts
<command> [options]` from `cli/`.

| Command | Usage | What it does |
|---|---|---|
| `crawl` | `--site=<domain> [--max-pages=N] [--max-depth=N]` | Crawl a site and store pages/links. |
| `discover-subdomains` | `--domain=<domain>` | List candidate subdomains via cert-transparency logs. |
| `prefilter` | `--site=<domain> --view=<slug-or-name>` | Embed + narrow candidate pages for a view. |
| `classify` | `--site=<domain> --view=<slug-or-name>` | Claude-classify prefiltered candidates as relevant/not. |
| `generate` | `--site=<domain> --view=<slug-or-name>` | Generate grounded hub-page prose + run QA. |
| `publish` | `--site=<domain> --view=<slug-or-name>` | Publish hub pages that passed QA. |
| `run` | `--site=<domain> --views=<comma,separated> [--max-pages=N] [--max-depth=N]` | Crawl once, then prefilter→classify→generate→publish for each named view (end to end, for specific views). |
| `sync` | `--site=<domain> [--max-pages=N] [--max-depth=N]` | Crawl once, then run the full pipeline for every non-proposed DB view (the closed-loop orchestrator). |
| `generate-analytics` | `--site=<domain> --period=<label>` | Generate synthetic search-query + page-metric analytics for a period. |
| `discover-views` | `--site=<domain> --period=<label> [--dry-run]` | Cluster analytics queries, match to pages, and persist high-volume unmatched clusters as proposed views. |
| `approve-view` | `--site=<domain> --view=<slug-or-name>` | Promote a proposed view to active so `sync`/`run` pick it up. |

Typical first run for a new site:

```bash
npm run run -- crawl --site=example.com
npm run run -- run --site=example.com --views=example-view
```

Ongoing operation once views exist:

```bash
npm run run -- generate-analytics --site=example.com --period=2026-07
npm run run -- discover-views --site=example.com --period=2026-07
npm run run -- approve-view --site=example.com --view=<proposed-view-slug>
npm run run -- sync --site=example.com
```

## Web app

```bash
npm run web:dev
```

Serves per-site homepages, a `/[site]/directory` of all views, and themed
`/[site]/[view]` hub pages with per-view accent colors, SSR, and SEO
metadata (including `robots.ts`).

## Other useful scripts

```bash
npm run build       # build all workspaces
npm run typecheck   # typecheck all workspaces
npm run db:studio   # Prisma Studio
```

## Status

Prototype under active development (see commit history for milestones
M0–M11: crawler → embeddings prefilter → Claude classification → hub
generation → SSR serving → analytics-driven view discovery →
DB-driven sync orchestration → dynamic homepage/directory).
