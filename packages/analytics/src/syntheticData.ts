import { prisma } from "@dtw/db";

/**
 * Stands in for a real Adobe Analytics / GA connector (out of scope for
 * this phase). Query phrasings deliberately share vocabulary with real
 * crawled page titles/content so the M9 keyword-overlap matching step has
 * something genuine to ground on — this isn't just random noise, it's
 * meant to look like what a real site-search log would contain.
 */
interface TopicSeed {
  name: string;
  queries: string[];
  pageKeywords: string[];
  baseWeight: number;
}

const TOPIC_SEEDS: TopicSeed[] = [
  {
    name: "Robotics",
    queries: [
      "robotics program illinois",
      "center for autonomy",
      "autonomy and robotics masters",
      "robotics courses illinois",
      "meng autonomy admissions",
      "robotics faculty illinois",
    ],
    pageKeywords: ["autonomy", "robot"],
    baseWeight: 1.0,
  },
  {
    name: "Sports",
    queries: [
      "fighting illini basketball",
      "illinois athletics schedule",
      "illini football tickets",
      "athletics history illinois",
      "illinois baseball schedule",
    ],
    pageKeywords: ["athletics", "fightingillini", "illini"],
    baseWeight: 1.0,
  },
  {
    name: "Admissions",
    queries: [
      "how to apply to university of illinois",
      "undergraduate admission requirements",
      "illinois application deadline",
      "transfer admission illinois",
      "admissions gpa requirements",
      "cost of attendance illinois",
      "first year applicant illinois",
    ],
    pageKeywords: ["admission", "apply"],
    baseWeight: 1.0,
  },
  {
    name: "General",
    queries: ["illinois campus map", "student housing illinois", "dining halls illinois", "academic calendar illinois"],
    pageKeywords: ["housing", "dining", "calendar", "campus"],
    baseWeight: 0.5,
  },
];

// Per-period volume multipliers, keyed by topic name. A topic not listed
// for a period defaults to 1.0 (baseline). This is the knob that makes
// "Admissions crosses the discovery threshold in period-2" deterministic.
const PERIOD_MULTIPLIERS: Record<string, Record<string, number>> = {
  "period-1": { Admissions: 0.4 },
  "period-2": { Admissions: 2.2 },
};

const BASE_QUERY_COUNT = 30;
const BASE_PAGEVIEWS = 200;
const UNMATCHED_PAGE_WEIGHT = 0.1;

function hashString(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return h;
}

// Deterministic PRNG (mulberry32) so a given period label always produces
// the same synthetic numbers — reproducible demo runs, no test flakiness.
function mulberry32(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GenerateAnalyticsResult {
  queriesCreated: number;
  pageMetricsCreated: number;
  topicVolumes: Record<string, number>;
}

export async function generateSyntheticAnalytics(siteId: string, period: string): Promise<GenerateAnalyticsResult> {
  const pages = await prisma.page.findMany({ where: { siteId }, select: { url: true, title: true } });
  if (pages.length === 0) {
    throw new Error("No crawled pages found for this site — run crawl first.");
  }

  const multipliers = PERIOD_MULTIPLIERS[period] ?? {};
  const rng = mulberry32(hashString(period));

  let queriesCreated = 0;
  const topicVolumes: Record<string, number> = {};

  for (const topic of TOPIC_SEEDS) {
    const multiplier = multipliers[topic.name] ?? 1.0;
    let topicTotal = 0;
    for (const query of topic.queries) {
      const jitter = 0.7 + rng() * 0.6;
      const count = Math.max(1, Math.round(BASE_QUERY_COUNT * topic.baseWeight * multiplier * jitter));

      await prisma.analyticsSearchQuery.upsert({
        where: { siteId_period_term: { siteId, period, term: query } },
        create: { siteId, period, term: query, count },
        update: { count },
      });

      queriesCreated++;
      topicTotal += count;
    }
    topicVolumes[topic.name] = topicTotal;
  }

  let pageMetricsCreated = 0;
  for (const page of pages) {
    const haystack = `${page.title ?? ""} ${page.url}`.toLowerCase();
    const matchedTopic = TOPIC_SEEDS.find((t) => t.pageKeywords.some((kw) => haystack.includes(kw)));
    const multiplier = matchedTopic ? (multipliers[matchedTopic.name] ?? 1.0) : 1.0;
    const weight = matchedTopic ? matchedTopic.baseWeight : UNMATCHED_PAGE_WEIGHT;
    const jitter = 0.6 + rng() * 0.8;

    const pageviews = Math.max(1, Math.round(BASE_PAGEVIEWS * weight * multiplier * jitter));
    const entrances = Math.max(0, Math.round(pageviews * (0.1 + rng() * 0.2)));

    await prisma.analyticsPageMetric.upsert({
      where: { siteId_period_url: { siteId, period, url: page.url } },
      create: { siteId, period, url: page.url, pageviews, entrances },
      update: { pageviews, entrances },
    });

    pageMetricsCreated++;
  }

  return { queriesCreated, pageMetricsCreated, topicVolumes };
}
