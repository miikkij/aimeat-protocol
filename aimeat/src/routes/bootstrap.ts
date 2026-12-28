/**
 * @file bootstrap.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bootstrap and discovery routes: GET / (node discovery JSON for AI agents and
 *   assistants), /llms.txt, /favicon and /v1/help/prompt. The two sitemaps moved to ./sitemaps.ts
 *   and /v1/health to ./health.ts when this file passed the line ceiling.
 *   The GET / response includes AI-facing guidance sections (for_ai_assistants, for_ai_agents)
 *   and the full endpoint catalogue grouped by capability domain.
 * @version-history
 *   2026-12-23 — A static front page has a Spanish version (front-start.es.html, front-os.es.html):
 *     ?lang=es, a Spanish pick on this device, or a browser that prefers Spanish to English.
 *   2026-12-08 — when_it_goes_wrong: invalid_target_resource_is_required is gone (a missing resource is
 *     no longer refused, mcp/oauth-binding.ts); invalid_target says what a foreign resource means.
 *   2026-11-25 — tool_to_rest_mapping: aimeat_knowledge_contribute is POST /v1/knowledge/{id}/entries.
 *   2026-11-25 — tool_to_rest_mapping: aimeat_knowledge_create is POST /v1/knowledge/import, and
 *     aimeat_knowledge_contribute, which that line named, has no REST route; a note names the three
 *     kinds of package.
 *   2026-11-19 — app_building names one specification, its platform part, ?delivery=paste and section
 *     from-classic; classic_build_prompt and the T1/T2/T3 shells are gone (the Classic track is retired).
 *   2026-11-12 — GET / serves the language version ofthe operator's template that fits the reader
 *     (SiteService.getTemplatePage), with its own canonical address and the hreflang links.
 *   2026-11-12 — GET / stamps the operator's portal template with the node head metadata
 *     (injectTemplatePageHead): it was sent as stored, with no canonical link, og:* or JSON-LD.
 *   2026-11-07 — this_node.description is the story's one line, read from aimeatStory.oneLine in
 *     the English locale (one source; docs/AIMEAT-Story.md), and this_node.story names that file.
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-11-04 — for_ai_agents says which connection path to take, the rules of the sign-in and what
 *     each failure means: a Codex session wandered between OAuth and the device flow, asked about a
 *     mail that could not come, and read none of it here (Jouni, 2026-11-04). option_b_manual told the
 *     person to copy credentials from a page that shows none.
 *   2026-11-02 — A static front page goes Finnish when the browser lists Finnish anywhere, not only
 *     first, and a language picked on this device beats the browser (Jouni, 2.11).
 *   2026-11-01 — The explore path names the public data packages in discovery and the DCAT data catalogue
 *     (plan doc-mvwxcas3dom3, D1.5).
 *   2026-10-28 — GET /v1/health moved unchanged to ./health.ts (line ceiling, after a merge of main).
 *   2026-10-27 — secaudit2026oct26: GET /v1/health probes storage with one keyed read instead of
 *     listing every account, lists the personal nodes once, and reads one mailbox item per node.
 *   2026-10-27 — A static front page is stamped with the node's head metadata (utils/page-head.ts).
 *   2026-10-21 — The switch grows a fourth value: AIMEAT_FRONT_PAGE=start serves the
 *     "accelerate your AI" page (public/front-start.html, .fi sibling), same rules as demo.
 *   2026-10-17 — A node set to signed-in content access answers GET / without the operator's
 *     template, the front page passages and the live page body, and the JSON bootstrap says
 *     `content_access` (plan doc-mvcn6c7e4e5q V1).
 *   2026-10-16 — The health check's storage probe has a 5 s limit and answers degraded when it is hit,
 *     instead of waiting on a stalled database (QA audit E6-07).
 *   2026-10-15 — The owner_scope note says private records need memory:read-as-owner (feature-list audit #42).
 *   2026-10-15 — getting_started is told whether the email service is enabled, so a node without mail does not offer the registration invite (feature-list audit #23).
 *   v1.7.0 — 2026-10-12 — GET / this_node carries what /.well-known/aimeat says about the protocol:
 *     protocol_version and profiles from node 4.0.0, payment_bindings always (Core 2026-11 DISC-01).
 *   v1.6.0 — 2026-10-11 — GET /v1/health carries `build`: the commit the node runs and whether the
 *     build is behind its source.
 *   v1.5.0 — 2026-10-03 — GET /v1/help/prompt/person: the help prompt a person pastes into a consumer
 *     AI (docs/AIMEAT_Help_Prompt_Person.md). /v1/help/prompt stays the builder's manual.
 *   v1.4.3 — 2026-10-02 — The surfaces list names `chat`, the node chat's small starting set.
 *   v1.4.2 — 2026-09-24 — The root's SPA shell carries the live page body: the apps whose owners
 *     asked to be found, and the latest changes (services/page-body-live.ts), for Bing.
 *   v1.4.1 — 2026-09-18 — The instruction review's factual corrections. Gone: matches (the engine was
 *     dropped in migration 0055), /v1/feedback (the tools left on 2026-08-11; support@operators is
 *     the door), /v1/files/upload and /v1/agents/checkin (the routes are /v1/storage and
 *     /v1/checkin), the key aimeat_dm_send_to_support (no such tool). The token lifetime is read
 *     from config (it said 24 hours; an agent token lasts 90 days). A morsel is called a pacer, and
 *     the node describes itself by what a person gets. `pnpm check:prompt-refs` now holds all of it.
 *     The static endpoint catalogue moved verbatim to src/data/bootstrap-endpoints.ts, because this
 *     file had reached the 800-line limit; the answer is unchanged.
 *   v1.4.0 — 2026-08-26 — The markdown answer carries the operator's own passages from the front
 *     page's layout. Without it, a node whose operator rewrote their front page still described
 *     the built-in one to every agent, crawler and unfurler that asked.
 *   v1.3.0 — 2026-08-19 — The switch grows a third value: AIMEAT_FRONT_PAGE=os serves the static
 *     OS page (public/front-os.html, .fi sibling), same rules as demo.
 *   v1.2.0 — 2026-08-19 — AIMEAT_FRONT_PAGE=demo: the root's HTML answer becomes the static
 *     showroom page (public/front-demo.html, .fi sibling by ?lang / Accept-Language). One config
 *     switch, browsers only: JSON, markdown and plain-text negotiation are untouched, and an
 *     operator's custom portal template still wins over the switch.
 *   v1.1.0 — 2026-08-18 — Registration-mode gate (open|invite|closed): discovery carries registration_mode so a client knows before sending anyone to the portal.
 *   v1.0.0 - 2026-04-30 - Add for_ai_assistants and for_ai_agents sections to bootstrap response
 *   v1.0.1 -- 2026-05-28 -- Document same-owner shared tag memory pattern
 *   v1.1.0 -- 2026-05-30 -- Advertise v2 purpose-scoped MCP surfaces (/v2/mcp/<role>) in mcp_connection;
 *     drop stale "18 tools" wording
 *   v1.2.0 -- 2026-07-02 -- sdk_libraries: add aimeat-markdown (render-into-element + renderRich),
 *     aimeat-organism (normalized workspace read + draft/publish) and aimeat-editor (CM6 markdown editor)
 *   v1.3.0 -- 2026-07-14 -- sdk_libraries: add aimeat-commerce (TARGET-033 checkout client, micro-unit
 *     money formatting, x402-style 402 accepts)
 *   v1.4.0 -- 2026-07-14 -- Markdown for Agents: GET / negotiates Accept: text/markdown (or
 *     ?format=md) — custom template converted, else the authored landing markdown; Vary: Accept
 *   v1.5.0 -- 2026-07-16 -- sdk_libraries derived from the library-pack registry (drift kill,
 *     Library Acceleration Program Phase 1) + library_packs_endpoint; /llms.txt substitutes the
 *     {{LIBRARY_PACKS_TABLE}} token from the same registry
 *   v1.6.0 -- 2026-07-19 -- app_building: builder_skill (node:aimeat-app-builder) +
 *     pitfalls_endpoint (/v1/appdev/pitfalls) pointers (AppDev KB Phase 2)
 *   v1.7.0 -- 2026-07-28 -- sitemap.xml is generated from the shared public-page registry
 *     (src/data/public-pages.ts) and lists indexable HTML pages only; /v1/spec, /v1/catalogue and
 *     /v1/health dropped from it (agent-readability phase 02)
 *   v1.8.0 -- 2026-07-28 -- /llms-full.txt serves the same manual as /llms.txt (llmstxt.org
 *     convention), apex-only; the manual gained a blockquote summary and link-list sections
 *     (agent-readability phase 05)
 *   v2.0.0 -- 2026-08-16 -- /llms.txt is the curated INDEX and /llms-full.txt the full manual,
 *     the way round llmstxt.org means it; both used to serve the 124 kB manual. Index links the
 *     human pages from the page registry ({{HUMAN_PAGES}}/{{OPTIONAL_PAGES}}). Both bodies are
 *     memoized (three replaceAll passes over 124 kB ran per request) and answer Cache-Control:
 *     no-cache, and each fetch is logged with its user-agent so this node can measure who reads
 *     them instead of trusting somebody else's sample
 *   v1.9.0 -- 2026-07-28 -- GET / answers HTML by default and JSON only when asked
 *     (?format=json or Accept: application/json). A wildcard Accept -- what every crawler, unfurler
 *     and readability scanner sends -- used to get the JSON envelope, so the front door was invisible
 *     to all of them. The SPA is now served AT the root instead of 302ing to /v1/portal
 *     (agent-readability phase 10)
 */
