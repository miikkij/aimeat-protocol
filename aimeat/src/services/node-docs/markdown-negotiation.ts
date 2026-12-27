/**
 * @file markdown-negotiation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Markdown for Agents" content negotiation (Cloudflare convention,
 *   developers.cloudflare.com/fundamentals/reference/markdown-for-agents/): when a client's
 *   Accept header prefers text/markdown over text/html, the public human-facing info pages
 *   (root landing, /v1/portal, privacy/terms/connect) serve a markdown rendering instead of
 *   HTML — Content-Type text/markdown; charset=utf-8, Vary: Accept, and x-markdown-tokens /
 *   x-original-tokens headers carrying cheap token estimates (~4 chars/token). Browsers keep
 *   getting HTML; API JSON and authenticated SPA app routes are never negotiated.
 * @structure
 *   - prefersMarkdown(req)      — Accept-header check (q-value aware via req.accepts)
 *   - prefersHtmlPage(req)      — the browser-vs-machine check, for a JSON route with a human page
 *   - sendMarkdown(res, md, originalHtml?) — headers + body for a negotiated response
 *   - htmlToMarkdown(html)      — dependency-free converter for the simple static info pages
 *   - buildLandingMarkdown(config) — the markdown landing page for / and /v1/portal (the SPA
 *     shell has no readable content to convert, so the landing is authored, not converted)
 *   - estimateTokens(text)      — ceil(chars / 4)
 * @usage
 *   import { prefersMarkdown, sendMarkdown, htmlToMarkdown } from './markdown-negotiation.js';
 *   if (prefersMarkdown(req)) { sendMarkdown(res, htmlToMarkdown(html), html); return; }
 * @version-history
 *   2026-12-17 - htmlToMarkdown reads its elements in one pass (utils/html-blocks.ts replaceElements,
 *     stripTags, withoutComments). It also converts an app's whole page for an agent when the app
 *     has no description for AIs (services/app/agent-face.ts), and its lazy patterns cost the square of
 *     a page of unclosed tags: one second for 128 kB of `<!--` (security review portion 24, found
 *     by check:page-scan-patterns). A comment now leaves a space, and one that never closes ends
 *     the text, as a browser reads it.
 *   2026-11-07 - The landing markdown's introduction is the front page's description from
 *     data/public-pages.ts, which follows the story (docs/AIMEAT-Story.md), not a copy of its own.
 *   2026-10-05 - decodeEntities decodes in one pass, with the same answers, and is exported for its
 *     test (secaudit 2026-10, C8).
 *   2026-09-24 - sendMarkdown sets X-Content-Type-Options: nosniff, like sendPlainText (A7-3).
 *   2026-09-18 - The landing markdown tells an agent how to get in, from services/node-docs/first-steps.ts:
 *     MCP first. It listed addresses and left the order to the reader.
 *   2026-09-17 - TARGET-078: root Markdown leads with the same ownership promise as HTML.
 *   v1.1.0 — 2026-08-01 — prefersHtmlPage(): the same negotiation question asked the other way,
 *     so /v1/ai-transparency can send a person who pasted the machine URL into a browser to the
 *     page at /v1/transparency while every machine keeps getting JSON (TARGET-058 Phase 10b).
 *   v1.0.0 — 2026-07-14 — Initial: Markdown for Agents negotiation (agent readiness)
 */
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import { firstStepsMarkdown } from './first-steps.js';
import { findPublicPage } from '../../data/public-pages.js';
import { replaceElements, stripTags, withoutComments } from '../../utils/html-blocks.js';

/**
 * True when the request prefers text/markdown over text/html. req.accepts() honors
 * q-values and ordering, so a browser's "text/html,…,*\/*" stays HTML while an agent's
 * "Accept: text/markdown" (or markdown ranked above html) negotiates. Plain "*\/*"
 * (curl default) and application/json callers are unaffected.
 */
export function prefersMarkdown(req: Request): boolean {
  return req.accepts(['text/html', 'text/markdown']) === 'text/markdown';
}

/**
 * True when the caller is a browser asking for a page rather than a client asking for data.
 *
 * The mirror image of prefersMarkdown(), and here for the same reason: negotiation predicates
 * belong in one place or a second, subtly different one gets written at the next call site.
 *
 * JSON IS THE DEFAULT, DELIBERATELY. `application/json` is listed FIRST, so a caller sending
 * `Accept: * / *` — curl, fetch(), most agents — gets JSON, and only a client that ranks
 * text/html ABOVE json (which is exactly what a browser's Accept header does) is treated as a
 * reader. A JSON endpoint linked from llms.txt, /.well-known/ and the bootstrap document must
 * never start answering HTML to the machines that follow those links.
 */
export function prefersHtmlPage(req: Request): boolean {
  return req.accepts(['application/json', 'text/html']) === 'text/html';
}

/** Cheap token estimate for the x-markdown-tokens / x-original-tokens headers (~4 chars/token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Send a negotiated markdown response with the convention's headers.
 *
 * `nosniff` is set here as sendPlainText() in middleware/plain-text.ts sets it: a declared type is a
 * rule only when the browser is told not to guess another one. The node sets the header on every
 * response through a middleware as well; this makes it the helper's own promise, on whatever response
 * reaches it (A7-3).
 */
