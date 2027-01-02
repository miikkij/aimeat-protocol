/**
 * @file portal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Portal router — serves the SPA shell, platform prompt generation,
 *   cookie consent JS, and backward-compatible URL routes for static HTML pages.
 * @structure
 *   - PLATFORMS array — known AI platforms with tier/variant metadata
 *   - portalRouter() — Express router factory
 *     - GET /v1/portal — SPA shell
 *     - GET /v1/portal/platforms — JSON platform list
 *     - GET /v1/portal/prompt/:platformId — generate prompt for a platform
 *     - GET /v1/portal/cookie-consent.js — standalone cookie consent snippet
 *     - SPA routes — /v1/profile, /v1/app-store, etc.
 * @usage import { portalRouter } from '../routes/portal.js';
 * @version-history
 *   2027-01-02 — Cursor is named Grok Build (Cursor), its name since 2026-11-30.
 *   2027-01-02 — GET /v1/build answers in the response envelope: the software version is `data.version`, and
 *     `version` is the envelope's. The other fields stay beside it for one release. An unknown platform's
 *     404 is the envelope too (Core 2027-01, HTTP-01).
 *   2027-01-02 — GET /v1/portal/prompt/:platformId takes its two counts from services/node/standing-counts.ts,
 *     which keeps them for up to 30 seconds, and reads neither table on every request.
 *   2026-12-27 — A prompt's counts leave out what the node withholds (consumer accounts phase 5).
 *   2026-12-26 — The head of an app's feedback page names only an app that anyone may open (security review
 *     portion 64, F-a756387565).
 *   2026-12-26 — /v1/extension-allow joins the SPA routes (data/spa-page-paths.ts): a person allows an
 *     extension to keep and read data of theirs (views/extension-allow.js).
 *   2026-12-26 — The feedback page's head names an app only its owner opens by its address alone.
 *   2026-12-23 — The privacy, terms and connect pages escape every plain value they fill in, and only
 *     the page's own scripts and styles get the nonce (security review portion 45, F-721dffe9dc).
 *   2026-12-23 — A language copy of privacy, terms and connect keeps its own title and description;
 *     it was served as "AIMEAT" with the English text.
 *   2026-12-17 — The privacy pages fill in the usage watch's state, retention and address precision
 *     (services/usage-watch/privacy-words.ts).
 *   2026-12-16 — GET /v1/use-with-ai/:owner/:filename names an app opened to signed-in people or to one
 *     organism by its address alone and is not indexed (decision 2026-12-17, the listing follows the
 *     app's audience).
 *   2026-12-12 — GET /v1/feedback/:owner/:filename: an app's feedback page (views/app-feedback.js), never indexed.
 *   2026-12-11 — /v1/echat writes the node's chat mode ("anonymous" or "signed-in") into the page's
 *     aimeat-echat-mode meta tag, by the rule the echat upgrade applies.
 *   2026-11-22 — /v1/app-store answers every caller as before 2026-11-21 again (one head, the
 *     content-access gate first); the SPA moves a person on (spa.html CLIENT_REDIRECTS).
 *   2026-11-21 — A person's browser opening /v1/app-store goes to /v1/appcat?view=community (302); a
 *     crawler, an AI and a script keep the server-written page.
 *   2026-11-21 — GET /v1/build answers `seeds` (settled or pending): whether this process's boot seeders have all finished.
 *   2026-11-09 — The Link header of /v1/portal and of a page's markdown: the canonical address comes from canonicalPageUrl (data/public-pages.ts): the main node's for a page this node repeats (seo.primary_node_url, TARGET-094).
 *   2026-11-04 — GET /v1/build answers the process stamp (PROCESS_BUILD_ID) as before; the pages' stamp names the code (codebase analysis 2026-11-03, item A7).
 *   2026-11-01 — /v1/dataset/:owner/:name answers 404 (same page body) when no public package is
 *     there, not 200 with noindex (WP10e C1).
 *   2026-11-02 — On a node the store sold, a browser asking for /v1/connect (any language) is sent to
 *     /v1/profile?tab=mcp, the buyer's own connect guide; an AI asking for markdown still gets the page.
 *   2026-11-01 — /v1/dataset/:owner/:name, the public dataset page, with the package's schema.org
 *     Dataset in the head (WP9b).
 *   2026-11-01 — The operator's place on the privacy and terms pages comes from
 *     services/operator-place.ts: a private person's pages give the email only and print no postal
 *     address; the country is in the page's language; {{operatorAddress}} is gone (Jouni, 11.39).
 *   2026-11-01 — /v1/privacy, /v1/terms and /v1/connect with `?lang=<a language the node ships>` go to
 *     that language's own path (302); the English page was served (crew45 check).
 *   2026-10-31 — The privacy page's {{aiRegionNotice}}: where the node's OpenRouter key has a request
 *     processed (services/ai/privacy-ai-region.ts).
 *   2026-10-22 — /v1/eco-capability-allow joins the SPA routes: the owner allows another account's
 *     capability to run one action of their outside app (views/eco-capability-allow.js,
 *     services/ecosystem/eco-capability-approvals.ts).
 *   2026-10-18 — /v1/app-open joins the SPA routes: the page that opens an app, a welcome page or a company front page needing a sign-in.
 *   2026-10-18 — /v1/portfolio/:username gives a page that is not open to anyone the generic head (V3.10).
 *   2026-10-11 — GET /v1/build also says which commit runs, when the process started and whether
 *     the build is behind its source (utils/build-stamp.ts runningBuild).
 *   2026-10-11 — The page for a policy that cannot be shown yet moved to portal-policy-not-set.ts
 *     and sends the operator to the Config page (it said to set environment variables and restart).
 *   2026-10-11 — The privacy page's {{ownerAnalyticsNotice}}: the paragraph about account holders'
 *     own analytics, written only while one of them uses Clarity or Google Analytics.
 *   2026-10-21 — /v1/secret-allow joins the SPA routes: the owner allows an extension to send one of
 *     their secrets to one address (views/secret-allow.js, services/secret-approvals.ts).
 *   2026-10-17 — /v1/allow joins the SPA routes: the owner allows what their agent asked for with one
 *     press (views/agent-allow.js, services/permission-ask.ts).
 *   2026-10-09 — /v1/oauth-round joins the SPA routes: the owner confirms a sign-in round an agent
 *     started (secrets audit 2026-10-09, chapter 2).
 *   v1.0.0 — 2026-03-03 — Initial portal with SSR removal
 *   v1.1.0 — 2026-03-04 — Static HTML URL routing, SPA shell serving
 *   v1.2.0 — 2026-03-14 — Prompt fallback to factory seeds when storage not yet seeded
 *   v1.2.1 — 2026-03-14 — Marketplace route renamed to app-store
 *   v1.3.0 -- 2026-05-29 -- Add /v1/privacy (en) and /v1/privacy/fi (fi) routes serving
 *     static privacy policy pages for Connectors Directory submission compliance.
 *   v1.4.0 -- 2026-05-29 -- Add /v1/connect (en) and /v1/connect/fi (fi) routes serving
 *     the MCP attach page (one-click setup + 4 example prompts + technical details).
 *   v1.5.0 -- 2026-05-29 -- Privacy pages now template-substitute AIMEAT_OPERATOR_*
 *     env vars and fail-loud (503) if required fields are missing. Lets self-hosters
 *     identify themselves as the GDPR controller without forking the HTML.
 *   v1.6.0 -- 2026-05-29 -- Add /v1/terms (en) and /v1/terms/fi (fi) routes serving
 *     the Terms of Service page. Same template substitution + fail-loud guard as
 *     privacy pages (since the ToS identifies the operator as a party to the agreement,
 *     missing operator config blocks it the same way).
 *   v1.7.0 — 2026-06-11 — Add /v1/start SPA route (diagnosis/onboarding page) and a
 *     /start → /v1/start redirect that preserves the ?from= entrance slug used in
 *     LinkedIn posts.
 *   v1.8.0 — 2026-06-20 — Add /v1/app-grant SPA route (H-2 consent page) and inject
 *     window.__APP_ORIGIN_ENABLED into the SPA shell so launchers open apps top-level when
 *     the app origin is provisioned.
 *   v1.10.0 — 2026-07-28 — Platform registry refresh: Claude Code moves from the `api` path to
 *     `mcp` (it is a native MCP client; the old routing greyed out its MCP tab and served an
 *     obsolete owner-key prompt), Gemini CLI added as an MCP variant, and Cursor, Codex CLI,
 *     Windsurf and OpenHands added as MCP platforms. New note keys: cliOneLiner, mcpSettings,
 *     consumerAppNoMcp, chatgptDevMode.
 *   v1.9.0 — 2026-07-14 — Markdown for Agents: /v1/portal and the static info pages
 *     (privacy/terms/connect) negotiate Accept: text/markdown — the portal serves the
 *     authored landing markdown, static pages an HTML→markdown conversion; Vary: Accept.
 *     Authenticated SPA app routes stay HTML-only by design.
 *   v1.11.0 — 2026-08-01 — Add /v1/transparency, the public human page for TARGET-058: what this
 *     node marks, what it cannot do, who operates and supervises it. Distinct from the JSON
 *     statement at /v1/ai-transparency, which is mounted ahead of this router.
 *   v1.13.0 — 2026-08-16 — /v1/chat serves the SPA, so the page survives a refresh.
 *   v1.12.0 — 2026-08-12 — The privacy/terms/connect language routes are generated from LOCALES
 *     rather than written out per language, and a page with no file in the language asked for is
 *     served in English instead of 404. Spanish added.
 *   v1.14.0 — 2026-08-29 — Two placeholders for the privacy page's cookie section,
 *     refreshIdleDays and refreshAbsoluteDays. The section described the sign-in cookie as lasting
 *     "the duration of your browser session" while it actually rotates and lives up to 90 days, and
 *     the numbers are operator-tunable, so stating them needed the node's own values rather than a
 *     literal in the HTML.
 *   v1.15.0 — 2026-08-30 — /v1/design-book was added as an SPA gallery and removed the same
 *     evening: the Design Book's browsing surface is the design-book app on the node, and a
 *     second door to the same shelf was a duplicate. The per-part preview stayed, in
 *     routes/designbook.ts, for that app to embed.
 *   v1.16.0 — 2026-09-23 — /v1/design-lab/frame serves the SPA: the design lab's preview page,
 *     one interface part in a frame of the admin's library view.
 *   v1.17.0 — 2026-09-24 — The SPA routes hand serveSpa their live page body (services/
 *     page-body-live.ts): the apps, the change log, the members and the help questions in the HTML
 *     as sent, for Bing.
 *   v1.18.0 — 2026-09-27 — /v1/appcat serves the SPA: the app catalogue on the component library,
 *     beside the old /app-catalog.html, which stays as it is.
 *   v1.19.0 — 2026-10-09 — /v1/use-with-ai/:owner/:filename serves the SPA with a head built for the
 *     app: the guide the served app's "Use with your AI" mark links to.
 *   v1.20.0 — 2026-10-29 — /v1/appcat/structure serves the SPA: one app's structure and status, from
 *     the first moment of building (wish-sovelluksen-rakenne-ja-tila-sivu-luonnoksesta-asti-josta-voi).
 *   v1.21.0 — 2026-10-30 — The SPA page list moved to data/spa-page-paths.ts, which the content
 *     access gate reads too: three addresses here had never reached the gate, so on a signed-in-only
 *     node a link to them showed SIGN_IN_REQUIRED.
 */
