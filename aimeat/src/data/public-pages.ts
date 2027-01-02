/**
 * @file public-pages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's public, human-facing HTML pages as ONE registry. Every surface that has
 *   to enumerate those pages reads this list instead of keeping its own copy: sitemap.xml, the
 *   markdown site map, the per-page markdown mirrors, and the per-route <head> metadata (canonical,
 *   title, description, og:*). Four consumers, one place to add a page.
 *
 *   Before this registry, sitemap.xml carried a hand-written list that had drifted into advertising
 *   API endpoints — `/v1/spec` (YAML), `/v1/health` and `/v1/catalogue` (JSON) — as if they were
 *   indexable pages. A crawler or agent-readability scanner reads sitemap.xml, applies HTML page
 *   checks to every URL in it, and marks three quarters of them failed: a JSON endpoint has no
 *   canonical link, no og:title and no headings, and should never have claimed to. Those endpoints
 *   stay discoverable where they belong — the RFC 9727 API catalog, the Link headers on every GET,
 *   llms.txt and the bootstrap response.
 *
 *   NONE OF THESE PAGES GO IN `openapi.yaml`, AND THAT IS A DECISION RATHER THAN AN OVERSIGHT.
 *   Neither a page route registered here nor its `<path>.md` mirror belongs in the API contract:
 *   `openapi.yaml` describes the API, and a human page is not one. Rule 3's campsite clause is
 *   about API routes you pass, not about copy that happens to travel over HTTP. Documenting one
 *   page and leaving the other nine IS the inconsistency — which is what happened once, when
 *   TARGET-058 Phase 10 added `/v1/transparency` and its mirror to the contract and Phase 10b took
 *   them back out. If you are reading this because you were about to document a page route: don't.
 *   Pages are discovered through sitemap.xml, the `.md` mirrors, llms.txt and the
 *   `<link rel="alternate">` in each page head — every one of them driven by this registry.
 *
 * @structure
 *   - PublicPage            — one page: path, title, description, sitemap hints
 *   - PUBLIC_PAGES          — the registry, in the order the sitemap should list them
 *   - sitemapPages()        — the subset that is live and belongs in sitemap.xml
 *   - findPublicPage(path)  — exact-path lookup for the per-route <head>/mirror consumers
 * @usage
 *   import { sitemapPages } from '../data/public-pages.js';
 *   for (const page of sitemapPages()) { ... }
 * @version-history
 *   2027-01-02 - /v1/connect: Cursor is named Grok Build (Cursor), its name since 2026-11-30.
 *   2026-12-26 - /v1/all, the page with the sections the new front page leaves out; not in the llms.txt
 *     index. /v1/how-an-app-builds says the public list of published apps, which is on the front page
 *     only while the classic front page is shown.
 *   2026-12-23 - Everything's Markdown and HTML are read when a request asks for them, not at start.
 *   2026-11-21 - `ownContent` is required on a registry entry (RegistryPage), so a new page decides
 *     it; the thirteen software pages say `false`. Nothing served changes.
 *   2026-11-15 - The llms.txt index cuts a page's first sentence at 110 characters, not 140: the team
 *     pages took it to 8195 bytes, over the 8192 api-full and e2e-agent-readiness hold it to.
 *   2026-11-15 - The getting-started page calls AGENTS.md the shorter guide, not the shorter road.
 *   2026-11-15 - /v1/how-an-app-builds says the front page's list of apps, not "the wall".
 *   2026-11-12 -`language` on PublicPage: the language of a page served in one known language.
 *   2026-11-09 - TARGET-094: `ownContent` marks the three pages that show this node's own content (/,
 *     /v1/app-store, /v1/members). With `seo.primary_node_url` set, every other page names the main
 *     node's address as canonical (canonicalPageUrl) and leaves this node's sitemap and IndexNow
 *     notices (indexedPages). store.aimeat.io had listed the 16 pages of aimeat.io under its own
 *     address, and Google reported "Duplicate, Google chose different canonical than user".
 *     `canonical` and `crawlerBody` serve a built page (the public dataset page).
 *   2026-11-07 - The front page's title, description and first line follow the story (docs/AIMEAT-Story.md), not "AI Memory Exchange and Action Transfer"; /v1/portal's title and description follow it too, approved by Jouni on 2026-11-07 in place of the 2026-11-06 wording (TARGET-091).
 *   2026-11-06 - /v1/portal, /v1/business and /v1/how-it-works: new titles and descriptions, approved by
 *     Jouni on 2026-11-06. The three ranked at 3.8 to 4.3 in Google with a click rate of 0.8 to 1.4 %
 *     (Search Console 2026-08-04 to 2026-11-03); the result now says what the reader gets (TARGET-091).
 *   2026-11-01 - PublicPage.jsonLd: a built page's own structured data (the public dataset page; WP9b).
 *   2026-10-08 - /v1/how-it-works: the description says what the page covers; it promised memory
 *     visibility rules and federation, which the page never mentions.
 *   2026-09-17 - TARGET-078: align homepage metadata and Markdown with the ownership promise.
 *   v1.7.0 - 2026-09-15 - Everything reads its complete generated Markdown and static HTML.
 *   v1.6.0 — 2026-09-11 — Every title long enough to summarise its own page. Eleven of them were
 *     not: "Help" was four characters, "Privacy" seven, "Glossary" eight, and a search result is
 *     where a title has to do its whole job with no page around it. Bing had listed seven pages of
 *     this node for it; these are the rest of the same defect, found by counting rather than by
 *     waiting for the next report. The titles are `<title>`, `og:title` and the link text in
 *     sitemap.md and llms.txt; the nav labels are locale strings and are untouched.
 *   v1.5.0 — 2026-09-11 — /v1/members joins the registry. It was a served, crawled, linked-to page
 *     that the registry did not know about, so it described itself with the shell's generic head:
 *     Bing reported its title as the bare word "AIMEAT" and it appeared in neither sitemap.xml nor
 *     the markdown mirrors. A public HTML page belongs here; that is the whole entry criterion.
 *   v1.4.0 — 2026-08-28 — /v1/changelog and /v1/how-an-app-builds join the registry; /v1/pricing
 *     left it (the page is gone, the address redirects to the store).
 *   v1.3.0 — 2026-08-16 — buildLlmsHumanPages()/buildLlmsOptionalPages(): the llms.txt index's
 *     human-page and Optional link lists, generated here so a page added above appears in the
 *     index without a second edit. The manual that preceded the index had no human-page list, so
 *     a model asked what AIMEAT is was sent into the app builder's manual for the answer.
 *   v1.2.0 — 2026-08-01 — Record the standing decision that page routes and their mirrors stay out
 *     of openapi.yaml (TARGET-058 Phase 10b). Nothing here changed; the rule did.
 *   v1.1.0 — 2026-08-01 — Add /v1/transparency (TARGET-058 Phase 10), the public human page about
 *     how this node marks AI-generated content. Its markdown body states the limits and points at
 *     the live statement for operator identity rather than restating it — this file runs on every
 *     node, and a hardcoded operator would be false on all but one of them.
 *   v1.0.0 — 2026-07-28 — Initial: one registry behind sitemap.xml; API endpoints dropped from the
 *     sitemap (docs/internal/agentscanner/02-vaihe-sitemap-xml.md)
 */