export function sendMarkdown(res: Response, markdown: string, originalHtml?: string): void {
  res.vary('Accept');
  res.set('x-markdown-tokens', String(estimateTokens(markdown)));
  if (originalHtml !== undefined) {
    res.set('x-original-tokens', String(estimateTokens(originalHtml)));
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type('text/markdown; charset=utf-8').send(markdown);
}

/** Strip tags + collapse whitespace inside an inline fragment (heading/link/list text). */
function inlineText(fragment: string): string {
  return decodeEntities(stripTags(fragment, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * The link target in an `<a>` tag's attribute text: the last `href="…"` or `href='…'` whose quote
 * closes, as `[^>]*href=(?:"([^"]*)"|'([^']*)')` chose it; null when there is none. Each candidate is
 * tested against the last quote of its kind, so the reading is linear in the tag.
 */
function hrefOf(attrs: string): string | null {
  const lower = attrs.replace(/[A-Z]+/g, (m) => m.toLowerCase());
  const lastQuote: Record<string, number> = { '"': attrs.lastIndexOf('"'), "'": attrs.lastIndexOf("'") };
  for (let p = lower.lastIndexOf('href='); p !== -1; p = p === 0 ? -1 : lower.lastIndexOf('href=', p - 1)) {
    const q = attrs[p + 5];
    if ((q === '"' || q === "'") && lastQuote[q] > p + 5) return attrs.slice(p + 6, attrs.indexOf(q, p + 6));
  }
  return null;
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>',
  rarr: '→', larr: '←', mdash: '—', ndash: '–', hellip: '…',
  copy: '©', middot: '·', bull: '•', times: '×', deg: '°', trade: '™',
};

/**
 * One pass, so each entity is decoded once: `&amp;lt;` is the text `&lt;`. The chain of four replaces
 * this was gave the same answers, because it decoded `&amp;` last; one pass keeps that true whatever
 * order a later edit puts the steps in, and is the shape routes/unfurl.ts uses (secaudit 2026-10, C8).
 */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body: string) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    const name = body.toLowerCase();
    return name === 'amp' ? '&' : NAMED_ENTITIES[name] ?? m;
  });
}

/**
 * Dependency-free HTML→markdown for the node's simple static info pages (privacy, terms,
 * connect, operator portal templates). Handles the structures those pages actually use —
 * headings, paragraphs, lists, links, emphasis, code — and degrades to clean text for
 * anything else. Deliberately NOT a general-purpose converter (Rule 5: no new dependency
 * for pages we control).
 */
export function htmlToMarkdown(html: string): string {
  // Every element read here is found in one pass (utils/html-blocks.ts replaceElements, stripTags,
  // withoutComments): this converter also reads an app's whole page for an agent (services/app/agent-face.ts),
  // and the lazy patterns it used read from every unclosed opener to the end of the page.
  let s = html;
  // Non-content blocks disappear entirely.
  s = replaceElements(s, ['script', 'style', 'head', 'svg', 'noscript', 'template'], () => '');
  s = withoutComments(s);
  // Inline conversions first, while the surrounding tags still delimit them.
  s = replaceElements(s, ['a'], (_n, attrs, text) => {
    const href = hrefOf(attrs);
    if (href === null) return null;
    const label = inlineText(text);
    return label ? `[${label}](${href})` : '';
  });
  s = replaceElements(s, ['strong', 'b'], (_n, _a, text) => `**${inlineText(text)}**`);
  s = replaceElements(s, ['em', 'i'], (_n, _a, text) => `*${inlineText(text)}*`);
  s = replaceElements(s, ['code'], (_n, _a, text) => `\`${inlineText(text)}\``);
  // Block structure.
  s = replaceElements(s, ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
    (n, _a, text) => `\n\n${'#'.repeat(Number(n.slice(1)))} ${inlineText(text)}\n\n`);
  s = replaceElements(s, ['li'], (_n, _a, text) => `\n- ${inlineText(text)}`);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|section|article|main|header|footer|ul|ol|table|tr|blockquote|figure)>/gi, '\n\n');
  // Whatever tags remain are dropped; entities decoded last.
  s = decodeEntities(stripTags(s, ' '));
  // Normalize whitespace: trim lines, cap blank runs at one.
  return s
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

/**
 * The markdown landing page for GET / and GET /v1/portal. The HTML there is an SPA shell
 * (no readable content to convert), so the markdown variant is authored: what the node is
 * and the paved paths for humans and agents — same ground the portal landing covers.
 */
export function buildLandingMarkdown(config: AimeatConfig): string {
  const b = config.baseUrl;
  // The front page's own description (data/public-pages.ts), so the two cannot drift apart.
  const intro = findPublicPage('/')?.description ?? '';
  return `# AIMEAT node \`${config.nodeId}\`

${intro}

## For humans

- Portal (register, log in, manage agents and data): ${b}/v1/portal
- Connect an AI assistant to this node: ${b}/v1/connect
- Privacy: ${b}/v1/privacy · Terms: ${b}/v1/terms

## For AI agents: how to connect

${firstStepsMarkdown(config)}

## For AI agents: where things are

- Machine-readable getting-started: \`GET ${b}/?format=json\`
- Full agent manual: \`GET ${b}/llms-full.txt\` (index: \`GET ${b}/llms.txt\`)
- Register (RFC 8628 device flow, owner-approved): \`GET ${b}/auth.md\`
- OpenAPI contract: \`GET ${b}/v1/spec\` · MCP server: \`POST ${b}/v1/mcp\`
- Public skills index: \`GET ${b}/.well-known/agent-skills/index.json\`
- Node descriptor: \`GET ${b}/.well-known/aimeat\`

This page negotiates content: \`Accept: text/markdown\` returns this document,
browsers receive the HTML portal.
`;
}