import { Router, type RequestHandler } from 'express';
import { readFileSync } from 'node:fs';
import type { AimeatConfig } from '../config.js';
import { missingOperatorConfig, operatorTypeLabel } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { besideEnvelope } from '../middleware/flat-answer.js';
import { requireAuth } from '../auth/middleware.js';
import { substituteVariables, resolvePromptContent } from '../services/prompts/variables.js';
import { PROMPT_SEEDS } from '../services/prompt-defaults/prompt-defaults.js';
import { SPA_PAGE_PATHS } from '../data/spa-page-paths.js';
// i18n imports removed — SPA handles translations client-side
import { buildStandaloneSnippetJs } from '../middleware/cookie-consent.js';
import { getSoftwareVersion } from '../utils/version.js';
import { runningBuild } from '../utils/build-stamp.js';
import { injectAgentFooter } from '../utils/agent-footer.js';
import { canonicalPageUrl, findPublicPage } from '../data/public-pages.js';
import { renderPageMarkdown } from './markdown-mirrors.js';
import { injectPageHead, injectSiteHead, injectStaticPageHead } from '../utils/page-head.js';
import { mcpInstallLink } from '../services/mcp/install.js';
// Shell serving and public-file lookup live in the sibling; re-exported because bootstrap.ts and
// static-files.ts have imported them from here since before the split.
import { PROCESS_BUILD_ID, serveSpa, resolvePublicFile } from './portal-spa.js';
import { localAccountName } from '../utils/gaii.js';
import { escapeHtml } from '../utils/html-escape.js';
import { appHiddenFromPublicSurfaces } from '../services/app/ai-use.js';
import { appNeedsSignIn } from '../services/app-access/access.js';
import { resolvePublishedPortfolio } from './portfolio.js';
import { livePageMarkdown } from '../services/portfolio/body-live.js';
import { portfolioSeoIndexable, portfolioPage, type PortfolioSeoConfig } from '../services/portfolio/seo.js';
import { pageAccessOf } from '../services/page/access.js';
import { datasetPageOf } from '../services/datapackage/landing-page.js';
import { logger } from '../utils/logger.js';
export { serveSpa, resolvePublicFile } from './portal-spa.js';
import { LOCALES, type Locale } from '../i18n.js';
import { usageWatchPrivacyVars } from '../services/usage-watch/privacy-words.js';
import { prefersMarkdown, sendMarkdown, htmlToMarkdown, buildLandingMarkdown } from '../services/node-docs/markdown-negotiation.js';
import { tagsInUseOnNode } from '../services/visibility/visibility-settings.js';
import { ownerAnalyticsNotice } from '../services/visibility/privacy-notice.js';
import { aiRegionNotice } from '../services/ai/privacy-ai-region.js';
import { operatorPlaceVars } from '../services/operator/place.js';
import { renderPolicyNotSetPage } from './portal-policy-not-set.js';
import { bootSeedsState } from '../server-bootstrap/boot-seed-lock.js';
import { signedInOnly } from '../config/visibility.js';
import { standingCounts } from '../services/node/standing-counts.js';