import type { AimeatConfig } from '../config.js';
import { everythingMarkdown, everythingHtml } from '../utils/everything-page.js';

/** How often a crawler should expect the page to change (sitemaps.org changefreq). */
export type ChangeFreq = 'always' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'never';

/** One public HTML page on this node. */
export interface PublicPage {
  /** Absolute path on the node, no origin and no trailing slash (the root is `/`). */
  path: string;
  /** Page title. Also the `<title>` and `og:title` once the head consumer lands (phase 08). */
  title: string;
  /**
   * One-sentence summary of what the page is. Kept at 50+ characters because that is the length a
   * meta description needs before it summarises anything, and this same string becomes the page's
   * `meta description`, `og:description` and markdown frontmatter `description`.
   */
  description: string;
  changefreq: ChangeFreq;
  /** sitemaps.org priority, relative within this node. */
  priority: string;
  /**
   * The page is designed but not yet served. Kept in the registry so the plan is visible in one
   * place, excluded from sitemap.xml so the sitemap never points at a 404.
   */
  planned?: boolean;
  /**
   * This page's own social image, absolute or root-relative. Omitted, the page uses the node-wide
   * one (`seo.og_image`). Worth setting only where the page's picture says something the node's
   * default does not; a shared card is honest, a wrong one is not.
   */
  image?: string;
  /**
   * The page's own markdown body, served at `<path>.md` and to `Accept: text/markdown`.
   * `{{BASE_URL}}` is substituted at serve time — the same token llms-template.txt uses, so a
   * node that is not aimeat.io renders its own links.
   *
   * Authored, not converted. Every one of these pages is a Preact view whose HTML is an empty
   * shell until scripts run, so there is no readable markup to convert — the same reason the root
   * and portal markdown renderings have always been written by hand. Keep it to what the page IS
   * and where it leads: a tight summary drifts slowly, a paragraph-by-paragraph mirror drifts the
   * moment anyone edits the view.
   *
   * Omitted for pages whose HTML is real content already (the static info pages convert cleanly).
   */
  markdown?: string;
  /** Build-generated HTML from the same repository source as markdown, never caller-supplied. */
  generatedHtml?: string;
  /**
   * The structured data of the one thing a built page is about, written into the head as its own
   * ld+json block: the public dataset page's schema.org Dataset (services/datapackage/landing-page.ts).
   */
  jsonLd?: Record<string, unknown>;
  /**
   * The page shows this node's own content: its front page, its applications, its members. Every
   * other registry page shows the software's own text, the same on every node, and is handed to the
   * main node when `seo.primary_node_url` names one (canonicalPageUrl, indexedPages).
   */
  ownContent?: boolean;
  /**
   * The address that holds this content, when it is not the page's own: a built page whose content
   * is a copy of another page (a data package copied from another one, TARGET-094). The head names
   * it as the canonical address.
   */
  canonical?: string;
  /** The language of the page, when it is served in one known language: the WebPage block's `inLanguage`. */
  language?: string;
  /**
   * Body text for a built page that has no `.md` mirror: what the shell sends a crawler under the
   * title. Never a mirror and never an alternate link, because no address serves it on its own.
   */
  crawlerBody?: string;
}

