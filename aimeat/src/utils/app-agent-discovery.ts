/**
 * @file app-agent-discovery.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Inject a static, script-free DISCOVERY block into an inline-served published app, so
 *   an agent that has nothing but the app's URL can find what the app sells and how to call it.
 *   Every published app is a single-file SPA: its <body> is empty until JavaScript runs, so a
 *   fetching agent (web_fetch and friends run a markdown/text extraction over the raw HTML, without
 *   a JS engine) sees the meta tags and nothing else. Measured on a live app: the fetch returned the
 *   title and one word of body text, the agent concluded there was nothing agent-facing here, and
 *   went off to download 184 kB of source to work it out. Everything it needed already existed —
 *   `/.well-known/mcp.json`, the WebMCP listing, the priced-tool manifest, the x402 402 handshake —
 *   and nothing in the document pointed at any of it.
 *
 *   The block is <noscript>, so it costs a human reader nothing (the app's own UI paints over it the
 *   moment JS runs) while staying in the extracted text for anything that does not execute scripts.
 *   The identifiers are stated literally because the app id is a FILENAME and carries its extension
 *   while the app's own subdomain does not: an agent reading `nuotta.apps.aimeat.io` guesses
 *   "nuotta", and every tool lookup for it misses.
 * @structure DISCOVERY_MARK: the idempotency marker; agentDiscoverySnippet(spec): the body markup;
 *   APP_REF_MARK + appRefSnippet(spec): the `#aimeat-app-ref` JSON block for the head. Where each
 *   goes and whether the document can take it is decided once, in services/app/serve-marks.ts.
 * @usage import { agentDiscoverySnippet, appRefSnippet } from '../utils/app-agent-discovery.js';
 * @version-history
 *   v3.4.0 — 2027-01-02 — #aimeat-app-ref carries `sign_in: true` for an app that needs a sign-in
 *     (AppDiscoverySpec.signIn).
 *   v3.3.0 — 2026-12-27 — #aimeat-app-ref carries `ui_layout`, the stored page layout of an app that is not
 *     open to anyone (AppDiscoverySpec.uiLayout; security review U4, decision 8).
 *   2026-12-16 — wantsWebmcpBridge reads the opt-out meta with metaMatchAfterName (utils/html-tag-scan.ts):
 *     the pattern was cubic on a head of repeated names, 5.5 s for 32 kB, on every serve of the app
 *     (secaudit 2026-12, portion 23). Same answer.
 *   v3.2.0 — 2026-12-08 — #aimeat-app-ref carries `stable_id`, the app's stable id the app space keys on.
 *   v3.1.0 — 2026-11-22 — #aimeat-app-ref carries `tour_invite: false` when the owner switched the
 *     guided tour's invitation off (AppDiscoverySpec.tourInvite); otherwise the block is unchanged.
 *   v3.0.0 — 2026-11-06 — The noscript block is one statement and four links (?format=md, webmcp,
 *     skills, /.well-known/mcp.json), at most 30 words, with no heading and no instruction
 *     (TARGET-092, Jouni's decision of 2026-11-06). The two links, the WebMCP bridge and
 *     #aimeat-app-ref are unchanged.
 *   v2.2.1 — 2026-10-05 — HTML is escaped with escapeHtml (utils/html-escape.ts), which escapes all five characters (secaudit 2026-10, C8).
 *   v2.2.0 — 2026-09-13 — The `#aimeat-app-ref` block leaves the body markup for appRefSnippet(),
 *     which the marks pass puts at the start of the head. At the end of the body it arrived after
 *     every inline script of the app, so appRef() at parse time was null and the owner saw the
 *     visitor view of their own app. Its JSON is escaped with unicode escapes instead of HTML
 *     entities, because a script element's text is never decoded and JSON.parse threw on `&quot;`.
 *   v2.1.0 — 2026-08-27 — wantsWebmcpBridge() moves here from routes/subdomains.ts, because the
 *     apex inline serve now injects the same discovery block the app origin does (TARGET-074: the
 *     mosaic renderer reads its app identity from #aimeat-app-ref, and a node without a
 *     provisioned app origin serves runnable HTML from the apex) — one decision, one copy.
 *   v2.0.0 — 2026-08-01 — TARGET-058 Phase 5 step 0a: injectAgentDiscovery() becomes
 *     agentDiscoverySnippet(); the document detection and the last-</body> rule move to the single
 *     serve-time-marks pass. Output is byte-identical (test/fixtures/serve-marks-golden.json).
 *   v1.1.0 — 2026-07-28 — Optional WebMCP bridge tag (`spec.webmcp`): the same block can now make the
 *     app's tools CALLABLE in the browser, not merely findable. Pointing at a document is what the
 *     v1.0.0 block did, and an in-browser agent that can read "there are five tools" still had no way
 *     to invoke one.
 *   v1.0.0 — 2026-07-27 — Initial: <link rel="mcp-server"> + a <noscript> pointer block naming the
 *     owner, the app id with its extension, the tool manifest, the WebMCP endpoint and the
 *     agent-face markdown rendering.
 */