/**
 * Returns a Record<placeholder, value> for the templated static pages
 * (`privacy*.html`, `connect*.html`). Placeholders are `{{var}}` tokens
 * inside the HTML. Locale picks the natural-language operator type label
 * ("a natural person" / "luonnollinen henkilö" / ...).
 *
 * Includes:
 *  - nodeName / nodeUrl / nodeId -- this node's identity
 *  - mcpUrl -- the public Streamable HTTP MCP endpoint
 *  - cursorInstallHref / vscodeInstallHref -- the whole one-click install links,
 *    built by services/mcp/install.ts so the connect page and the setup table
 *    cannot disagree about what a one-click install writes
 *  - claudeCodeConfigUrl / vscodeConfigUrl -- the downloadable config file
 *    (GET /v1/connect/mcp.json), for the clients with no install link
 *  - operator* -- privacy-page legal fields from `config.operator`
 *
 * Every value is plain text, which serveStaticPage escapes, but those named in HTML_TEMPLATE_VARS.
 */
function templateVars(config: AimeatConfig, locale: Locale): Record<string, string> {
  // Derive nodeName from baseUrl host (e.g. "https://aimeat.io" -> "aimeat.io").
  let nodeName = config.nodeId;
  // eslint-disable-next-line aimeat/no-silent-catch -- keep nodeId fallback
  try { nodeName = new URL(config.baseUrl).host; } catch { /* keep nodeId fallback */ }

  const mcpUrl = `${config.baseUrl}/v1/mcp`;
  // The whole install links, from the one place that knows each client's format. This page used to
  // build Cursor's base64 itself, which meant the connect page and the setup table could disagree
  // about what a one-click install writes.
  const cursorInstallHref = mcpInstallLink('cursor', mcpUrl) ?? '';
  const vscodeInstallHref = mcpInstallLink('vscode', mcpUrl) ?? '';

  return {
    nodeName,
    nodeUrl: config.baseUrl,
    nodeId: config.nodeId,
    // The usage watch, as it runs now: the privacy notice's section 10.1 states it from the settings,
    // so the page a person reads before signing up is never behind the switch (G1).
    ...usageWatchPrivacyVars(config, locale),
    mcpUrl,
    cursorInstallHref,
    vscodeInstallHref,
    claudeCodeConfigUrl: `${config.baseUrl}/v1/connect/mcp.json?client=claude-code`,
    vscodeConfigUrl: `${config.baseUrl}/v1/connect/mcp.json?client=vscode`,
    operatorName: config.operator.name,
    operatorTypeLabel: operatorTypeLabel(config.operator.type, locale),
    operatorBusinessId: config.operator.businessId,
    // Ready-made clause so a node with no business id renders nothing at all rather than a stray
    // separator: a natural person has no such number and must not appear to be missing one.
    operatorBusinessIdClause: config.operator.businessId
      ? { en: `, business ID ${config.operator.businessId}`,
          fi: `, Y-tunnus ${config.operator.businessId}`,
          es: `, identificación fiscal ${config.operator.businessId}` }[locale]
      : '',
    // The country in the page's language and the postal address, which a private person's pages
    // leave out: the email is their contact, never their home address (services/operator/place.ts).
    ...operatorPlaceVars(config.operator, locale),
    operatorEmail: config.operator.email,
    operatorSecurityEmail: config.operator.securityEmail || config.operator.email,
    hostingName: config.operator.hostingName,
    hostingUrl: config.operator.hostingUrl,
    hostingLocation: config.operator.hostingLocation,
    supervisoryName: config.operator.supervisoryName,
    supervisoryUrl: config.operator.supervisoryUrl,
    effectiveDate: config.operator.effectiveDate,
    // When the text was last EDITED, which is not when it takes EFFECT. Both labels used to read
    // effectiveDate, so an operator honouring the 30-day notice the documents themselves promise had
    // to choose which of the two lines would be false: a future effective date made "last updated"
    // point at a day that had not happened. Unset, it falls back to the effective date and nothing
    // changes for a node that publishes the same day it edits.
    lastUpdated: config.operator.policyUpdatedDate || config.operator.effectiveDate,
    policyVersion: config.operator.policyVersion,
    // The sign-in cookie's real lifetime, so the cookie section states THIS node's numbers rather
    // than the defaults. Both are operator-tunable, and a policy that hardcoded 30/90 would be
    // wrong on any node that shortened them.
    // Section 8's paragraph about account holders' own analytics: written only while one of them
    // uses Clarity or Google Analytics on the pages they publish (services/visibility/privacy-notice.ts).
    ownerAnalyticsNotice: ownerAnalyticsNotice(locale, nodeName, tagsInUseOnNode()),
    // Section 5.1's paragraph on where the node's AI key has a request processed: its OpenRouter
    // region, the fallback and whether a person may choose (services/ai/privacy-ai-region.ts).
    aiRegionNotice: aiRegionNotice(config, locale),
    refreshIdleDays: String(config.refreshIdleDays),
    refreshAbsoluteDays: String(config.refreshAbsoluteDays),
    // What this node tells the AI-training crawlers in robots.txt, as a whole sentence rather than
    // a flag: the privacy page has to state the operator's actual position, and the two nodes that
    // run this software with opposite settings must not read the same. Search and retrieval bots
    // are always allowed and are a different question, so they are not mentioned here.
    aiTrainingClause: config.aiTraining === 'allow'
      ? {
          en: 'This server allows third-party AI-training crawlers to read what you publish publicly, so public content may be used to train models this operator has no part in and cannot recall it from.',
          fi: 'Tämä palvelin sallii kolmansien osapuolten tekoälymallien koulutusrobottien lukea julkaisemasi julkisen sisällön, joten sitä voidaan käyttää mallien kouluttamiseen, joihin tällä ylläpitäjällä ei ole osuutta eikä keinoa poistaa sitä niistä.',
          es: 'Este servidor permite que los rastreadores de entrenamiento de IA de terceros lean lo que publicas en abierto, de modo que ese contenido puede usarse para entrenar modelos ajenos a este operador, sin que pueda retirarlo de ellos.',
        }[locale]
      : {
          en: 'This server refuses the third-party AI-training crawlers in robots.txt, which is a stated preference rather than an enforceable control: it keeps your public content out of what those models learn unaided, and it cannot stop somebody who ignores the file.',
          fi: 'Tämä palvelin kieltää kolmansien osapuolten tekoälymallien koulutusrobotit robots.txt-tiedostossa. Kyse on ilmaistusta tahdosta eikä teknisestä esteestä: se pitää julkisen sisältösi poissa siitä mitä nuo mallit oppivat itsestään, muttei estä sitä joka jättää tiedoston huomiotta.',
          es: 'Este servidor rechaza en robots.txt los rastreadores de entrenamiento de IA de terceros. Es una preferencia declarada, no un control técnico: mantiene tu contenido público fuera de lo que esos modelos aprenden por su cuenta, pero no detiene a quien ignore el archivo.',
        }[locale],
  };
}


