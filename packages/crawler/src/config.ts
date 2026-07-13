import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

export interface ViewDefinition {
  name: string;
  slug: string;
  synonyms?: string[];
}

export interface SiteConfig {
  domain: string;
  seeds: string[];
  allowedSubdomains: string[];
  candidateSubdomains?: string[];
  rateLimit: { requestsPerSecond: number; concurrency: number };
  userAgent: string;
  maxDepth: number;
  maxPages: number;
  views: ViewDefinition[];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// packages/crawler/src -> packages/crawler -> packages -> repo root
export const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

export async function loadSiteConfig(domain: string): Promise<SiteConfig> {
  const configPath = path.join(REPO_ROOT, "sites", domain, "config.json");
  const raw = await readFile(configPath, "utf-8");
  return JSON.parse(raw) as SiteConfig;
}
