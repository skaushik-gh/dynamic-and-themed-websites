import { chromium, type Browser } from "playwright";

let browserPromise: Promise<Browser> | null = null;

function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = chromium.launch({ headless: true });
  }
  return browserPromise;
}

export interface RenderResult {
  html: string;
  httpStatus: number;
}

export async function fetchWithPlaywright(url: string, userAgent: string): Promise<RenderResult> {
  const browser = await getBrowser();
  const page = await browser.newPage({ userAgent });
  try {
    const response = await page.goto(url, { waitUntil: "networkidle", timeout: 20000 });
    const html = await page.content();
    return { html, httpStatus: response?.status() ?? 200 };
  } finally {
    await page.close();
  }
}

export async function closeBrowser(): Promise<void> {
  if (browserPromise) {
    const browser = await browserPromise;
    await browser.close();
    browserPromise = null;
  }
}