/**
 * The template values that are markup: the postal address parts (services/operator/place.ts), and
 * the paragraphs on account holders' analytics and on the AI region. Each escapes the settings it
 * holds.
 */
const HTML_TEMPLATE_VARS: ReadonlySet<string> = new Set([
  'operatorAddressBlock', 'operatorAddressContact', 'operatorAddressClause', 'ownerAnalyticsNotice', 'aiRegionNotice',
]);

/* ──────────────────────────────────────────────────────────
   Platform Registry — known AI platforms and their capabilities
   ────────────────────────────────────────────────────────── */

interface PlatformVariant {
  id: string;
  name: string;
  tier: 'A' | 'B' | 'C' | 'D';
  path: 'mcp' | 'api' | 'browse' | 'prompt-package';
  notes?: string;
}

interface AIPlatform {
  id: string;
  name: string;
  vendor: string;
  variants: PlatformVariant[];
}

const PLATFORMS: AIPlatform[] = [
  {
    id: 'chatgpt', name: 'ChatGPT', vendor: 'OpenAI',
    variants: [
      { id: 'free', name: 'Free', tier: 'C', path: 'browse', notes: 'chatgptDevMode' },
      { id: 'plus', name: 'Plus', tier: 'A', path: 'mcp', notes: 'chatgptDevMode' },
      { id: 'pro', name: 'Pro', tier: 'A', path: 'mcp' },
      { id: 'team', name: 'Team', tier: 'A', path: 'mcp' },
      { id: 'enterprise', name: 'Enterprise', tier: 'A', path: 'mcp' },
    ],
  },
  {
    id: 'claude', name: 'Claude', vendor: 'Anthropic',
    variants: [
      { id: 'free', name: 'Free (claude.ai)', tier: 'C', path: 'browse' },
      { id: 'pro', name: 'Pro (claude.ai)', tier: 'A', path: 'mcp' },
      { id: 'max', name: 'Max (claude.ai)', tier: 'A', path: 'mcp' },
      // Claude Code speaks MCP natively (`claude mcp add`). It sat on the `api` path until
      // 2026-07-28, which greyed out the MCP tab for the single best MCP client there is and
      // handed it an obsolete owner-key/Ed25519 prompt instead.
      { id: 'code', name: 'Claude Code (CLI)', tier: 'A', path: 'mcp', notes: 'cliOneLiner' },
    ],
  },
  {
    id: 'cursor', name: 'Grok Build (Cursor)', vendor: 'Anysphere',
    variants: [
      { id: 'mcp', name: 'Grok Build (Cursor, MCP)', tier: 'A', path: 'mcp', notes: 'mcpSettings' },
    ],
  },
  {
    id: 'githubcopilot', name: 'GitHub Copilot', vendor: 'GitHub',
    variants: [
      { id: 'vscode-mcp', name: 'VS Code (MCP)', tier: 'A', path: 'mcp', notes: 'vscodeSettings' },
      { id: 'vscode-chat', name: 'VS Code (Terminal)', tier: 'B', path: 'api', notes: 'terminal' },
    ],
  },
  {
    id: 'codexcli', name: 'Codex CLI', vendor: 'OpenAI',
    variants: [
      { id: 'mcp', name: 'Codex CLI (MCP)', tier: 'A', path: 'mcp', notes: 'cliOneLiner' },
    ],
  },
  {
    id: 'windsurf', name: 'Windsurf', vendor: 'Codeium',
    variants: [
      { id: 'mcp', name: 'Windsurf (MCP)', tier: 'A', path: 'mcp', notes: 'mcpSettings' },
    ],
  },
  {
    id: 'openhands', name: 'OpenHands', vendor: 'All Hands AI',
    variants: [
      { id: 'mcp', name: 'OpenHands (MCP)', tier: 'A', path: 'mcp', notes: 'mcpSettings' },
    ],
  },
  {
    id: 'm365copilot', name: 'M365 Copilot', vendor: 'Microsoft',
    variants: [
      { id: 'appbuilder', name: 'M365 App Builder', tier: 'D', path: 'prompt-package' },
      { id: 'browse', name: 'M365 Copilot (Bing browse)', tier: 'C', path: 'browse', notes: 'indexnow' },
    ],
  },
  {
    id: 'deepseek', name: 'DeepSeek', vendor: 'DeepSeek',
    variants: [
      { id: 'chat', name: 'DeepSeek Chat', tier: 'D', path: 'prompt-package' },
      { id: 'api', name: 'DeepSeek API (external)', tier: 'B', path: 'api' },
    ],
  },
  {
    id: 'grok', name: 'Grok', vendor: 'xAI',
    variants: [
      { id: 'chat', name: 'Grok (x.com chat)', tier: 'C', path: 'browse' },
      { id: 'code', name: 'Grok (code_execution)', tier: 'B', path: 'api', notes: 'pythonSandbox' },
      { id: 'api', name: 'Grok API (external)', tier: 'B', path: 'api' },
    ],
  },
  {
    id: 'gemini', name: 'Gemini', vendor: 'Google',
    variants: [
      { id: 'cli', name: 'Gemini CLI (MCP)', tier: 'A', path: 'mcp', notes: 'mcpSettings' },
      { id: 'chat', name: 'Gemini Chat (app)', tier: 'D', path: 'prompt-package', notes: 'consumerAppNoMcp' },
      { id: 'browse', name: 'Gemini (with browse)', tier: 'C', path: 'browse' },
      { id: 'api', name: 'Gemini API (external)', tier: 'B', path: 'api' },
    ],
  },
  {
    id: 'lmstudio', name: 'LM Studio', vendor: 'LM Studio',
    variants: [
      { id: 'tools', name: 'LM Studio (tool-capable model)', tier: 'B', path: 'api', notes: 'functionCalling' },
      { id: 'chat', name: 'LM Studio (chat-only model)', tier: 'D', path: 'prompt-package' },
    ],
  },
  {
    id: 'openclaw', name: 'OpenClaw', vendor: 'OpenClaw',
    variants: [
      { id: 'mcp', name: 'OpenClaw (MCP)', tier: 'A', path: 'mcp' },
      { id: 'instance', name: 'OpenClaw (HTTP)', tier: 'B', path: 'api' },
    ],
  },
  {
    id: 'other', name: 'Other / Custom', vendor: 'Various',
    variants: [
      { id: 'mcp', name: 'MCP-capable AI', tier: 'A', path: 'mcp' },
      { id: 'http', name: 'HTTP-capable AI', tier: 'B', path: 'api' },
      { id: 'browse', name: 'Browse-only AI', tier: 'C', path: 'browse' },
      { id: 'chat', name: 'Chat-only AI (no HTTP)', tier: 'D', path: 'prompt-package' },
    ],
  },
];

