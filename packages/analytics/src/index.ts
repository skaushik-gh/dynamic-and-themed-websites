export { generateSyntheticAnalytics } from "./syntheticData.js";
export type { GenerateAnalyticsResult } from "./syntheticData.js";
export { matchQueriesToPages, clusterQueries, filterSignificantClusters, MIN_CLUSTER_VOLUME } from "./discover.js";
export type { MatchedQuery, MatchQueriesResult, QueryCluster } from "./discover.js";
export { discoverAndPersistViews } from "./persist.js";
export type { DiscoverResult } from "./persist.js";