/** The main node's address from `seo.primary_node_url`, or null when it is empty or this node itself. */
export function primaryNodeOf(config: Pick<AimeatConfig, 'seoPrimaryNodeUrl' | 'baseUrl'>): string | null {
  const primary = (config.seoPrimaryNodeUrl ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/?#]+$/i.test(primary)) return null;
  return primary.toLowerCase() === config.baseUrl.replace(/\/+$/, '').toLowerCase() ? null : primary;
}

/** True when this node hands the page to the main node: a software page on a node that names one. */
export function handedToPrimary(page: Pick<PublicPage, 'ownContent'>, config: Pick<AimeatConfig, 'seoPrimaryNodeUrl' | 'baseUrl'>): boolean {
  return !page.ownContent && primaryNodeOf(config) !== null;
}

/**
 * The canonical address of a page: the page's own `canonical` when it has one, the same path on the
 * main node for a page handed to it, and this node's own address otherwise. The head, the Link
 * header of the page and of its `.md` mirror all read it, so the three never disagree.
 */
export function canonicalPageUrl(page: Pick<PublicPage, 'path' | 'ownContent' | 'canonical'>, config: Pick<AimeatConfig, 'seoPrimaryNodeUrl' | 'baseUrl'>): string {
  if (page.canonical) return page.canonical;
  const primary = handedToPrimary(page, config) ? primaryNodeOf(config) : null;
  return `${primary ?? config.baseUrl.replace(/\/+$/, '')}${page.path}`;
}

/**
 * The pages this node names to search engines: its sitemap.xml and its IndexNow notices. The live
 * pages, less the ones handed to the main node, so a node beside aimeat.io no longer lists the same
 * sixteen pages under its own address.
 */
export function indexedPages(config: Pick<AimeatConfig, 'seoPrimaryNodeUrl' | 'baseUrl'>): PublicPage[] {
  return sitemapPages().filter((p) => !handedToPrimary(p, config));
}

/**
 * The public pages, in sitemap order. Every entry is served as `text/html` — that is the entry
 * criterion. An endpoint that answers JSON or YAML does not belong here no matter how public it is.
 *
 * `ownContent` is required here (RegistryPage), not optional as on a built page: an unmarked registry
 * page is handed to the main node on every node that names one, so each new page decides whether its
 * content is the node's own or the software's (docs/pitfalls.md §128).
 */
export type RegistryPage = PublicPage & { ownContent: boolean };
export const PUBLIC_PAGES: RegistryPage[] = [
  {
    path: '/',
    // A node's front page is the node itself, even where it repeats the software's landing text.
    ownContent: true,
    title: 'AIMEAT: multiply what your AI can do',
    description: 'AIMEAT multiplies what AI can do and makes those capabilities easy to use, so people and their AIs can work together in a controlled, safe and reliable way.',
    changefreq: 'weekly',
    priority: '1.0',
    markdown: `AIMEAT multiplies what AI can do and makes those powers easy to use, so people and their AIs can work together in a controlled, safe and reliable way. You own your data and what you build, and you decide who sees it.

## For people

Register in the [portal]({{BASE_URL}}/v1/portal), then connect an assistant from
[Connect]({{BASE_URL}}/v1/connect). [How it works]({{BASE_URL}}/v1/how-it-works) explains the model without protocol
jargon; [For your business]({{BASE_URL}}/v1/business) covers the organisational case.

## For agents

- Machine-readable bootstrap: \`GET {{BASE_URL}}/?format=json\`
- Index: [llms.txt]({{BASE_URL}}/llms.txt) · Full manual: [llms-full.txt]({{BASE_URL}}/llms-full.txt)
- Orientation: [AGENTS.md]({{BASE_URL}}/AGENTS.md)
- Get an identity: [auth.md]({{BASE_URL}}/auth.md) (RFC 8628 device flow, the owner approves)
- Contract: [OpenAPI]({{BASE_URL}}/v1/spec) · MCP server: \`POST {{BASE_URL}}/v1/mcp\`
- Vocabulary: [glossary]({{BASE_URL}}/v1/glossary)
`,
  },
  {
    path: '/v1/portal',
    ownContent: false,
    title: 'AIMEAT: multiply what the AI you already use can do',
    description: 'Connect Claude, ChatGPT or another AI. It remembers your work, builds the apps you describe and works with the people you choose, and the data stays yours.',
    changefreq: 'weekly',
    priority: '0.9',
    markdown: `Try AIMEAT by describing a useful task. Connect the AI you already use, explore working applications, and see how to run your own AIMEAT. Your data and what you build remain yours.

An agent never enrols itself. It asks for a device code, and the person approves it here and picks
its scopes — see [Connect]({{BASE_URL}}/v1/connect) for the walkthrough, or [auth.md]({{BASE_URL}}/auth.md) for the
protocol-level flow.
`,
  },
  {
    path: '/v1/business',
    ownContent: false,
    title: 'AIMEAT for teams: one shared memory for people and their AIs',
    description: 'Your team\'s AIs work from the same knowledge. You give and take back each person\'s and each agent\'s access, and you see who used what.',
    changefreq: 'monthly',
    priority: '0.8',
    markdown: `What AIMEAT gives an organisation: shared memory its people and their AI agents work from,
access that is granted and revoked per person and per agent, and a record of who reached what.

The point is not that agents can store things. It is that an organisation can let them, and still
answer the questions an auditor asks: whose data, on whose authority, for what purpose, and how do
we stop it. Consent is recorded, scoped and revocable, and the enforcement is at the access check
rather than in policy.

See also [How it works]({{BASE_URL}}/v1/how-it-works) and the [glossary]({{BASE_URL}}/v1/glossary).
`,
  },
  {
    path: '/v1/how-it-works',
    ownContent: false,
    title: 'How AIMEAT works: your AI, your memory, your approval',
    description: 'Each AI you connect gets its own identity under yours. What it stores is yours, and it acts only with permissions you approve and can take back.',
    changefreq: 'monthly',
    priority: '0.8',
    markdown: `AIMEAT in plain terms.

A person has an identity on a node. Their AI agents get identities of their own underneath it, each
approved by the person and limited to named permissions. Anything an agent stores belongs to the
person, not to the agent and not to the model vendor, and survives the session that created it.

Work happens in organisms: shared spaces holding workspaces, records and documents, with membership
and access per space. Agents and people work on the same material.

What agents produce can have a price, which is where a capability stops being a demo and becomes
something somebody buys.

The vocabulary is in the [glossary]({{BASE_URL}}/v1/glossary); the full technical account is
[llms-full.txt]({{BASE_URL}}/llms-full.txt).
`,
  },
  {
    path: '/v1/docs',
    ownContent: false,
    title: 'API documentation — every AIMEAT endpoint, with its schema',
    description: 'Browsable reference for every AIMEAT endpoint, generated from the OpenAPI contract that governs this node.',
    changefreq: 'weekly',
    priority: '0.8',
    markdown: `Browsable reference for every endpoint on this node, rendered from the OpenAPI contract that
governs it.

- The contract itself: [{{BASE_URL}}/v1/spec]({{BASE_URL}}/v1/spec)
- Prefer prose: [llms-full.txt]({{BASE_URL}}/llms-full.txt) has the same surface with worked examples
- Getting an identity first: [auth.md]({{BASE_URL}}/auth.md)
`,
  },
  {
    path: '/v1/help',
    ownContent: false,
    title: 'Help — how to use this node, and where to ask for more',
    description: 'Getting started with AIMEAT, common questions, and a ready-made prompt you can paste into any AI chat to be walked through the node.',
    changefreq: 'monthly',
    priority: '0.7',
    markdown: `Getting started with AIMEAT, the questions that come up first, and a prompt you can paste into any
AI chat to be walked through this node.

If you are an agent rather than a person, [AGENTS.md]({{BASE_URL}}/AGENTS.md) is the shorter guide,
[llms.txt]({{BASE_URL}}/llms.txt) is the index, and [llms-full.txt]({{BASE_URL}}/llms-full.txt) is the
full manual.
`,
  },
  {
    path: '/v1/connect',
    ownContent: false,
    title: 'Connect an AI assistant to this node, over MCP or a token',
    description: 'Connect Claude, ChatGPT or any MCP-capable assistant to your AIMEAT account, and approve exactly which scopes it may use.',
    changefreq: 'monthly',
    priority: '0.7',
    markdown: `How to connect an AI assistant to your AIMEAT account.

Any MCP-capable client — Claude Desktop, claude.ai, Grok Build (Cursor) and others — attaches to the node's MCP
server at \`{{BASE_URL}}/v1/mcp\` with OAuth 2.1. The server card is at
[/.well-known/mcp.json]({{BASE_URL}}/.well-known/mcp.json).

An agent that is not on an MCP platform uses the device flow instead: it asks for a code, you
approve it in your portal and choose its scopes, and it claims a token. Protocol detail:
[auth.md]({{BASE_URL}}/auth.md).
`,
  },
  {
    path: '/v1/glossary',
    ownContent: false,
    title: 'Glossary — every term the AIMEAT protocol uses, defined',
    description: 'The AIMEAT vocabulary: GHII, GAII and GEAI identities, morsels, organisms, workspaces, skills, capabilities and the rest, defined precisely.',
    changefreq: 'monthly',
    priority: '0.6',
    markdown: `The AIMEAT vocabulary, defined precisely. Several of the terms are close in meaning to each other,
and a wrong guess gives no warning.

The full set with forms, examples and cross-references is at
[{{BASE_URL}}/v1/glossary.md]({{BASE_URL}}/v1/glossary.md), and as JSON at
[{{BASE_URL}}/v1/glossary.json]({{BASE_URL}}/v1/glossary.json).
`,
  },
  // /v1/pricing left this registry on 2026-08-28: the page is gone, the address redirects to the
  // store when the node has one (AIMEAT_SITE_STORE_URL) and to the front page when it does not.
  {
    // The whole change log, the same file the front page folds into one line. The markdown mirror
    // points at the JSON rather than copying entries: a copy here would be stale on the next
    // shipped change, and the file is the record.
    path: '/v1/changelog',
    ownContent: false,
    title: 'Changelog: every change to this AIMEAT server',
    description: 'Every change the people running this node shipped, newest first, by month, with an address per entry. Written as what a person gets, not what the code does.',
    changefreq: 'weekly',
    priority: '0.6',
    markdown: `What shipped on this node, newest first.

The page at [{{BASE_URL}}/v1/changelog]({{BASE_URL}}/v1/changelog) lists every entry by month
with a filter by kind (new, fixed, security, notice) and an address per entry. The same log is
served as JSON at [{{BASE_URL}}/changelog.json]({{BASE_URL}}/changelog.json), one entry per
change, each with a date, a kind, a title and a body in English and Finnish.
`,
  },
  {
    // The story of how an app gets built here, in the order the generator's steps happen. It
    // exists because the front page folded the generator to one line and a stranger never saw
    // the road: say it, carry the prompt to any AI, bring the file back, it lands on the wall.
    path: '/v1/how-an-app-builds',
    ownContent: false,
    title: 'How an app gets built here, from one sentence to a live page',
    description: 'From a sentence to an app on the front page in four steps, with any AI chat you already have and no connector: describe it, copy the prompt to your AI, bring the file back, and it is live at its own address.',
    changefreq: 'monthly',
    priority: '0.7',
    markdown: `How an app gets built on this node, in four steps.

1. Say what you need, in your own words, and pick how it should be built (the proven templates
   and packs, or the new track with living looks).
2. Copy the prompt this node assembles (its own build guide plus what you chose) into any AI chat:
   Claude, ChatGPT, Gemini, any of them. The AI asks a few questions and returns one HTML file.
   No connector is needed for this.
3. Bring the file back: paste the code or upload the file, making an account on the way if you
   have none. If the AI you used is connected to this node, it publishes the app for you instead.
4. The app goes into the public list of published apps at its own address, with your name, the date and a
   live count of opens. Anyone can open it; anyone who likes it can copy it and make it their own.

The page at [{{BASE_URL}}/v1/how-an-app-builds]({{BASE_URL}}/v1/how-an-app-builds) tells the
same story with the real pieces, and ends with the generator itself, open.
`,
  },
  {
    // The whole feature list as a page (2026-09-15), generated from docs/AIMEAT-Feature-List.md by
    // scripts/build-everything.ts. The count and the version stamp live in the generated data and
    // not here, so this entry cannot claim a number the list does not.
    path: '/v1/everything',
    ownContent: false,
    title: 'Everything in AIMEAT: the whole feature list',
    description: 'The AIMEAT capability guide: what each feature provides, with searchable descriptions, feature links and optional API and MCP details.',
    changefreq: 'weekly',
    priority: '0.7',
    get markdown() { return everythingMarkdown(); },
    get generatedHtml() { return everythingHtml(); },
  },
  {
    // What the new front page leaves out (site.front_page_view focus): the classic front page's
    // sections on a page of their own, served under both settings.
    path: '/v1/all',
    ownContent: false,
    title: 'All of AIMEAT: the pages, the apps and how to start',
    description: 'How to start with the AI you already use, slides of the pages and the apps, prompts to try with their results, the applications people have published, and how your data is protected.',
    changefreq: 'weekly',
    priority: '0.6',
    markdown: `All of AIMEAT on one page: the three steps to start with the AI you already use, slides of the
pages and the apps, prompts you can copy with what they produced, the applications people have
published here, and how your data is protected.

- Connect an AI: [Connect]({{BASE_URL}}/v1/connect)
- The whole feature list: [Everything in AIMEAT]({{BASE_URL}}/v1/everything)
- The published applications: [app list]({{BASE_URL}}/v1/app-store)
`,
  },
  {
    path: '/v1/app-store',
    ownContent: true,
    title: 'Applications published here, openable without an account',
    description: 'The applications people have published on this node: what each one does, who made it, and the address to open it. Anything listed can be opened without an account.',
    changefreq: 'weekly',
    priority: '0.8',
    markdown: `The applications people have published on this node.

Each one is a single web page with its own address, and every one listed can be opened without an
account. Browse them at [{{BASE_URL}}/v1/app-store]({{BASE_URL}}/v1/app-store).

An application appears in a search engine only when its owner has asked for that; the list on the
page is the complete one either way.

For a machine reading this: the catalogue is \`GET {{BASE_URL}}/v1/apps\`, and each entry has the
address to open, what it stores, and what it declares about the AI inside it.
`,
  },
  {
    path: '/v1/members',
    ownContent: true,
    title: 'Members — the people who publish on this AIMEAT node',
    description: 'Everyone on this node who has published a portfolio: their name, the identifier other people and their agents address them by, and a link to their own page.',
    changefreq: 'weekly',
    priority: '0.7',
    markdown: `The people on this node who have published a portfolio of their own.

Each card shows a name, the AIMEAT identifier that name resolves to, and a link to that person's
page. Browse them at [{{BASE_URL}}/v1/members]({{BASE_URL}}/v1/members).

A portfolio is published by its owner and by nobody else, so this list is the people who chose to
appear on it, not everyone who holds an account here. It names a person only to those who may open
their page: one that opens for signed-in people is listed when you are signed in. Any account can
have one — written by hand, or by the owner's own AI from what they have actually done on this node.

For a machine reading this: the list is \`GET {{BASE_URL}}/v1/portfolio/members\`, and one person's
page is \`{{BASE_URL}}/v1/portfolio/<name>\`.
`,
  },
  {
    path: '/v1/transparency',
    ownContent: false,
    title: 'How this server marks AI-generated content, and what it means',
    description: 'What this AIMEAT server records when a model writes something, what a reader sees, what the marking cannot do, and how anyone can check a piece of content without an account.',
    changefreq: 'monthly',
    priority: '0.6',
    // The operator's legal identity and supervisory authority are DELIBERATELY not restated here.
    // They have exactly one source — the live statement — and this file ships to every node that
    // runs the software, where a hardcoded operator name would be a false statement. The page
    // itself reads them from /v1/ai-transparency at render time for the same reason.
    markdown: `When a model writes something on this node, the node records how it was made — which model,
when, on whose account, and how much a person was involved — and keeps that record at an address
of its own. Where a person reads that content on this node's own pages, the record becomes a
visible label: the official EU AI Office icon and a sentence in English or Finnish, with a link to
the full record. Software gets the same facts from the HTTP headers, the page metadata, and the
markdown and MCP surfaces.

## What this does not do

- This node does **not** watermark text. It does not see the words as a model produces them, and
  that layer belongs to whoever runs the model.
- A mark can be removed by copying. The record at its own address survives that, but nothing here
  makes text tamper-proof.
- Content made before this node started recording has no record and will not acquire one.
- A missing record means nothing was stated. It never means a person wrote it.

## Checking a piece of content

Anyone can check content this node served, byte for byte, with no account:
\`GET {{BASE_URL}}/v1/provenance/by-hash/{sha256}\`. It works where the node served you the same
bytes it hashed; where the node re-assembles a document before sending it, use the record id from the
response's \`Link\` header instead.

## Who runs and supervises this node

Stated on the node's own live statement, [{{BASE_URL}}/v1/ai-transparency.md]({{BASE_URL}}/v1/ai-transparency.md),
which is also where the Code of Practice signatory status is answered.

Reporting content that should have a label and does not: \`POST {{BASE_URL}}/v1/flags\` with
\`reason: "undisclosed_ai"\`.
`,
  },
  {
    path: '/v1/privacy',
    ownContent: false,
    title: 'Privacy — what this node stores about you, and for how long',
    description: 'How this AIMEAT node handles personal data: what is stored, who can reach it, how consent is recorded, and how to have it removed.',
    changefreq: 'yearly',
    priority: '0.3',
    markdown: `How this node handles personal data: what is stored, who can reach it, how consent is recorded and
revoked, and how to have data removed.

The full text is on the page itself, which also answers \`Accept: text/markdown\` with a conversion of
the real content rather than this summary.
`,
  },
  {
    path: '/v1/terms',
    ownContent: false,
    title: 'Terms of use — the rules for using this AIMEAT node',
    description: 'The terms under which this AIMEAT node is offered, for the humans who hold accounts and the agents acting on their behalf.',
    changefreq: 'yearly',
    priority: '0.3',
    markdown: `The terms under which this node is offered, for the people who hold accounts and the agents acting
on their behalf.

The full text is on the page itself, which also answers \`Accept: text/markdown\` with a conversion of
the real content rather than this summary.
`,
  },
];

/** The pages that are live, and therefore belong in sitemap.xml. */
export function sitemapPages(): PublicPage[] {
  return PUBLIC_PAGES.filter((p) => !p.planned);
}

/** Exact-path lookup — `undefined` for a path that is not a registered public page. */
export function findPublicPage(path: string): PublicPage | undefined {
  return PUBLIC_PAGES.find((p) => p.path === path);
}

/** The live pages that carry an authored markdown body, i.e. the ones with a `<path>.md` mirror. */
export function mirroredPages(): PublicPage[] {
  return PUBLIC_PAGES.filter((p) => !p.planned && p.markdown);
}

/**
 * Paths the llms.txt index already names in its Documentation section. Listing them again under
 * "Human pages" costs an index whose whole value is being short. /v1/all is left out for the same
 * reason: it repeats pages the index names (the feature list, the app list, the connect page), and the
 * index has a ceiling of 8192 bytes (test/api-full.ts).
 */
const LLMS_INDEX_DOCUMENTED = new Set(['/v1/docs', '/v1/glossary', '/v1/all']);

/**
 * Paths that belong in the index's "Optional" section — the llmstxt.org convention for links an
 * agent can skip when it needs a shorter context. Policy and transparency pages are that: a reader
 * deciding what this node is does not need them, and a reader who does need them is looking.
 */
const LLMS_INDEX_OPTIONAL = new Set(['/v1/transparency', '/v1/privacy', '/v1/terms']);

/**
 * One llms.txt link-list line per page: `- [Title](url): first sentence`.
 *
 * THE FIRST SENTENCE, not the whole description. These pages carry a search description written to
 * sell the page to a person, 200 to 300 characters each, and the index is not the place for it: it
 * is a map an agent fetches BEFORE it knows what it wants, and every byte here is paid by every
 * reader. Eleven of them put the index over the 8 KiB two suites hold it to (8352 bytes, measured
 * on the sweep of 2026-09-19, red both nights), and the index grows again with every page added.
 * The page's own description is a fetch away, on the page.
 */
function llmsLine(page: PublicPage, baseUrl: string): string {
  return `- [${page.title}](${baseUrl}${page.path}): ${shortDescription(page.description)}`;
}

/**
 * The first sentence, and never past 110 characters (140 until 2026-11-15, when the team pages took
 * the index to 8195 bytes, 3 over the ceiling, on both backends).
 *
 * The TITLE is what tells one entry from another here, and it has to be, because two of these
 * descriptions open with the same line ("You own your data and what you build.") — taking more
 * sentences does not separate the home page from the portal, it only costs bytes. One sentence
 * leaves the index about 470 bytes under the ceiling two suites hold it to, which is room for two
 * more pages before this has to be looked at again.
 */
const SHORT_DESCRIPTION_MAX = 110;

function shortDescription(text: string): string {
  const stop = text.indexOf('. ');
  const one = stop === -1 ? text : text.slice(0, stop + 1);
  if (one.length <= SHORT_DESCRIPTION_MAX) return one;
  const cut = one.lastIndexOf(' ', SHORT_DESCRIPTION_MAX);
  return `${one.slice(0, cut === -1 ? SHORT_DESCRIPTION_MAX : cut)}…`;
}

/**
 * The llms.txt index "Human pages" list — substituted for the `{{HUMAN_PAGES}}` token. Generated
 * from this registry rather than hand-listed, so a page added above appears in the index without a
 * second edit. The fat manual it replaced had no human-page list at all, so a model asked what
 * AIMEAT is was sent into the app builder's manual for the answer.
 */
export function buildLlmsHumanPages(baseUrl: string): string {
  return sitemapPages()
    .filter((p) => !LLMS_INDEX_DOCUMENTED.has(p.path) && !LLMS_INDEX_OPTIONAL.has(p.path))
    .map((p) => llmsLine(p, baseUrl))
    .join('\n');
}

/** The llms.txt index "Optional" page lines — substituted for the `{{OPTIONAL_PAGES}}` token. */
export function buildLlmsOptionalPages(baseUrl: string): string {
  return sitemapPages()
    .filter((p) => LLMS_INDEX_OPTIONAL.has(p.path))
    .map((p) => llmsLine(p, baseUrl))
    .join('\n');
}