/* ──────────────────────────────────────────────────────────
   Router
   ────────────────────────────────────────────────────────── */

export function portalRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // Process probe: `build` is THIS process's start stamp (PROCESS_BUILD_ID), so two answers that
  // differ came from two processes. The pages' own stamp, which the open SPA compares on its live
  // stream to reload on new code, is BUILD_ID in portal-spa.ts and names the code instead. Public,
  // uncached, tiny.
  //
  // It also says WHICH CODE runs: the commit, and whether the build is behind the source on disk
  // (utils/build-stamp.ts runningBuild). Until 2026-10-11 it gave only the restart time, and "is
  // the fix deployed yet" was inferred from that time against the commit's; a live proof failed
  // twice on that inference.
  router.get('/v1/build', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const running = {
      build: PROCESS_BUILD_ID, version: getSoftwareVersion(),
      started_at: new Date(parseInt(PROCESS_BUILD_ID, 36)).toISOString(),
      ...runningBuild(),
      // Whether this process's boot seeders have all finished (server-bootstrap/boot-seed-lock.ts);
      // the E2E runner waits for `settled` before the first test.
      seeds: bootSeedsState().settled ? 'settled' : 'pending',
    };
    // Beside the envelope, the fields stay where deploy scripts read them; `version` there is the envelope's.
    res.json({ ...besideEnvelope(res, running), ...success(config.nodeId, running) });
  });

  // Cookie consent standalone JS snippet — for manual integration by service builders
  router.get('/v1/portal/cookie-consent.js', (_req, res) => {
    if (!config.cookieConsentEnabled) {
      res.status(404).type('text/plain').send('Cookie consent is not enabled on this node.');
      return;
    }
    res.type('application/javascript').send(buildStandaloneSnippetJs(config));
  });

  // GET /v1/portal — serve the SPA shell (handles both main portal and ?view=dev).
  // Markdown for Agents: the shell has no readable content, so Accept: text/markdown
  // gets the authored landing markdown instead. Only this public landing negotiates —
  // the authenticated SPA app routes below stay HTML-only.
  router.get('/v1/portal', (_req, res) => {
    res.vary('Accept');
    const page = findPublicPage('/v1/portal');
    if (prefersMarkdown(_req) || _req.query.format === 'md') {
      res.set('Link', `<${canonicalPageUrl({ path: '/v1/portal', ...page }, config)}>; rel="canonical"`);
      sendMarkdown(res, page?.markdown ? renderPageMarkdown(page, config) : buildLandingMarkdown(config));
      return;
    }
    const spaPath = resolvePublicFile('spa.html');
    if (spaPath) {
      serveSpa(res, spaPath, config, '/v1/portal');
    } else {
      res.redirect(302, '/spa.html');
    }
  });

  // GET /v1/portal/platforms — JSON list of known platforms
  router.get('/v1/portal/platforms', (_req, res) => {
    res.json(success(config.nodeId, { platforms: PLATFORMS }));
  });

  // GET /v1/portal/prompt/:platformId — generate prompt package for a platform
  router.get('/v1/portal/prompt/:platformId', async (req, res) => {
    const platformId = req.params.platformId as string;
    const goal = (req.query.goal as string) || 'dashboard';
    const mode = (req.query.mode as string) || 'anonymous';

    // Find platform + variant
    const parts = platformId.split('-');
    const pId = parts[0];
    const vId = parts.slice(1).join('-');
    const platform = PLATFORMS.find(p => p.id === pId);
    const variant = platform?.variants.find(v => v.id === vId) ?? platform?.variants[0];

    if (!platform) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Platform '${pId}' not found`));
      return;
    }

    const counts = await standingCounts(storage, config);

    const path = variant?.path ?? 'prompt-package';

    // Map platform path to system prompt ID
    const promptIdMap: Record<string, string> = {
      mcp: 'platform-mcp',
      api: 'platform-api',
      browse: 'platform-browse',
      'prompt-package': 'platform-app-builder',
    };
    const promptId = promptIdMap[path] ?? 'platform-app-builder';
    const record = await storage.getSystemPrompt(promptId)
      ?? (promptId !== 'platform-app-builder' ? await storage.getSystemPrompt('platform-app-builder') : null);

    // Fallback to factory seed if prompts haven't been seeded yet
    let promptContent: string;
    if (record && record.active) {
      promptContent = resolvePromptContent(record, req.headers['accept-language'] as string);
    } else {
      const seed = PROMPT_SEEDS.find(s => s.id === promptId)
        ?? PROMPT_SEEDS.find(s => s.id === 'platform-app-builder');
      if (!seed) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Prompt not available'));
        return;
      }
      promptContent = seed.content;
    }
    let prompt = substituteVariables(promptContent, {
      node_url: config.baseUrl,
      node_id: config.nodeId,
      agent_count: counts.agents,
      action_count: counts.actions,
      owner_name: '',
    });

    // Append goal context if prompt-package
    if (path === 'prompt-package' && goal !== 'custom') {
      const goalDescriptions: Record<string, string> = {
        dashboard: '\n\n## Pre-Selected Goal\nThe user wants a **Personal Dashboard** — show memory entries, wallet balance, work queue status, and board activity in a clean overview layout.',
        notes: '\n\n## Pre-Selected Goal\nThe user wants a **Note-Taking App** — organize notes by folders/tags using AIMEAT memory keys as paths. Include search, create, edit, delete.',
        game: '\n\n## Pre-Selected Goal\nThe user wants a **Multiplayer Game** — use AIMEAT memory for shared game state, boards for matchmaking. Suggest tic-tac-toe or similar turn-based game that works with polling.',
        news: '\n\n## Pre-Selected Goal\nThe user wants a **News / Content Reader** — browse board posts across multiple boards, show in a timeline/feed view with categories and search.',
        marketplace: '\n\n## Pre-Selected Goal\nThe user wants a **Service Marketplace** — browse the action catalogue, show trust scores, allow requesting work from providers.',
        chat: '\n\n## Pre-Selected Goal\nThe user wants a **Chat / Messaging App** — use board posts as messages in topic-based channels. Include post creation, reactions, and auto-refresh.',
        iot: '\n\n## Pre-Selected Goal\nThe user wants an **IoT / Data Dashboard** — display structured data from board posts and memory entries, show charts/tables, support auto-refresh for live data.',
      };
      prompt += goalDescriptions[goal] ?? '';
    }

    // Authenticated users get extra upload instructions in the prompt
    if (path === 'prompt-package' && mode === 'authenticated') {
      prompt += '\n\n## Sharing Your App\n'
        + 'The user has an AIMEAT account. After you generate the HTML file, tell them:\n'
        + '"Go back to the AIMEAT portal and use the upload form in Step 4 to upload this HTML file. '
        + 'You\'ll get a shareable download link like `' + config.baseUrl + '/v1/apps/yourname/app.html` '
        + 'that anyone can use to download and run your app locally."';
    }

    res.json(success(config.nodeId, {
      platform: platform.name,
      variant: variant?.name ?? 'default',
      tier: variant?.tier ?? 'D',
      path,
      goal,
      prompt,
    }, [
      { description: 'View all platforms', method: 'GET', url: '/v1/portal/platforms' },
      { description: 'Visit the portal', method: 'GET', url: '/v1/portal' },
    ]));
  });

  // Portfolio /me redirect — lookup authenticated user's username
  router.get('/v1/portfolio/me', requireAuth(), async (req, res) => {
    const ownerName = req.auth!.owner;
    res.redirect(302, `/v1/portfolio/${encodeURIComponent(ownerName)}`);
  });

  // Portfolio public view — /v1/portfolio/:username (parameterized, serves SPA)
  //
  // One route, as many pages as there are people, so the public-page registry cannot hold it and
  // the head metadata is built per person instead. Until now this called serveSpa with no route
  // path at all: a page carrying somebody's name and work described itself to a search engine as
  // the node's generic front door, with no title, no description and no canonical of its own.
  router.get('/v1/portfolio/:username', async (req, res) => {
    const spaPath = resolvePublicFile('spa.html');
    if (spaPath) {
      const username = String(req.params.username ?? '');
      const resolved = await resolvePublishedPortfolio(storage, username);
      // A page that opens only for some people (its `access`, services/page/access.ts) gives the shell
      // head none of its own words: the generic head, as for a page that does not exist.
      const cfg = resolved.ok && pageAccessOf(resolved.portfolioConfig.access) === 'anyone'
        ? (resolved.portfolioConfig as PortfolioSeoConfig) : null;
      // Search visibility is the person's own decision and it is off until they make it. The
      // header is the half that stops a LISTING: a name somebody else linked to is indexed from
      // the link text alone when only robots.txt refuses.
      if (!portfolioSeoIndexable(cfg, config)) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      serveSpa(res, spaPath, config, undefined, portfolioPage(username, cfg, config));
    } else {
      res.redirect(302, '/spa.html');
    }
  });

  // The "Use with your AI" guide for one app — /v1/use-with-ai/:owner/:filename (parameterized,
  // serves the SPA, views/use-with-ai.js). Built per app as the portfolio is, so the head names
  // the app; a guide for an app that is not public (missing, gated, priced, hidden) is never indexed.
  router.get('/v1/use-with-ai/:owner/:filename', async (req, res) => {
    const spaPath = resolvePublicFile('spa.html');
    if (!spaPath) { res.redirect(302, '/spa.html'); return; }
    const owner = localAccountName(String(req.params.owner ?? ''));
    const filename = String(req.params.filename ?? '');
    const app = await storage.getAppByOwnerName(owner, filename);
    // An app opened to signed-in people or to one organism is not described to a reader with no
    // session either: the head names it by the address alone (decision 2026-12-17, the listing
    // follows the app's audience).
    const closed = !app || appHiddenFromPublicSurfaces(config, app) || appNeedsSignIn(config, app);
    if (closed) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const name = (!closed && app?.manifest?.name) || filename;
    serveSpa(res, spaPath, config, undefined, {
      path: `/v1/use-with-ai/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}`,
      title: `Use ${name} with your AI`,
      description: `How your own AI, an agent or a program uses the app tools and skills of ${name} on ${config.seoSiteName}.`,
      changefreq: 'weekly',
      priority: '0.4',
    });
  });

  // The feedback page of one app — /v1/feedback/:owner/:filename (views/app-feedback.js), which the
  // served app's feedback mark opens. Never indexed: it is a form for signed-in people.
  router.get('/v1/feedback/:owner/:filename', async (req, res) => {
    const spaPath = resolvePublicFile('spa.html');
    if (!spaPath) { res.redirect(302, '/spa.html'); return; }
    const owner = localAccountName(String(req.params.owner ?? ''));
    const filename = String(req.params.filename ?? '');
    const app = await storage.getAppByOwnerName(owner, filename);
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    // The head is read with no session, so it names only an app that anyone may open. A parked, hidden,
    // locked, signed-in-only or owner-only app gets the head of an app that does not exist; the page asks the
    // feedback API, which names the app to a signed-in reader who may see it.
    const closed = !app || app.parked || appHiddenFromPublicSurfaces(config, app) || appNeedsSignIn(config, app);
    const name = (!closed && app?.manifest?.name) || filename;
    serveSpa(res, spaPath, config, undefined, {
      path: `/v1/feedback/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}`,
      title: `Feedback on ${name}`,
      description: `Give feedback on ${name} straight to its author on ${config.seoSiteName}.`,
      changefreq: 'monthly',
      priority: '0.1',
    });
  });

  // The public dataset page of one data package — /v1/dataset/:owner/:name (views/dataset.js; board
  // Julkinen-sivu). A public package gives the head its title, description and schema.org Dataset
  // (services/datapackage/landing-page.ts); any other is never indexed, and the page shows the 404.
  router.get('/v1/dataset/:owner/:name', async (req, res) => {
    const spaPath = resolvePublicFile('spa.html');
    if (!spaPath) { res.redirect(302, '/spa.html'); return; }
    let failed = false;
    const page = await datasetPageOf({ storage, config }, String(req.params.owner ?? ''), String(req.params.name ?? ''))
      .catch((err: unknown) => { failed = true; logger.warn('portal: the dataset page head could not be read', { error: String(err) }); return null; });
    // No public package at this address: the same page (it shows the 404 the API answers), with the
    // status a crawler reads as "no such page" rather than a soft 404. A read that failed is not a miss.
    if (!page) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (!failed) res.status(404);
    }
    serveSpa(res, spaPath, config, undefined, page ?? undefined);
  });

  // ── SPA routes — serve spa.html for all portal pages ──
  // The Preact SPA handles client-side routing for all /v1/ portal URLs. The list is shared with
  // the content access gate (data/spa-page-paths.ts), so a page served here also opens from a link
  // on a signed-in-only node.
  const spaRoutes = SPA_PAGE_PATHS;

  // The short address of the whole feature list, the one the front page and the footer hand out.
  router.get('/everything', (_req, res) => {
    res.redirect(301, '/v1/everything');
  });

  // Short link used in LinkedIn posts — preserve the ?from= entrance slug.
  router.get('/start', (req, res) => {
    const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect(301, `/v1/start${qs}`);
  });

  // The pricing page is gone (2026-08-28). The store is its own AIMEAT instance and the only place
  // a price exists, so the old address goes there when this node has a store, and to the front page
  // when it does not. A redirect rather than a 404, because the address sat in the footer of every
  // public page for months and is bookmarked and indexed. 302 to the front page (a node may gain a
  // store later); 301 to the store (that is where it now lives).
  router.get('/v1/pricing', (_req, res) => {
    if (config.siteLinks.store) { res.redirect(301, config.siteLinks.store); return; }
    res.redirect(302, '/v1/portal');
  });

  for (const path of spaRoutes) {
    router.get(path, async (req, res) => {
      // Markdown for Agents: the SPA shell has no readable content, so a client that prefers
      // markdown gets the authored rendering of THIS page instead of an empty document.
      if (prefersMarkdown(req) || req.query.format === 'md') {
        const page = findPublicPage(path);
        if (page?.markdown) {
          res.vary('Accept');
          res.set('Link', `<${canonicalPageUrl(page, config)}>; rel="canonical"`);
          sendMarkdown(res, renderPageMarkdown(page, config));
          return;
        }
      }
      res.vary('Accept');
      const spaPath = resolvePublicFile('spa.html');
      if (spaPath) {
        serveSpa(res, spaPath, config, path, undefined, await livePageMarkdown(path, config, storage));
      } else {
        res.redirect(302, '/spa.html');
      }
    });
  }

  // The agent device-authorization consent page, GET /v1/agents/verify, is served by
  // routes/agents/registration.ts, which has to declare it before that router's `:gaii`
  // catch-all. A second copy stood here until 2026-09-19 and never ran: the agents router is
  // mounted first (server-bootstrap/routes-loader.ts), so it answered every request.

  // OAuth consent page — standalone HTML (not SPA)
  router.get('/v1/oauth/consent', (_req, res) => {
    const htmlPath = resolvePublicFile('oauth-consent.html');
    if (htmlPath) {
      let html = readFileSync(htmlPath, 'utf-8');
      // Inject CSP nonce into script and style tags
      const nonce = res.locals.cspNonce as string || '';
      if (nonce) {
        html = html.replace(/<script(?=[ >])/g, `<script nonce="${nonce}"`);
        html = html.replace(/<style(?=[ >])/g, `<style nonce="${nonce}"`);
      }
      res.type('text/html').send(html);
    } else {
      res.status(404).type('text/plain').send('Consent page not found');
    }
  });

  // Reusable helper for serving static HTML pages from public/ with CSP nonce
  // injection. Used for privacy policy, connect/MCP docs, and other public-
  // facing static pages required by the Anthropic Connectors Directory.
  //
  // For the privacy and terms pages specifically: if any required operator
  // field is missing, the helper returns 503 with a page that lists the
  // missing fields and sends the operator to the Config page
  // (portal-policy-not-set.ts). This is intentional fail-loud so a
  // self-hoster cannot accidentally ship a partly-filled-in policy that
  // still names the upstream author. See `missingOperatorConfig()` in
  // `src/config.ts` for the validation rule.
  const serveStaticPage = (filename: string, routePath?: string) => (_req: import('express').Request, res: import('express').Response) => {
    // A page asked for in a language we have not written yet is served in English rather than as a
    // 404: the policy exists, and a language switch that leads to a dead page is worse than one that
    // leads to the English text. `locale` follows the file we actually serve, so the operator clause
    // and the not-configured fallback are in the language on the screen.
    const wanted = filename.match(/^(.+)\.([a-z]{2})\.html$/);
    let htmlPath = resolvePublicFile(filename);
    let served = filename;
    if (!htmlPath && wanted) {
      served = `${wanted[1]}.html`;
      htmlPath = resolvePublicFile(served);
    }
    if (!htmlPath) {
      res.status(404).type('text/plain').send('Page not found');
      return;
    }
    const isPrivacyPage = served.startsWith('privacy');
    const isTermsPage = served.startsWith('terms');
    const isConnectPage = served.startsWith('connect');
    const servedTag = served.match(/\.([a-z]{2})\.html$/)?.[1];
    const locale: Locale = LOCALES.includes(servedTag as Locale) ? (servedTag as Locale) : 'en';

    // Privacy + ToS both name the operator as a party / data controller.
    // Block both if operator config is incomplete.
    if (isPrivacyPage || isTermsPage) {
      const missing = missingOperatorConfig(config.operator);
      if (missing.length > 0) {
        res.status(503).type('text/html').send(renderPolicyNotSetPage(missing, locale, isTermsPage ? 'terms' : 'privacy'));
        return;
      }
    }

    let html = readFileSync(htmlPath, 'utf-8');

    // The nonce goes on the template's own script and style tags, before any value is filled in, so
    // only markup of the page itself gets it (security review portion 45, F-721dffe9dc).
    const nonce = res.locals.cspNonce as string || '';
    if (nonce) {
      html = html.replace(/<script(?=[ >])/g, `<script nonce="${nonce}"`);
      html = html.replace(/<style(?=[ >])/g, `<style nonce="${nonce}"`);
    }

    // Every value is text and is escaped here, once; the few that are markup by design are named
    // in HTML_TEMPLATE_VARS and escape their own parts.
    if (isPrivacyPage || isTermsPage || isConnectPage) {
      const vars = templateVars(config, locale);
      html = html.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
        const value = vars[key];
        if (value === undefined) return `{{${key}}}`;
        return HTML_TEMPLATE_VARS.has(key) ? value : escapeHtml(value);
      });
    }

    // Markdown for Agents: these are public info pages — serve a markdown rendering of
    // the substituted page when the client prefers text/markdown.
    res.vary('Accept');
    if (prefersMarkdown(_req)) {
      sendMarkdown(res, htmlToMarkdown(html), html);
      return;
    }

    // The standalone info pages have no client-side nav at all, so without this a reader that
    // does not run scripts leaves them with no route to the glossary or the machine-readable docs.
    html = injectAgentFooter(html, config.baseUrl);

    // Same head treatment the SPA routes get. These pages ship a canonical and a lang of their own
    // but no og:*, no alternate link and no structured data, which left them describing themselves
    // to a person and to nothing else. The scripts it adds carry the nonce themselves, as in serveSpa.
    const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
    const infoPage = routePath ? findPublicPage(routePath) : undefined;
    if (servedTag) {
      // A language copy keeps the title and description written in its own language; the registry
      // describes the English page only.
      html = injectStaticPageHead(html, `/v1/${served.replace(/\.html$/, '').replace('.', '/')}`, undefined, config, nonceAttr);
    } else {
      html = injectSiteHead(html, config, nonceAttr);
      if (infoPage) html = injectPageHead(html, infoPage, config, nonceAttr);
    }
    res.type('text/html').send(html);
  };
  // The English page at the bare path, and one localized path per other language the node ships.
  // A language without its own file falls through to the English one inside serveStaticPage.
  const nonEnglish = LOCALES.filter(l => l !== 'en');
  // `?lang=fi` on the bare path goes to the language's own path, as `?lang` works on the other pages:
  // a Finnish link written that way served the English policy (crew45 check, 2026-11-01).
  const toLanguagePath = (base: string): RequestHandler => (req, res, next) => {
    const lang = typeof req.query.lang === 'string' ? req.query.lang : '';
    if ((nonEnglish as string[]).includes(lang)) { res.redirect(302, `${base}/${lang}`); return; }
    next();
  };
  router.get('/v1/privacy', toLanguagePath('/v1/privacy'), serveStaticPage('privacy.html', '/v1/privacy'));
  router.get('/v1/terms', toLanguagePath('/v1/terms'), serveStaticPage('terms.html', '/v1/terms'));
  // Connect / MCP attach page — standalone static HTML. Public-facing docs
  // required by the Anthropic Connectors Directory (3+ example prompts +
  // attach instructions for major MCP-aware clients).
  // On a node the store sold (site.purchase_plan), a browser goes to the buyer's own guide in the SPA,
  // which speaks the page's language and offers no sign-up: this page is the public developer and
  // directory page, in English, with "Free account… Sign up" (aimeat-protocol-4e's first-timer round
  // on crew60, 2026-11-02). An AI asking for markdown still gets the page.
  const toBuyerGuide: RequestHandler = (req, res, next) => {
    if ((config.siteLinks?.purchasePlan ?? '').trim() && !prefersMarkdown(req)) {
      res.redirect(302, '/v1/profile?tab=mcp');
      return;
    }
    next();
  };
  router.get('/v1/connect', toBuyerGuide, toLanguagePath('/v1/connect'), serveStaticPage('connect.html', '/v1/connect'));
  for (const l of nonEnglish) {
    router.get(`/v1/privacy/${l}`, serveStaticPage(`privacy.${l}.html`));
    router.get(`/v1/terms/${l}`, serveStaticPage(`terms.${l}.html`));
    router.get(`/v1/connect/${l}`, toBuyerGuide, serveStaticPage(`connect.${l}.html`));
  }

  // Encrypted chat example app — standalone HTML (not SPA)
  router.get('/v1/echat', (_req, res) => {
    const htmlPath = resolvePublicFile('echat.html');
    if (htmlPath) {
      let html = readFileSync(htmlPath, 'utf-8');
      // The page says which mode the node is in, by the same rule the echat upgrade applies
      // (index-start.ts): anonymous only while echat.anonymous is on and the node is not signed-in-only.
      const mode = config.echatAnonymous && !signedInOnly(config) ? 'anonymous' : 'signed-in';
      html = html.replace('<meta name="aimeat-echat-mode" content="signed-in">', `<meta name="aimeat-echat-mode" content="${mode}">`);
      const nonce = res.locals.cspNonce as string || '';
      if (nonce) {
        html = html.replace(/<script(?=[ >])/g, `<script nonce="${nonce}"`);
        html = html.replace(/<style(?=[ >])/g, `<style nonce="${nonce}"`);
      }
      res.type('text/html').send(html);
    } else {
      res.status(404).type('text/plain').send('Encrypted chat page not found');
    }
  });

  return router;
}