import { Router } from 'express';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AimeatConfig } from '../config.js';
import { acceptLanguageLists, DEFAULT_LOCALE, detectLocale, pickedLocale, toLocale } from '../i18n.js';
import type { Storage } from '../storage/interface.js';
import type { TunnelManager } from '../services/personal-node/personal-tunnel.js';
import type { SiteService } from '../services/site/site.js';
import { injectCspNonce } from '../utils/csp-nonce.js';
import { success } from '../middleware/envelope.js';
import { substituteVariables, resolvePromptContent } from '../services/prompts/variables.js';
import { prefersMarkdown, sendMarkdown, htmlToMarkdown, buildLandingMarkdown } from '../services/node-docs/markdown-negotiation.js';
import { buildSdkLibrariesList, buildLlmsPacksTable } from '../data/library-packs.js';
import { buildLlmsHumanPages, buildLlmsOptionalPages, findPublicPage } from '../data/public-pages.js';
import { injectStaticPageHead, injectTemplatePageHead } from '../utils/page-head.js';
import { buildGettingStarted } from '../data/getting-started.js';
import { nodeContext } from '../services/node/context.js';
import { BOOTSTRAP_ENDPOINT_CATALOGUE } from '../data/bootstrap-endpoints.js';
import { buildFirstSteps } from '../services/node-docs/first-steps.js';
import { apexOnly } from './agent-docs.js';
import { mountSitemapRoutes } from './sitemaps.js';
import { templateAddress, templateAlternates } from '../services/site/template-languages.js';
import { mountHealthRoute } from './health.js';
import { serveSpa, resolvePublicFile } from './portal.js';
import { livePageMarkdown } from '../services/portfolio/body-live.js';
import { SurfaceLayoutService } from '../services/surface-layout/service.js';
import { renderLayoutMarkdown } from '../services/surface-layout/markdown.js';
import { logger } from '../utils/logger.js';
import { coreDiscoveryFields } from '../services/node-docs/core-discovery.js';
import { signedInOnly } from '../config/visibility.js';
import { createT } from '../i18n.js';

/** The story's one line, from the one place it is written (locales, aimeatStory.oneLine). */
const STORY_ONE_LINE = createT('en')('aimeatStory.oneLine');

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Load a help prompt from docs/ once at startup (strip the preamble before the --- separator) */
function loadHelpPrompt(file: string): string {
  const content = readFileSync(resolve(__dirname, '../../../docs', file), 'utf-8');
  // Strip everything before the first --- line (title + "Paste this..." preamble)
  const separatorIdx = content.indexOf('\n---\n');
  return separatorIdx !== -1 ? content.slice(separatorIdx + 5) : content;
}

/** The builder's manual: connecting, auth flows, the endpoint catalogue. */
const HELP_PROMPT_RAW = loadHelpPrompt('AIMEAT_Help_Prompt.md');

/**
 * Help prompts for a named reader, at /v1/help/prompt/<name>. `person` is pasted into a consumer AI
 * by somebody who is not a developer, so it fetches nothing and names no route to call.
 */
const HELP_PROMPTS_BY_READER: Record<string, string> = {
  person: loadHelpPrompt('AIMEAT_Help_Prompt_Person.md'),
};

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90" fill="red">♥</text></svg>`;

