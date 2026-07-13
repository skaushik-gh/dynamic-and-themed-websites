export interface FetchResult {
  html: string;
  httpStatus: number;
}

export async function fetchPage(url: string, userAgent: string): Promise<FetchResult> {
  const res = await fetch(url, {
    headers: { "User-Agent": userAgent },
    redirect: "follow",
  });
  const html = await res.text();
  return { html, httpStatus: res.status };
}
