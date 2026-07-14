import { prisma } from "@dtw/db";
import { cosineSimilarity } from "@dtw/pipeline";

// "illinois"/"university" carry no discriminating signal on this .edu
// site — nearly every crawled page mentions them, so keeping them would
// make almost every query match almost every page.
const STOPWORDS = new Set([
  "the", "a", "an", "to", "of", "for", "and", "in", "on", "at", "how", "is", "are", "what", "do", "does",
  "university", "illinois",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

function averageVectors(vectors: number[][]): number[] {
  const dim = vectors[0].length;
  const sum = new Array(dim).fill(0) as number[];
  for (const v of vectors) {
    for (let i = 0; i < dim; i++) sum[i] += v[i];
  }
  return sum.map((s) => s / vectors.length);
}

const TOP_K_PAGES_PER_QUERY = 5;

export interface MatchedQuery {
  queryId: string;
  term: string;
  count: number;
  matchedPageIds: string[];
  /**
   * Top-K matches by raw score, WITHOUT the unclaimed-page preference —
   * used only for dedup against existing views. The unclaimed preference
   * is right for clustering (keeps a genuinely new topic's vector from
   * being dragged toward an existing view's vocabulary) but wrong for
   * dedup: it would strip out exactly the pages that prove "this query is
   * actually about an already-covered topic," making every re-derivation
   * of an existing view look falsely novel.
   */
  allMatchedPageIds: string[];
  vector: number[];
}

export interface MatchQueriesResult {
  matched: MatchedQuery[];
  unmatchedTerms: string[];
}

/**
 * Grounds each analytics search query in real crawled pages via keyword
 * overlap (generalizing prefilter.ts's per-view keywordScore loop to
 * per-query), then represents the query as the average embedding of its
 * matched pages. No LLM or new embedding calls — page embeddings are
 * already cached from crawl time.
 */
const MAX_PER_SUBDOMAIN = 1;
const MIN_DESIRED_MATCHES = 2;

interface ScoredPage {
  id: string;
  subdomain: string;
  vector: number[];
  score: number;
}

// Cap matches per subdomain so one content-dense site (e.g. a program's
// own deep admissions subpages) can't dominate a query's top-K and drag
// its composite vector toward that site alone — a general "admissions
// requirements" query should ground in whichever *distinct* sites discuss
// admissions, not just whichever one happens to use the query's exact
// words most densely.
function selectDiverse(candidates: ScoredPage[], limit: number, perSubdomainCount: Map<string, number>): ScoredPage[] {
  const picked: ScoredPage[] = [];
  for (const p of candidates) {
    if (picked.length >= limit) break;
    const used = perSubdomainCount.get(p.subdomain) ?? 0;
    if (used >= MAX_PER_SUBDOMAIN) continue;
    perSubdomainCount.set(p.subdomain, used + 1);
    picked.push(p);
  }
  return picked;
}

export async function matchQueriesToPages(siteId: string, period: string): Promise<MatchQueriesResult> {
  const queries = await prisma.analyticsSearchQuery.findMany({ where: { siteId, period } });
  const pages = await prisma.page.findMany({
    where: { siteId },
    select: {
      id: true,
      title: true,
      subdomain: true,
      content: { select: { mainText: true } },
      embedding: { select: { vector: true } },
    },
  });

  // Discovery is meant to find NEW territory — a query should ground in
  // pages no existing view has already claimed, if any exist, and only
  // fall back to already-claimed pages (e.g. a program's own admissions
  // subpages) when nothing unclaimed matches. Otherwise ambiguous queries
  // ("admission requirements") keep re-grounding in whichever existing
  // view's corpus happens to use the words most densely, merging a
  // genuinely new topic back into an already-covered one.
  const claimedPageIds = new Set(
    (
      await prisma.pageViewRelevance.findMany({
        where: { score: { gt: 0 }, page: { siteId } },
        select: { pageId: true },
      })
    ).map((r) => r.pageId),
  );

  const pageHaystacks = pages
    .filter((p) => p.embedding)
    .map((p) => ({
      id: p.id,
      subdomain: p.subdomain,
      haystack: `${p.title ?? ""} ${p.content?.mainText ?? ""}`.toLowerCase(),
      vector: p.embedding?.vector as number[],
    }));

  const matched: MatchedQuery[] = [];
  const unmatchedTerms: string[] = [];

  for (const q of queries) {
    const tokens = tokenize(q.term);
    if (tokens.length === 0) {
      unmatchedTerms.push(q.term);
      continue;
    }

    // Short queries (<=2 meaningful tokens) require ALL tokens present —
    // a floor of "at least 2 of N" let single-token queries (e.g. "apply"
    // after stopword stripping) match almost any admissions-adjacent page
    // across unrelated views, diluting the composite vector.
    const minMatches = tokens.length <= 2 ? tokens.length : 2;
    const allScored: ScoredPage[] = pageHaystacks
      .map((p) => ({ id: p.id, subdomain: p.subdomain, vector: p.vector, score: tokens.filter((t) => p.haystack.includes(t)).length }))
      .filter((p) => p.score >= minMatches)
      .sort((a, b) => b.score - a.score);

    const unclaimed = allScored.filter((p) => !claimedPageIds.has(p.id));
    const claimed = allScored.filter((p) => claimedPageIds.has(p.id));

    const perSubdomainCount = new Map<string, number>();
    let scored = selectDiverse(unclaimed, TOP_K_PAGES_PER_QUERY, perSubdomainCount);
    if (scored.length < MIN_DESIRED_MATCHES) {
      scored = scored.concat(selectDiverse(claimed, TOP_K_PAGES_PER_QUERY - scored.length, perSubdomainCount));
    }

    if (scored.length === 0) {
      unmatchedTerms.push(q.term);
      continue;
    }

    // Unfiltered top-K (no unclaimed preference), for dedup only.
    const allMatched = selectDiverse(allScored, TOP_K_PAGES_PER_QUERY, new Map());

    matched.push({
      queryId: q.id,
      term: q.term,
      count: q.count,
      matchedPageIds: scored.map((p) => p.id),
      allMatchedPageIds: allMatched.map((p) => p.id),
      vector: averageVectors(scored.map((p) => p.vector)),
    });
  }

  return { matched, unmatchedTerms };
}

export interface QueryCluster {
  queries: { queryId: string; term: string; count: number }[];
  matchedPageIds: string[];
  allMatchedPageIds: string[];
  volume: number;
}

interface InternalCluster {
  queries: { queryId: string; term: string; count: number }[];
  volume: number;
  vectors: number[][];
  centroid: number[];
  pageIdSet: Set<string>;
  allPageIdSet: Set<string>;
}

const CLUSTER_SIMILARITY_THRESHOLD = 0.85;

/** Greedy threshold clustering over each query's composite page-embedding vector. */
export function clusterQueries(matched: MatchedQuery[]): QueryCluster[] {
  const clusters: InternalCluster[] = [];

  for (const item of matched) {
    let best: InternalCluster | null = null;
    let bestSim = -Infinity;
    for (const c of clusters) {
      const sim = cosineSimilarity(item.vector, c.centroid);
      if (sim > bestSim) {
        bestSim = sim;
        best = c;
      }
    }

    if (best && bestSim >= CLUSTER_SIMILARITY_THRESHOLD) {
      best.queries.push({ queryId: item.queryId, term: item.term, count: item.count });
      best.volume += item.count;
      best.vectors.push(item.vector);
      best.centroid = averageVectors(best.vectors);
      for (const id of item.matchedPageIds) best.pageIdSet.add(id);
      for (const id of item.allMatchedPageIds) best.allPageIdSet.add(id);
    } else {
      clusters.push({
        queries: [{ queryId: item.queryId, term: item.term, count: item.count }],
        volume: item.count,
        vectors: [item.vector],
        centroid: item.vector,
        pageIdSet: new Set(item.matchedPageIds),
        allPageIdSet: new Set(item.allMatchedPageIds),
      });
    }
  }

  return clusters.map((c) => ({
    queries: c.queries,
    matchedPageIds: [...c.pageIdSet],
    allMatchedPageIds: [...c.allPageIdSet],
    volume: c.volume,
  }));
}

// Tuned against real synthetic + clustering output: the Admissions-only
// cluster (queries that don't bridge into Robotics — see
// matchQueriesToPages' unclaimed-page preference) sits at volume ~20 in
// period-1 and ~145 in period-2. Clusters that re-derive an *existing*
// view (Robotics, Sports) also cross this threshold most periods — that's
// expected and fine, since M10's Jaccard dedup against already-classified
// pages suppresses those; this constant only needs to separate "not yet
// significant" from "significant," not "new" from "existing." Same
// tunable-constant idiom as prefilter.ts's SHORTLIST_SIZE/KEYWORD_BOOST.
export const MIN_CLUSTER_VOLUME = 100;

export function filterSignificantClusters(clusters: QueryCluster[]): QueryCluster[] {
  return clusters.filter((c) => c.volume >= MIN_CLUSTER_VOLUME).sort((a, b) => b.volume - a.volume);
}