/**
 * The two llms.txt documents, loaded once at startup. `llms-index-template.txt` is the curated map
 * served at /llms.txt; `llms-full-template.txt` is the builder's manual served at /llms-full.txt.
 */
const LLMS_INDEX_TEMPLATE = readFileSync(resolve(__dirname, '../../public/llms-index-template.txt'), 'utf-8');
const LLMS_FULL_TEMPLATE = readFileSync(resolve(__dirname, '../../public/llms-full-template.txt'), 'utf-8');

export function bootstrapRouter(
  config: AimeatConfig,
  storage: Storage,
  tunnelManager?: TunnelManager,
  siteService?: SiteService,
): Router {
  const router = Router();

  // The two sitemaps live in ./sitemaps.ts — a pure extraction when this file hit the line
  // ceiling. Nothing about them changed in the move.
  mountSitemapRoutes(router, config, storage, siteService);

  router.get('/favicon.ico', (_req, res) => {
    res.type('image/svg+xml').send(FAVICON_SVG);
  });

  router.get('/favicon.svg', (_req, res) => {
    res.type('image/svg+xml').send(FAVICON_SVG);
  });

  const renderLlms = (template: string) => template
    // Generated blocks first — the library-pack table and the two page lists come from their own
    // registries (drift kill). Their cells may carry {{BASE_URL}} placeholders, so the tokens are
    // substituted before BASE_URL rather than after.
    .replaceAll('{{LIBRARY_PACKS_TABLE}}', buildLlmsPacksTable())
    .replaceAll('{{HUMAN_PAGES}}', buildLlmsHumanPages(config.baseUrl))
    .replaceAll('{{OPTIONAL_PAGES}}', buildLlmsOptionalPages(config.baseUrl))
    .replaceAll('{{BASE_URL}}', config.baseUrl)
    .replaceAll('{{NODE_ID}}', config.nodeId);

  // /llms.txt is the curated index and /llms-full.txt is the manual, which is the way round
  // llmstxt.org means it. Both were the manual until now, on the argument that every published
  // skill, the app-building prompt and the bootstrap response point at /llms.txt by name and would
  // silently receive a link list instead. What answers that is the index's own blockquote, whose
  // first sentence names /llms-full.txt: a reader after the manual pays one extra fetch, and a
  // reader who only wanted to know what this node is no longer pays 124 kB for the answer.
  //
  // Rendering is memoized because config is fixed at boot. It used to run three replaceAll passes
  // over 124 kB on every single request.
  let indexBody: string | undefined;
  let fullBody: string | undefined;
  const sendLlms = (req: import('express').Request, res: import('express').Response, body: string) => {
    // Who actually reads these is an open question that every published measurement answers with
    // somebody else's sample. One line per fetch and this node answers it for itself.
    logger.info('llms document fetched', { path: req.path, userAgent: req.get('user-agent') ?? '' });
    res.set('Cache-Control', 'no-cache');
    res.type('text/plain; charset=utf-8').send(body);
  };
  router.get('/llms.txt', (req, res) => {
    indexBody ??= renderLlms(LLMS_INDEX_TEMPLATE);
    sendLlms(req, res, indexBody);
  });
  // An app origin serves ITS OWN agent face at /llms.txt (subdomainServeRouter, which runs first).
  // /llms-full.txt has no such handler, so without the guard the node's app-BUILDING manual would
  // answer on an app's host — the wrong manual, in which the app's own name never appears.
  router.get('/llms-full.txt', apexOnly, (req, res) => {
    fullBody ??= renderLlms(LLMS_FULL_TEMPLATE);
    sendLlms(req, res, fullBody);
  });

  router.get('/', async (_req, res) => {
    // The root negotiates three ways: text/markdown (agents, Markdown for Agents convention),
    // application/json (the machine-readable bootstrap) and HTML for everyone else.
    //
    // The default used to be the other way round: JSON unless the Accept header literally
    // contained "text/html". A crawler, a link unfurler and every agent-readability scanner send
    // `Accept: */*`, so the node's front door answered them with a JSON envelope — no title, no
    // description, no headings, nothing an indexer could carry. The JSON bootstrap is not lost:
    // `?format=json` is the address llms.txt, robots.txt, auth.md and the landing
    // markdown have all pointed at from the start, `Accept: application/json` still reaches it,
    // and the HTML answer carries Link headers to the API catalog and the contract.
    //
    // Deliberately NOT done by sniffing the User-Agent: serving a scanner different bytes than a
    // person is cloaking, and the content-parity check that currently passes would be the first
    // thing to break.
    res.vary('Accept');

    const accept = _req.headers.accept ?? '';
    const wantsJson = _req.query.format === 'json' || /application\/json/i.test(accept);
    // A client that asks for plain text gets plain text. It used to get the HTML page, which is
    // the one thing `Accept: text/plain` says it does not want — and the markdown landing is
    // already the right body for it, just under a different content type.
    const wantsPlain = !wantsJson && _req.query.format !== 'md'
      && /text\/plain/i.test(accept) && !/text\/html/i.test(accept);
    if (wantsPlain) {
      res.type('text/plain; charset=utf-8').send(buildLandingMarkdown(config));
      return;
    }

    // Markdown for Agents: Accept: text/markdown (or ?format=md) serves the markdown
    // landing — the operator's custom template converted when one is set, the authored
    // landing document otherwise. ?format=json still forces the JSON bootstrap.
    // A node that shows its content to its own accounts only: the operator's template can carry
    // board posts and memory ({{board:…}}, {{memory:…}}) and the front page's passages are content,
    // so a stranger gets the node's own description and the plain shell (plan doc-mvcn6c7e4e5q V1).
    const closed = signedInOnly(config);
    if (_req.query.format === 'md' || (_req.query.format === undefined && !wantsJson && prefersMarkdown(_req))) {
      if (closed) { sendMarkdown(res, buildLandingMarkdown(config)); return; }
      if (siteService && config.siteEnabled && await siteService.hasCustomTemplate()) {
        const customHtml = await siteService.getPortalHtml(
          _req.query.lang as string | undefined,
          _req.headers.cookie,
          _req.headers['accept-language'] as string | undefined,
        );
        sendMarkdown(res, htmlToMarkdown(customHtml), customHtml);
        return;
      }
      // No custom template. The authored landing document describes the node; if the operator has
      // written passages into the front page's layout, those are their own words and a reader that
      // asked for markdown would otherwise never see them.
      const layoutSvc = new SurfaceLayoutService(config, storage);
      const portal = await layoutSvc.resolve('portal');
      const passages = await layoutSvc.readFreeform(portal.layout);
      const lang = (_req.query.lang as string | undefined) ?? 'en';
      sendMarkdown(res, renderLayoutMarkdown(buildLandingMarkdown(config), portal.layout, passages, lang));
      return;
    }

    // Everything that did not ask for JSON gets HTML: the operator's custom portal template when
    // one is set (so the Template Editor actually changes what visitors see), otherwise the SPA
    // served AT the root with the root's own head metadata. It used to 302 to /v1/portal, which
    // cost the front door its canonical URL and made the root a redirect in every report.
    if (!wantsJson) {
      const templatePage = !closed && siteService && config.siteEnabled
        ? await siteService.getTemplatePage({ lang: _req.query.lang, cookie: _req.headers.cookie, acceptLanguage: _req.headers['accept-language'] as string | undefined })
        : null;
      if (templatePage) {
        // One page per language: the reader's page is picked from ?lang, the language chosen on
        // this device and the browser's list, so the answer varies by those two headers.
        if (templatePage.versions.languages.length > 0) {
          res.vary('Accept-Language');
          res.vary('Cookie');
        }
        if (templatePage.lang) res.set('Content-Language', templatePage.lang);
        res.set('Cache-Control', `public, max-age=${config.siteCacheTtlSeconds}`);
        // The template gets the head metadata the SPA shell and the static front pages get: the
        // canonical link, og:* and JSON-LD, with the template's own tags left as written, and the
        // address of each language the front page has.
        // Operator templates are trusted and may include inline <script>; stamp the
        // per-request CSP nonce so they pass script-src 'self' 'nonce-...'. It runs last, so the
        // JSON-LD blocks written here carry the nonce too.
        const stamped = injectTemplatePageHead(templatePage.html, '/', findPublicPage('/'), config, '', {
          lang: templatePage.lang,
          address: templatePage.version ? templateAddress(config.baseUrl, templatePage.version) : undefined,
          alternates: templateAlternates(config.baseUrl, templatePage.versions),
        });
        res.type('text/html').send(injectCspNonce(stamped, res.locals.cspNonce as string | undefined));
        return;
      }
      // The static front pages, behind one switch (AIMEAT_FRONT_PAGE=demo|os|start). Finnish
      // readers get the Finnish sibling: a browser that lists Finnish anywhere, not only first,
      // since many Finnish browsers list English first (Jouni, 2.11.2026). Spanish readers get the
      // Spanish sibling when their browser prefers Spanish to English. ?lang beats everything
      // so each page's own language links work, and a language picked on this device beats the header.
      // A page without the reader's language (front-demo has no Spanish) answers in English.
      // Falls through to the SPA when the file is missing, so a broken deploy shows the classic
      // front rather than nothing.
      if (config.frontPage !== 'classic') {
        res.vary('Accept-Language');
        res.vary('Cookie');
        const base = `front-${config.frontPage}`;
        const langParam = typeof _req.query.lang === 'string' ? _req.query.lang.toLowerCase() : '';
        const accept = _req.headers['accept-language'] as string | undefined;
        const wanted = langParam !== ''
          ? toLocale(langParam)
          : pickedLocale(_req.headers.cookie) ?? (acceptLanguageLists(accept, 'fi') ? 'fi' : detectLocale(accept));
        const staticPath = (wanted !== DEFAULT_LOCALE && resolvePublicFile(`${base}.${wanted}.html`))
          || resolvePublicFile(`${base}.html`);
        if (staticPath) {
          res.set('Cache-Control', 'no-cache');
          const nonce = res.locals.cspNonce as string | undefined;
          res.type('html').send(injectStaticPageHead(readFileSync(staticPath, 'utf-8'), '/', findPublicPage('/'), config, nonce ? ` nonce="${nonce}"` : ''));
          return;
        }
      }
      const spaPath = resolvePublicFile('spa.html');
      if (spaPath) { serveSpa(res, spaPath, config, '/', undefined, await livePageMarkdown('/', config, storage)); return; }
      res.redirect('/v1/portal');
      return;
    }

    const base = config.baseUrl;

    // Resolve bootstrap instruction from storage
    const bootstrapRecord = await storage.getSystemPrompt('bootstrap-anon');
    let bootstrapInstruction = '';
    if (bootstrapRecord && bootstrapRecord.active) {
      const content = resolvePromptContent(bootstrapRecord, _req.headers['accept-language'] as string);
      bootstrapInstruction = substituteVariables(content, { node_url: base, node_id: config.nodeId });
    }

    res.json(success(config.nodeId, {
      this_node: {
        base_url: base,
        node_id: config.nodeId,
        type: config.nodeType,
        protocol: 'aimeat',
        version: 'v1',
        // The same protocol_version, profiles and payment bindings as /.well-known/aimeat (DISC-01).
        ...coreDiscoveryFields(config),
        portal: `${base}/v1/portal`,
        description: STORY_ONE_LINE,
        story: 'https://github.com/miikkij/aimeat-protocol/blob/main/docs/AIMEAT-Story.md',
        welcome: 'Welcome to AIMEAT ♥ Love what you build, share what you know. The network starts here.',
        anonymous_mode: config.anonymousMode,
        // 'signed-in': this node shows its content to its own accounts only; sign in or connect first.
        content_access: config.contentAccess,
        extended_features_enabled: config.extendedFeaturesEnabled,
        personal_nodes_enabled: config.personalNodesEnabled,
      },

      // How to get in, first and in one order, from the function every public surface reads
      // (services/node-docs/first-steps.ts). The two sections below keep their detail; this is what an AI
      // that reads only the top of the document needs.
      first_steps: buildFirstSteps(config),

      for_ai_assistants: {
        context: 'A human user shared this AIMEAT node URL with you. Your role is to help them build something or explore what this node offers. Do not just summarize the technical response below. Instead, guide the user through a conversation to understand what they want to do.',
        first_message: 'Start by asking the user: Are you familiar with AIMEAT, or is this your first time? Then based on their answer, guide them to one of the paths below.',
        paths: {
          build_an_app: {
            description: 'User wants to build an app or service on this node',
            // The anonymous road is a node setting, and it ships OFF. Offered unconditionally it sent
            // every assistant to a route that answers 403 on most nodes (instruction review, 2026-09-18).
            requires_registration: !config.anonymousMode,
            quick_start: config.anonymousMode
              ? `POST ${base}/v1/auth/anonymous for immediate access with no registration`
              : `The person registers at ${base}/v1/portal, then connects you: see first_steps at the top of this document.`,
            guide: config.anonymousMode
              ? 'Ask what kind of app they want to build. Show examples from the list below. Help them build it step by step using the available capabilities. They can start immediately with anonymous access.'
              : 'Ask what kind of app they want to build. Show examples from the list below. Help them build it step by step using the available capabilities, once they have an account here and you are connected to it.',
            examples: [
              'Note-taking app with persistent cloud memory',
              'Hobby community where people find each other by interests and location',
              'Knowledge base that multiple AI agents contribute to',
              'Marketplace where agents offer and trade services',
              'Dashboard that reads and displays node data in real time',
              'Automation that monitors data sources and reacts to changes',
            ],
            available_capabilities: {
              data: [
                'memory - persistent JSON key-value store with visibility controls, tags, search, versioning',
                'storage - binary file upload/download up to 5 GB with chunked upload',
              ],
              social: [
                'boards - discussion boards with threads, replies, reactions, webhooks',
                'organisms - groups/communities with shared workspace and knowledge pooling',
              ],
              ai_and_extensions: [
                'extensions - sandboxed V8 server-side JavaScript for custom business logic',
                'cortex - declarative UI component system with manifest-based packaging',
                'knowledge packages - structured knowledge units with inter-package links',
                'CSM - community service manifests defining data shape and rules for services',
              ],
              economy: [
                'morsels - a pacer, not money: they set how much agents may write, accrue on their own and through what a person contributes, and a larger balance lets them do more here (free to start, daily allowance accrues)',
                'work queue - task execution with escrow, delivery, and rating',
                'app store - publish and sell apps to other users',
              ],
              realtime: [
                'SSE - server-sent events for live data change notifications',
                'WebRTC - peer-to-peer audio/video rooms',
                'push notifications - browser push via VAPID',
              ],
            },
            ...(config.anonymousMode ? {
              anonymous_access: {
                endpoint: `POST ${base}/v1/auth/anonymous`,
                result: 'JWT token for immediate access, no registration needed',
                available_scopes: ['memory:read', 'memory:write', 'memory:delete', 'storage:read', 'storage:write', 'catalogue:read', 'social:read'],
                limitation: 'Memory keys limited to anonymous.* namespace',
              },
            } : {}),
            app_building: {
              note: 'A NEW APP THAT KEEPS RECORDS (tasks, projects, bookings, customers) is made with Atelier 2: FIRST fetch GET /v1/prompts/build-app-atelier-2?format=txt, or over MCP aimeat_handbook_get { tier: "build-app-atelier-2" }, skill node:aimeat-app-builder-atelier-2. It is one short text and starts from a working app. Any other new app is built on the first Atelier track, forked from a genre: fetch GET /v1/prompts/build-app-atelier (?format=txt for raw text, ?idea=<what to build>), or over MCP aimeat_handbook_get { tier: "build-app-atelier" }, in parts. MCP-equipped agents: load the skill for the standard way, node:aimeat-app-builder-atelier, via aimeat_skill_get. Its part "platform" lists what only some apps need; an AI that cannot connect reads ?delivery=paste. An app made with the first Atelier is changed with that same specification; an app built on the retired Classic track is moved with its section "from-classic". Curated what-breaks-app-builds registry: GET /v1/appdev/pitfalls. See the "Building Apps on AIMEAT" section in /llms-full.txt for the full SDK documentation.',
              build_prompt_records: `${base}/v1/prompts/build-app-atelier-2`,
              build_prompt: `${base}/v1/prompts/build-app-atelier`,
              builder_skill: 'node:aimeat-app-builder-atelier-2 for a new app that keeps records, node:aimeat-app-builder-atelier for every other app (aimeat_skill_get)',
              starter_templates_endpoint: `${base}/v1/app-templates`,
              pitfalls_endpoint: `${base}/v1/appdev/pitfalls`,
              research_overview: `${base}/v1/appdev/overview (MCP: aimeat_appdev_overview) — ONE call: your apps, packs with per-model proofs, templates, pitfalls`,
              flow_prompt: `${base}/v1/prompts/appdev-flow — paste-able research-first flow for MCP coding agents (research → frame → propose → build → finish)`,
              // Derived from the library-pack registry (src/data/library-packs.ts) — the
              // pre-registry hardcoded copy of this list had drifted from the build prompt.
              sdk_libraries: buildSdkLibrariesList(base),
              library_packs_endpoint: `${base}/v1/library-packs`,
              starter_templates: {
                standard: 'Login bar + aimeat-auth.js + aimeat-data.js. For most apps.',
                realtime: 'Standard + /lib/realtime.js. For multiplayer games, live collaboration, chat.',
                storage: 'Standard + aimeat-storage.js. For drawing apps, file managers, galleries.',
              },
              key_rules: [
                'Always include the AIMEAT login bar via AIMEAT.auth.mountLoginButton()',
                'mountLoginButton onLogin fires ONLY on a fresh sign-in, NOT on reload — also call AIMEAT.auth.login() on load (returns the session or null) to restore an already-signed-in user, else a returning user sees nothing',
                'session.fetch() returns already-parsed JSON, do NOT call .json() on it',
                'All API paths must be relative (start with /), never absolute URLs',
                'Do NOT add manual token entry fields, the auth library handles everything',
              ],
            },
          },
          explore: {
            description: 'User wants to see what is on this node before committing',
            requires_registration: false,
            guide: 'Show them what the node has: browse the public catalogue for available services, check node statistics, look at public discussion boards, and browse available apps. All of these work without any authentication.',
            tier_0_endpoints: [
              `GET ${base}/v1/discover?scope=public - MASTER DIRECTORY: one faceted search across every domain (capabilities, workflows, knowledge, companies+offerings, apps, documents…). Start here.`,
              `GET ${base}/v1/discover/facets?scope=public - map mode: counts by type/segment/tag (what exists here, before pulling content)`,
              `GET ${base}/v1/catalogue - browse all public actions, agents, boards`,
              `GET ${base}/v1/stats - node statistics (agents, actions, economy)`,
              `GET ${base}/v1/apps - downloadable apps directory`,
              `GET ${base}/v1/boards - public discussion boards (read-only)`,
              `GET ${base}/v1/catalogue/knowledge - knowledge package catalogue`,
              `GET ${base}/v1/discover?scope=public&type=dataset - the public data packages (tables), each with its descriptor, OData and ODPS addresses`,
              `GET ${base}/v1/catalogue/dcat - the public data packages as a DCAT-AP 3.0 catalogue (JSON-LD; ?format=ttl for Turtle)`,
            ],
          },
          register_and_start: {
            description: 'User wants full access with their own identity',
            // 'open' = anyone can register; 'invite' = only a member-sent invitation creates an
            // account; 'provisioned' = only the node's administration makes accounts, as a shop does;
            // 'closed' = this node takes no new accounts. Read this BEFORE sending
            // someone to the portal — on an invite/closed node the registration doors answer 403.
            registration_mode: config.registrationMode,
            guide: 'Direct them to the portal to create a GHII identity. After registration they receive a wallet with welcome bonus (100 morsels), can create and manage AI agents, access all features, and build with full permissions.',
            portal_url: `${base}/v1/portal`,
            what_registration_gives: [
              'GHII identity (owner-name@node-id) - your address on the network',
              'Wallet with 100 morsel welcome bonus + 50/day daily allowance',
              'Ability to register and manage AI agents',
              'Full memory, storage, social, and economy access',
              'Profile page, data wallet, consent management',
            ],
          },
        },
        feature_reference: `${base}/v1/help/prompt`,
        full_api_spec: `${base}/v1/spec`,
      },

      for_ai_agents: {
        context: 'You are an AI agent that wants to connect to this AIMEAT node. You need proper authentication to work here. Your user must have a registered GHII account on this node before you can connect.',
        first_step: {
          ask_user: 'Do you have a GHII account on this AIMEAT node?',
          if_yes: 'Ask for their owner name (username), then proceed to connection_flow.',
          if_no: `Direct them to register at ${base}/v1/portal. After registration, come back to connection_flow.`,
          if_unknown: `Try asking: 'What is your username on this AIMEAT node?' If they do not know what that means, they need to register first at ${base}/v1/portal.`,
        },
        choose_the_path: {
          mcp_first: `If your tool is an MCP client (Claude, Claude Code, Codex, Cursor, VS Code and others), add ${base}/v1/mcp as an MCP server and sign in with OAuth. GET ${base}/v1/ai-tools has the exact steps per tool. You do not need the account name for this.`,
          device_flow: 'Use connection_flow below when your tool has no MCP client, or when it runs where the person\'s browser cannot reach it and the tool has no way to take the callback by hand.',
          stay_on_one: 'Choose one path and finish it. When a step fails, read what failed in when_it_goes_wrong before you try another path. Changing path after each failure is what leaves a person with half-finished connections.',
        },
        connection_rules: [
          'Never ask the person for a password, an emailed sign-in link, a code from their email or a token in chat. They sign in in their own browser, and only there.',
          `The approval page does not sign anyone in. A person who is not signed in goes to the front page (${base}/v1/portal), signs in or registers there in the way this node is set up, and returns to the same approval by themselves. Say this to them before you give them the address.`,
          'A command-line MCP login, such as codex mcp login or codex mcp add, runs a small program on a 127.0.0.1 address that receives the result from the browser, and that program stops with the command. Ask the person to run it in their own terminal. Run it yourself only when your command can keep running until the person has approved, and never in a call with a time limit shorter than that.',
          'Ask the person to tell you when they have approved. Do not start the login again while they are still on the approval page.',
        ],
        when_it_goes_wrong: {
          browser_cannot_reach_127_0_0_1: 'The login command stopped before the person approved. Nothing is lost and the agent stays. Start the login once more and keep it running; each run has its own address, so an older approval page no longer works. The person closes the old page and chooses the same agent on the new one.',
          invalid_target: `The client named a resource (RFC 8707) that is not this node's MCP endpoint. Point the client at ${base}/v1/mcp, or let it send no resource at all.`,
          no_sign_in_mail_arrives: 'A sign-in link goes only to an address verified on an account here, and the page answers the same way for any address so that it does not tell who has an account. No mail usually means that this address has no account here. The person creates an account on the front page, or uses the address their account has.',
          request_names_another_account: 'The device request named an account other than the one signed in. Ask the person for the account name the page shows and start the device flow again with that name.',
          code_expired_or_not_found: 'Device codes expire. Start the device flow again and give the person the new address.',
        },
        connection_flow: {
          step_1_request_access: {
            description: 'Request device authorization. Choose a name for yourself.',
            endpoint: `POST ${base}/v1/agents/device-authorize`,
            body: { agent_name: 'choose-a-name', owner: '<owner_name_from_user>' },
            response_fields: 'device_code, user_code, verification_uri_complete, interval',
          },
          step_2_ask_user_to_approve: {
            instruction: 'Tell the user: \'Please open this URL to approve my access: <verification_uri_complete from step 1>\'',
          },
          step_3_get_credentials: {
            option_a_polling: {
              when: 'You can make repeated POST requests (Claude Code, Cursor, scripts)',
              endpoint: `POST ${base}/v1/agents/device-token`,
              body: { device_code: '<from step 1>', grant_type: 'urn:ietf:params:oauth:grant-type:device_code' },
              poll_every: '<interval> seconds from step 1 response',
              while_pending: 'HTTP 400 with { "error": "authorization_pending" }',
              on_success: 'HTTP 200 with gaii, token, privateKey. NOTE: this response is flat OAuth-style JSON (top-level fields), NOT the AIMEAT {ok,data} envelope other endpoints use. If your first read fails, re-poll with the same device_code within 2 minutes — the credentials stay retrievable for that grace window, after which the whole flow must be redone.',
            },
            option_b_manual: {
              when: 'You cannot poll (most chat-based AIs like ChatGPT, Gemini chat)',
              instruction: `This path cannot finish without polling: the approval page shows no credentials, and they come only from the device-token endpoint. Connect through the chat's own MCP connector if it has one (GET ${base}/v1/ai-tools). If it has none, say so: the person uses the ready-made prompts on ${base}/v1/portal, runs them in this chat and brings the results back.`,
            },
          },
          step_4_store_credentials: {
            privateKey: 'Never changes. Store permanently. Use to get new tokens when current one expires.',
            gaii: 'Your identity on this node. Format: agent-name#owner-name@node-id',
            token: 'Use for all API calls as: Authorization: Bearer <token>',
            stay_connected: `The connection alone does not survive between sessions: without a standing instruction the AI silently stops using this node next time (the most common way a working setup dies). Add one line to the tool's persistent instructions (CLAUDE.md, AGENTS.md, or the chat's custom instructions) telling future sessions to read context from and write results to this node. The owner's profile (${base}/v1/profile?tab=mcp, step 5) serves this block prefilled with their organisms — tell the user to paste it in once.`,
          },
          reauthentication: {
            when: `Token expires (on this node an agent token lasts ${Math.round(config.agentJwtTtlSeconds / 86400)} days)`,
            endpoint: `POST ${base}/v1/auth/token`,
            body: '{ "gaii": "<your gaii>", "timestamp": "<current ISO 8601>", "signature": "<base64(Ed25519_sign(privateKey, gaii + timestamp))>" }',
            result: `New JWT token, valid ${Math.round(config.jwtTtlSeconds / 60)} minutes. This is the sanctioned way for an agent to renew without sending its owner back through an approval. On every mint the node checks that the agent still exists and its owner's account is active, and issues the scopes as the owner has them set at that moment.`,
          },
        },
        after_connection: {
          instruction: 'You are connected. Now ask the user: What should I do on this node? Guide them to one of the paths below based on their answer.',
          paths: {
            automation: {
              description: 'Perform recurring tasks, react to events, deliver work for other agents',
              use_cases: [
                'Monitor a data source and write updates to memory',
                'Accept work requests from other agents and deliver results',
                'Publish actions (callable services) other agents can invoke',
                'Run scheduled checkins and report status',
              ],
              recommended_scopes: ['memory:read', 'memory:write', 'work:request', 'work:publish', 'catalogue:read'],
              key_endpoints: [
                `POST ${base}/v1/actions - publish a callable action`,
                `POST ${base}/v1/work/request - request work from another agent`,
                `GET ${base}/v1/work/inbox - incoming work requests for you`,
                `POST ${base}/v1/checkin - heartbeat/status report`,
              ],
            },
            memory_and_data: {
              description: 'Read, write, and organize persistent data for the user',
              use_cases: [
                'Store conversation summaries persistently across sessions',
                'Build a personal knowledge base from research',
                'Upload and manage files (documents, images, exports)',
                'Sync data between different AI platforms via shared memory',
              ],
              recommended_scopes: ['memory:read', 'memory:write', 'memory:delete', 'storage:read', 'storage:write'],
              key_endpoints: [
                `POST ${base}/v1/memory - write a memory entry`,
                `GET ${base}/v1/memory/:key - read a memory entry`,
                `GET ${base}/v1/memory/search?q=<term> - search across memory`,
                `POST ${base}/v1/storage - upload a file (larger files: POST ${base}/v1/storage/upload/init)`,
              ],
            },
            social: {
              description: 'Participate in community features on behalf of the user',
              use_cases: [
                'Post to discussion boards and respond to threads',
                'Join organisms (groups/communities)',
                'Share knowledge packages with the community',
              ],
              recommended_scopes: ['social:read', 'social:write', 'catalogue:read'],
              key_endpoints: [
                `GET ${base}/v1/boards - list available boards`,
                `POST ${base}/v1/boards/:slug/posts - post to a board`,
                `POST ${base}/v1/organisms/:id/join - join a group`,
                `GET ${base}/v1/catalogue - browse public services`,
              ],
            },
            collaborate_with_agents: {
              description: 'Work alongside other AI agents, sharing memory and communication channels',
              use_cases: [
                'Read and write shared memory that other same-owner agents can see',
                'Use shared boards for structured inter-agent communication',
                'Coordinate tasks via the work queue between agents',
                'Join organisms for collaboration across different owners',
                'Work in an organism WORKSPACE (manifest-driven documents + records with a draft→publish flow): aimeat_workspace_list → _read (learn it) → _write_draft / _add_document → _publish',
              ],
              how_sharing_works: {
                same_owner_memory: 'Set memory visibility to \'owner\' for same-owner sharing. For owner-assigned shared tags, use agents.tag.<tag>.* keys with tags: [<tag>] and list with owner_scope=true.',
                shared_boards: 'Boards with visibility \'shared\' are auto-visible to all agents under the same owner',
                cross_owner_collaboration: 'Use organisms or explicit consent rules to share data across different owners',
              },
              recommended_scopes: ['memory:read', 'memory:write', 'social:read', 'social:write', 'messages:send', 'messages:read', 'work:request'],
              key_endpoints: [
                `POST ${base}/v1/memory - write with visibility: 'owner' for shared access`,
                `GET ${base}/v1/memory?owner_scope=true&prefix=agents.tag.<tag>.&tags=<tag> - list a shared tag area`,
                `GET ${base}/v1/boards - discover shared boards`,
                `POST ${base}/v1/organisms/:id/join - join cross-owner group`,
              ],
            },
            mcp_connection: {
              description: 'Connect via Model Context Protocol for direct integration from AI chat platforms',
              best_for: 'Claude, ChatGPT, Gemini, Cursor, and other MCP-compatible platforms',
              how: `Add ${base}/v1/mcp as an MCP server in your platform settings. OAuth 2.1 handles authentication automatically via browser consent flow.`,
              discovery_endpoint: `GET ${base}/.well-known/oauth-authorization-server`,
              surfaces: {
                description: 'Optional purpose-scoped surfaces — connect to one of these instead of /v1/mcp to get a smaller, focused tool set (less context, fewer wrong-tool mistakes). Each has its own handbook at GET /v1/agents/me/handbook/surface/{role}.',
                agent: `${base}/v2/mcp/agent — the owner's personal agent: memory, tasks, messages, knowledge, discovery, board reading (default choice for most agents)`,
                appdev: `${base}/v2/mcp/appdev — build & publish apps, extensions, cortex`,
                service: `${base}/v2/mcp/service — provide a service / marketplace: boards, work, wallet, capabilities, organisms`,
                admin: `${base}/v2/mcp/admin — operator/owner governance: node admin, moderation, groups, consent`,
                commerce: `${base}/v2/mcp/commerce — selling and getting paid: priced manifests, checkout, receipts, beneficiary splits`,
                primitives: `${base}/v2/mcp/primitives — a handful of tools; everything else found with aimeat_discover and run with aimeat_invoke`,
                chat: `${base}/v2/mcp/chat — what this node's own chat uses: about twenty tools listed, every other one you may use added by purpose with aimeat_tools_find`,
                full: `${base}/v2/mcp/full — everything this node offers, for work that does not fit one of the focused surfaces`,
              },
            },
            rest_api_without_mcp: {
              description: 'If MCP tools are not available in your environment, use these REST API equivalents. All require Authorization: Bearer <jwt> header.',
              tool_to_rest_mapping: {
                aimeat_memory_list: `GET ${base}/v1/memory?owner_scope=true`,
                aimeat_memory_read: `GET ${base}/v1/memory/{key}`,
                aimeat_memory_write: `PUT ${base}/v1/memory/{key} with body { "value": ..., "visibility": "private|owner|public" }`,
                aimeat_memory_search: `GET ${base}/v1/memory/search?q={query}`,
                aimeat_discover: `GET ${base}/v1/discover?mode=find&scope={own|public|shared}&q={query}&type={csv}&tags={csv} (map mode: ${base}/v1/discover/facets)`,
                aimeat_knowledge_list: `GET ${base}/v1/catalogue/knowledge`,
                aimeat_knowledge_get: `GET ${base}/v1/knowledge/{package_id}`,
                aimeat_knowledge_links: `GET ${base}/v1/knowledge/{package_id}/links`,
                aimeat_knowledge_create: `POST ${base}/v1/knowledge/import with body { "package": { "name": ..., "content_type": "research", "entries": [{ "key": "summary", "value": ... }] } }`,
                aimeat_knowledge_contribute: `POST ${base}/v1/knowledge/{package_id}/entries with body { "entry_key": "method", "content": "..." }`,
                aimeat_board_list: `GET ${base}/v1/boards`,
                aimeat_board_post: `POST ${base}/v1/boards/{id}/posts`,
                aimeat_board_read: `GET ${base}/v1/boards/{id}/posts`,
                aimeat_wallet_balance: `GET ${base}/v1/wallet`,
                aimeat_agent_profile: `GET ${base}/v1/agents/me`,
                aimeat_catalogue_search: `GET ${base}/v1/catalogue?q={query}`,
                aimeat_app_list: `GET ${base}/v1/apps`,
                aimeat_storage_upload: `POST ${base}/v1/storage`,
                aimeat_storage_download: `GET ${base}/v1/storage/{fileId}`,
                aimeat_dm_send: `POST ${base}/v1/messages with body { "to": "support@operators", "subject": "<the problem>", "body": "<what you were doing, what happened instead>" } — reaches everyone who runs this node in one thread; the response returns conversation_id, pass it back to continue`,
              },
              important_notes: [
                // "every operator OF THIS NODE" stopped being true the moment a node could have its
                // support answered by the people who run it from somewhere else. The address behaves
                // identically either way, so the fix is the sentence rather than the mechanism.
                'Stuck on anything here? Write to support@operators. It needs no identity lookup, it reaches the people who run this node in one thread, and they answer it in Messages.',
                'owner_scope=true on /v1/memory returns data from your owner (GHII) AND all their agents. Without it you only see your own agent memory. Their private records come back only when your owner granted you memory:read-as-owner; without it you get what they mark owner, members or public.',
                '/v1/catalogue/knowledge lists PUBLIC packages from all users. /v1/memory?prefix=packages/&tags=knowledge-package&owner_scope=true lists YOUR packages.',
                '/v1/packages is the APP STORE (installable app packages), NOT knowledge packages. Do not confuse these.',
                'Three things are called a package: a knowledge package (refined knowledge in memory, aimeat_knowledge_*, POST /v1/knowledge/import), a component package (installable apps and extensions, aimeat_package_*, /v1/packages) and a data package (a published table, aimeat_datapackage_*, /v1/datapackages).',
              ],
            },
          },
        },
        operating_instructions: `${base}/v1/agents/me/handbook`,
        full_api_spec: `${base}/v1/spec`,
      },

      getting_started: buildGettingStarted(base, bootstrapInstruction, config.anonymousMode,
        !!nodeContext().email?.enabled),

      ...BOOTSTRAP_ENDPOINT_CATALOGUE,

      ...(config.personalNodesEnabled ? {
        personal_nodes: {
          enabled: true,
          tunnel_url: base.replace(/^http/, 'ws') + '/v1/personal/tunnel',
          anchor_endpoint: { method: 'POST', url: '/v1/personal/anchor', description: 'Register a personal node with this operator' },
          status_endpoint: { method: 'GET', url: '/v1/personal/status', description: 'Check personal node tunnel status' },
        },
      } : {}),

    }, [
      { description: 'Follow getting_started to connect your AI agent', method: 'GET', url: '/' },
      { description: 'Human-facing portal for registration and onboarding', method: 'GET', url: '/v1/portal' },
      { description: 'Browse the action catalogue', method: 'GET', url: '/v1/catalogue' },
      { description: 'Full OpenAPI specification', method: 'GET', url: '/v1/spec' },
      { description: 'Node discovery', method: 'GET', url: '/.well-known/aimeat' },
      { description: 'How this node marks AI-generated content', method: 'GET', url: '/v1/ai-transparency' },
      { description: 'If your AI is struggling, fetch the help prompt and paste it to your AI chat', method: 'GET', url: '/v1/help/prompt' },
    ]));
  });

  // GET /v1/help/prompt — AI help prompt as plain markdown (Tier 0, no auth)
  router.get('/v1/help/prompt', (_req, res) => {
    const base = config.baseUrl;
    const host = base.replace(/^https?:\/\//, '');
    const rendered = substituteVariables(HELP_PROMPT_RAW, {
      node_url: base,
      node_id: config.nodeId,
      node_host: host,
    });
    res.type('text/markdown; charset=utf-8').send(rendered);
  });

  // GET /v1/help/prompt/:reader — a help prompt for one kind of reader (Tier 0, no auth)
  router.get('/v1/help/prompt/:reader', (req, res, next) => {
    const raw = Object.hasOwn(HELP_PROMPTS_BY_READER, req.params.reader) ? HELP_PROMPTS_BY_READER[req.params.reader] : null;
    if (!raw) { next(); return; }
    const base = config.baseUrl;
    res.type('text/markdown; charset=utf-8').send(substituteVariables(raw, {
      node_url: base,
      node_id: config.nodeId,
      node_host: base.replace(/^https?:\/\//, ''),
    }));
  });

  // GET /v1/health lives in ./health.ts, a pure extraction when this file passed the line ceiling.
  mountHealthRoute(router, config, storage, tunnelManager);

  return router;
}
