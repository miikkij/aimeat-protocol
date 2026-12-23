/**
 * @file everything-page.ts
 * @description Read the build-generated feature guide for the existing public page registry.
 *   Both src/utils and dist/utils resolve to the package's public/data directory. Missing artifacts
 *   fail startup instead of silently serving an incomplete guide. check:everything verifies freshness.
 *   The content is read at the first request for it: a start needs only to know that it is there, and a
 *   unit test that loads the page registry then does not depend on what the guide says.
 * @structure everythingMarkdown() · everythingHtml()
 * @version-history
 *   v1.1.0 - 2026-12-23 - Both are functions that read their file once, when it is first asked for.
 *   v1.0.0 - 2026-09-15 - Full feature content for Markdown and initial HTML.
 */
import { accessSync, readFileSync } from 'node:fs';

const MARKDOWN = new URL('../../public/data/everything.md', import.meta.url);
const HTML = new URL('../../public/data/everything.html', import.meta.url);
accessSync(MARKDOWN);
accessSync(HTML);

// process-local: nothing breaks, every process reads the same file shipped with the code.
let markdown: string | undefined;
// process-local: nothing breaks, every process reads the same file shipped with the code.
let html: string | undefined;

/** The feature guide as Markdown. */
export function everythingMarkdown(): string {
  return markdown ??= readFileSync(MARKDOWN, 'utf8');
}

/** The feature guide as the page's initial HTML. */
export function everythingHtml(): string {
  return html ??= readFileSync(HTML, 'utf8');
}
