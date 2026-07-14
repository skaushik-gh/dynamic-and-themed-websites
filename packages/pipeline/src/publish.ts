import { prisma } from "@dtw/db";
import { computePublishQaText } from "./generate.js";
import { checkHubPageQuality } from "./qa.js";

export interface PublishResult {
  published: string[];
  heldBack: { slug: string; issues: string[] }[];
}

/**
 * Flips draft HubPages to published — the review gate before anything
 * becomes indexable. Re-runs the QA check at publish time (not just at
 * generation time) so drafts can't drift into publish without re-passing.
 */
export async function publishHubPages(viewId: string): Promise<PublishResult> {
  const drafts = await prisma.hubPage.findMany({ where: { viewId, status: "draft" } });

  const published: string[] = [];
  const heldBack: { slug: string; issues: string[] }[] = [];

  for (const hp of drafts) {
    const qaText = await computePublishQaText(viewId, hp.slug, hp.bodyMdx);
    const qa = checkHubPageQuality(qaText, hp.title, hp.metaDescription);
    if (qa.passed) {
      await prisma.hubPage.update({ where: { id: hp.id }, data: { status: "published" } });
      published.push(hp.slug || "(landing)");
    } else {
      heldBack.push({ slug: hp.slug || "(landing)", issues: qa.issues });
    }
  }

  if (published.length > 0) {
    await prisma.view.update({ where: { id: viewId }, data: { status: "published" } });
  }

  return { published, heldBack };
}
