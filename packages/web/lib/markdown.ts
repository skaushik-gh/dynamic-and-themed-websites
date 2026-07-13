import { marked } from "marked";

// bodyMdx is our own LLM-generated content (from generate.ts's controlled
// prompts), not arbitrary user/internet input, so default marked output is
// an acceptable trust boundary here.
export function renderMarkdown(md: string): string {
  return marked.parse(md, { async: false }) as string;
}
