interface CrtShEntry {
  name_value: string;
}

/**
 * Certificate-transparency-based subdomain enumeration (crt.sh). Free, no
 * API key, no crawling required. Returns a sorted candidate list for a
 * human to triage into a site's allowedSubdomains config — this is an aid,
 * not an automatic scope change.
 */
export async function discoverSubdomains(domain: string): Promise<string[]> {
  const url = `https://crt.sh/?q=%25.${encodeURIComponent(domain)}&output=json`;
  const res = await fetch(url, {
    headers: { "User-Agent": "DynamicThemedWebsitesBot/0.1 (subdomain discovery; research prototype)" },
  });
  if (!res.ok) {
    throw new Error(`crt.sh lookup failed: HTTP ${res.status}`);
  }

  const data = (await res.json()) as CrtShEntry[];
  const hosts = new Set<string>();
  for (const entry of data) {
    for (const raw of entry.name_value.split("\n")) {
      const host = raw.trim().toLowerCase();
      if (!host || host.startsWith("*.")) continue;
      if (host === domain || host.endsWith(`.${domain}`)) {
        hosts.add(host);
      }
    }
  }
  return [...hosts].sort();
}