import { escapeHtml } from './html-escape.js';
import { metaMatchAfterName } from './html-tag-scan.js';

/**
 * Should the node load the WebMCP bridge into this app? Yes by default — a served app is where a
 * browser-resident agent meets it, and every app already has a listing to expose. No when the
 * app carries its own `aimeat-webmcp.js` (its call wins; two registrations of the same names would
 * just replace each other) or opts out with `<meta name="aimeat-webmcp" content="off">`.
 */
export function wantsWebmcpBridge(data: Buffer | Uint8Array | string): boolean {
  const raw = typeof data === 'string' ? data : Buffer.from(data).toString('utf-8');
  const head = raw.slice(0, 64 * 1024);
  if (/aimeat-webmcp\.js/i.test(raw)) return false;
  // Tag by tag (metaMatchAfterName): the one pattern ran `[^>]*` from every `<meta` and again from
  // every name in it, 5.5 s for a 32 kB head of `<meta name="aimeat-webmcp" `, on every serve
  // (secaudit 2026-12, portion 23).
  return !metaMatchAfterName(head, 'aimeat-webmcp', /content\s*=\s*["']off["']/i);
}

/** What the serving route knows about the app being sent. */
export interface AppDiscoverySpec {
  /** Bare owner name — the `owner` argument of every app-tool call. */
  owner: string;
  /** The app id: a filename WITH its extension (`nuotta.html`), never the subdomain label. */
  filename: string;
  /** The app's stable id, `app_<uuidv7>` (utils/app-id.ts): what the app space is keyed on. */
  stableId?: string | null;
  /** Display name, for the human-readable first line. */
  appName?: string | null;
  /** One-line description from the app manifest. */
  description?: string | null;
  /** Absolute base URL of the node (no trailing slash), e.g. `https://aimeat.io`. */
  baseUrl: string;
  /** Names of the app's sellable tools, when a manifest is published. Empty = no priced surface. */
  toolNames?: string[];
  /**
   * Also load the WebMCP bridge, so a browser-resident agent gets this app's tools as CALLABLE
   * functions (plus `about-this-app`) instead of only a document telling it they exist. Off for
   * apps that carry their own bridge call, and for those that opt out.
   */
  webmcp?: boolean;
  /**
   * False when the owner switched the guided tour's invitation off (manifest.tourInviteOff). The
   * #aimeat-app-ref block then carries `tour_invite: false`, which the Atelier kit reads before it
   * invites a first-time visitor (atelier/tour.js). Absent or true: nothing is written.
   */
  tourInvite?: boolean;
  /**
   * The stored page layout of an app that is not open to anyone, or null when it has none
   * (services/app/closed-layout.ts pageLayoutOf). The #aimeat-app-ref block then carries `ui_layout`, so the
   * page needs no request for it. Absent: nothing is written, and the page asks the address.
   */
  uiLayout?: unknown;
  /**
   * True when opening the app needs a sign-in (services/app/closed-layout.ts pageLayoutOf). The
   * #aimeat-app-ref block then carries `sign_in: true`, and the served libraries ask the node about this
   * app with the page's session from the first request (sdk-libs/_core/public-fetch.js).
   */
  signIn?: boolean;
}

/** Present in a document that already carries the block — what makes a re-serve idempotent. */
export const DISCOVERY_MARK = 'id="aimeat-agent-discovery"';

const esc = escapeHtml;

/**
 * The discovery block.
 *
 * Nothing here executes: a `<link>` and a `<noscript>` need no CSP allowance beyond what a static
 * document already has, which is why this can ride on every app rather than being opt-in.
 */
export function agentDiscoverySnippet(spec: AppDiscoverySpec): string {
  const app = `${spec.baseUrl.replace(/\/+$/, '')}/v1/apps/${encodeURIComponent(spec.owner)}/${encodeURIComponent(spec.filename)}`;
  // The sentence is 15 words beside the name, so a name is cut at 15 words to keep the block at 30.
  const nameWords = (spec.appName || spec.filename).trim().split(/\s+/);
  const name = nameWords.length > 15 ? `${nameWords.slice(0, 15).join(' ')}…` : nameWords.join(' ');

  // ONE STATEMENT AND FOUR LINKS (TARGET-092, Jouni 2026-11-06). Until then this was a ~160-word
  // briefing headed "FOR AN AGENT READING THIS PAGE": the largest text on every app page, the same
  // template on each, read by a crawler without JavaScript and seen by no person, and addressed to
  // an AI, which is what Bing named when it kept aimeat.io out of its index in 2026
  // (Platform Development Notes doc-mus9ip9musb4). Everything it said is in the linked documents:
  // the owner and the app id with its extension in ?format=md and in #aimeat-app-ref, the tools with
  // their schemas and prices in webmcp, the method in skills, the server in mcp.json. The block
  // states a fact and gives no instruction, and test/unit/app-agent-discovery.test.ts holds it under
  // 30 words.
  const sentence = `${esc(name)} is an app on AIMEAT, described in `
    + `<a href="?format=md">markdown</a>, <a href="${esc(app)}/webmcp">tools</a>, `
    + `<a href="${esc(app)}/skills">skills</a> and an `
    + `<a href="/.well-known/mcp.json">MCP server card</a>.`;

  return `<link rel="mcp-server" href="/.well-known/mcp.json">`
    + `<link rel="alternate" type="text/markdown" href="?format=md" title="Agent-facing description">`
    + `<noscript ${DISCOVERY_MARK}><p>${sentence}</p></noscript>`
    // The machine-readable twin of these facts is appRefSnippet(), which goes into the head.
    // The WebMCP bridge, from THIS origin (not the apex): an app author's own
    // `script-src 'self'` then still allows it. `defer` runs it once the document is parsed, and
    // `?expose=app` makes it self-activating — the app needs no code of its own.
    + (spec.webmcp
      ? `<script src="/v1/libs/aimeat-webmcp.js?expose=app" data-owner="${esc(spec.owner)}"`
        + ` data-app="${esc(spec.filename)}" defer></script>`
      : '');
}

/** Present in a document that already carries the app-ref block. */
export const APP_REF_MARK = 'id="aimeat-app-ref"';

/**
 * The app's own identity as JSON, `#aimeat-app-ref`: a machine-readable twin of the discovery
 * block's facts, and what `AIMEAT.atelier.appRef()` and the WebMCP bridge read.
 *
 * IT BELONGS AT THE START OF THE HEAD, and services/app/serve-marks.ts puts it there. It used to
 * ride at the end of the body with the rest of this module's markup, which is after every inline
 * script the app wrote, so an app that read its own identity at parse time read nothing: the owner
 * was shown the visitor view of their own app, and a public read went to an empty identity.
 *
 * The JSON is escaped for a script element, not for HTML. A script's content is raw text that the
 * parser never decodes, so an HTML entity arrives in `textContent` as the literal `&quot;` and
 * JSON.parse throws on it. `<`, `>` and `&` become JSON unicode escapes instead, which keep a value
 * from closing the element early and parse back to the same characters.
 */
export function appRefSnippet(spec: AppDiscoverySpec): string {
  const ref: Record<string, unknown> = {
    owner: spec.owner, app_id: spec.filename, app: `${spec.owner}/${spec.filename}`,
    tools: (spec.toolNames ?? []).filter(Boolean),
  };
  if (spec.tourInvite === false) ref.tour_invite = false;
  if (spec.stableId) ref.stable_id = spec.stableId;
  if (spec.uiLayout !== undefined) ref.ui_layout = spec.uiLayout;
  if (spec.signIn) ref.sign_in = true;
  const json = JSON.stringify(ref)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  return `<script type="application/json" ${APP_REF_MARK}>${json}</script>`;
}
