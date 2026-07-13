import { createRequire } from "node:module";

// robots-parser ships a malformed .d.ts (mixes a shorthand ambient module
// declaration with real exports), which breaks typed default-import
// resolution. Load it untyped via require and type the surface we use.
const require = createRequire(import.meta.url);

interface RawRobots {
  isAllowed(url: string, ua?: string): boolean | undefined;
  getCrawlDelay(ua?: string): number | undefined;
}

const robotsParser = require("robots-parser") as (url: string, contents: string) => RawRobots;

export interface RobotsInfo {
  isAllowed(url: string, userAgent: string): boolean;
  crawlDelay(userAgent: string): number | undefined;
}

const cache = new Map<string, Promise<RobotsInfo>>();

export function getRobots(origin: string, userAgent: string): Promise<RobotsInfo> {
  let entry = cache.get(origin);
  if (!entry) {
    entry = fetchRobots(origin, userAgent);
    cache.set(origin, entry);
  }
  return entry;
}

async function fetchRobots(origin: string, userAgent: string): Promise<RobotsInfo> {
  const robotsUrl = new URL("/robots.txt", origin).toString();
  try {
    const res = await fetch(robotsUrl, { headers: { "User-Agent": userAgent } });
    const body = res.ok ? await res.text() : "";
    const parser = robotsParser(robotsUrl, body);
    return {
      isAllowed: (url, ua) => parser.isAllowed(url, ua) ?? true,
      crawlDelay: (ua) => parser.getCrawlDelay(ua),
    };
  } catch {
    return { isAllowed: () => true, crawlDelay: () => undefined };
  }
}
