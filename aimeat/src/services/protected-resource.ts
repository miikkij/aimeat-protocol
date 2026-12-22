/**
 * @file protected-resource.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description RFC 9728 Protected Resource Metadata, answered for the ORIGIN the client actually
 *   used. This node serves three families of origin from one process: the apex (`aimeat.io`), the
 *   per-app origins (`<sub>.apps.<apex>`, H-2 app-origin isolation), and the portfolio origins
 *   (`<username>.portfolio.<apex>`). Each app origin is its own protected resource — its own
 *   session-less host, its own scoped app grant, its own consent — so answering every one of them
 *   with the apex's `/v1/mcp` resource identifier was a wrong answer, not merely an incomplete one:
 *   RFC 9728 §3.3 has the client REJECT metadata whose `resource` is not the resource it is talking
 *   to, so an agent standing on an app origin learned nothing about how to authenticate there.
 *
 *   THE APEX HAD THE SAME DEFECT, in the branch this file was written to fix everything BUT. It
 *   answered `<origin>/v1/mcp` at the bare well-known URL, which §3.1 pairs with the ORIGIN — so
 *   the same §3.3 rejection applied to the apex itself, and the MCP 401 challenge was pointing
 *   every client at exactly that document. The bare URL names the origin now, and the MCP endpoint
 *   has its own document at the path-suffixed address the RFC gives it.
 * @structure
 *   - requestOrigin(req, config) — the origin the client used (app/portfolio host aware)
 *   - resourceMetadataUrl(req, config) — that origin's `/.well-known/oauth-protected-resource`
 *   - mcpPathOf(req) — the MCP address a request was made to: `/v1/mcp`, `/mcp` or `/v2/mcp/<role>`
 *   - mcpResourceMetadata(config, mcpPath) — that MCP address's own document (RFC 9728 §3.1 address)
 *   - mcpResourceMetadataUrl(config, mcpPath) — that document's full address, for the MCP 401 challenge
 *   - buildProtectedResourceMetadata(req, config, storage) — the document to serve
 *   - parseAppScopes(html) — the app's declared scopes; DEFAULT_APP_SCOPES and appScopesOf(html), the
 *     same reading with the SDK's default when it declares none
 * @usage
 *   import { buildProtectedResourceMetadata } from '../services/protected-resource.js';
 *   res.json(await buildProtectedResourceMetadata(req, config, storage));
 * @version-history
 *   2026-12-22 — An own domain names its own app only (services/subdomain/origin-site.ts).
 *   2026-12-18 — Every MCP address has its own document: mcpPathOf(req) names the address a request
 *     was made to (`/v1/mcp`, `/mcp`, `/v2/mcp/<role>`), and mcpResourceMetadata and
 *     mcpResourceMetadataUrl take it. A 401 on `/v2/mcp/primitives` named the `/v1/mcp` document,
 *     whose `resource` a client connected to `/v2/mcp/primitives` rejects by RFC 9728 §3.3, and
 *     `/.well-known/oauth-protected-resource/v2/mcp/<role>` answered 404, so an MCP client that
 *     follows the RFC could not add a v2 surface.
 *   2026-12-16 — parseAppScopes finds the meta tags in one pass (tagAttributes), not with
 *     `/<meta\b[^>]*>/g`, which was quadratic on a head of openers with no `>` (secaudit 2026-12,
 *     portion 23). Same answers.
 *   2026-12-15 — mcpResourceMetadataUrl(config): the one place the MCP 401 hint's address is built,
 *     where mcp/index.ts and mcp/unauthenticated-answer.ts wrote it out three times (coherence R6).
 *   v1.3.0 — 2026-12-01 — requestOrigin on an app's own address is that address (services/app-domains/),
 *     not the app's label on the app host.
 *   v1.2.0 — 2026-10-05 — DEFAULT_APP_SCOPES and appScopesOf: the package approval and the install
 *     set's grant read an app's scopes here, the way the grant does. The approval had a regex of its
 *     own, which read the whole page and preferred a differently ordered tag, so the owner could
 *     approve one list while the grant got another (secaudit 2026-10, PKG-4).
 *   v1.1.1 — 2026-09-26 — appOfSubdomain takes the owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-09-04 — The apex names the ORIGIN at the bare well-known URL, and `/v1/mcp` gets
 *     its own document at the §3.1 address the 401 challenge now points at. Same defect as v1.0.0's,
 *     left in the branch that fix started from; reported against production by isitagentready, which
 *     is the same scanner that found the app-origin half in July. → pitfalls §43
 *   v1.0.0 — 2026-07-28 — Initial: per-origin protected-resource metadata (app + portfolio origins
 *     described themselves as the apex, so isitagentready and any RFC-conformant client rejected it).
 */
import type { Request } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, AppRecord } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { stripTrailingSlashes } from '../utils/url-validator.js';
import { tagAttributes } from '../utils/html-tag-scan.js';
import { cached, TTL } from './cache.js';
import { siteOfOrigin, type OriginRequest } from './subdomain/origin-site.js';

/** The document served at `/.well-known/oauth-protected-resource` (RFC 9728 + AIMEAT extension). */
export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
  bearer_methods_supported: string[];
  resource_name?: string;
  resource_documentation?: string;
  /** AIMEAT extension: what this resource IS, in this node's own terms. */
  aimeat?: Record<string, unknown>;
}

/** Scheme + port of the node's apex, so a derived origin matches how the node is actually reached. */
function apexSchemeAndPort(config: AimeatConfig): { scheme: string; portSuffix: string } {
  try {
    const b = new URL(config.baseUrl);
    return { scheme: b.protocol.replace(':', ''), portSuffix: b.port ? `:${b.port}` : '' };
  } catch {
    return { scheme: 'https', portSuffix: '' };
  }
}

/**
 * The origin this request was made to. Derived from the node's own host config when the request
 * carries an app/portfolio marker (that path holds behind a proxy that rewrites Host), and from the
 * Host header otherwise. Falls back to the apex baseUrl when neither is usable.
 */
export function requestOrigin(req: Request, config: AimeatConfig): string {
  const { scheme, portSuffix } = apexSchemeAndPort(config);
  // An app's own address (services/app-domains/) is served over HTTPS by the server's own certificate.
  if (req.appDomain) return `https://${req.appDomain.domain}`;
  if (req.appOrigin && config.appHost) {
    const host = req.subdomain ? `${req.subdomain}.${config.appHost}` : config.appHost;
    return `${scheme}://${host}${portSuffix}`;
  }
  if (req.portfolioOrigin && config.portfolioHost) {
    const host = req.subdomain ? `${req.subdomain}.${config.portfolioHost}` : config.portfolioHost;
    return `${scheme}://${host}${portSuffix}`;
  }
  const hostHeader = req.get('host');
  if (hostHeader) return `${req.protocol || scheme}://${hostHeader}`;
  return config.baseUrl.replace(/\/+$/, '');
}

/** Where THIS origin publishes its protected-resource metadata (the `resource_metadata` hint). */
export function resourceMetadataUrl(req: Request, config: AimeatConfig): string {
  return `${requestOrigin(req, config)}/.well-known/oauth-protected-resource`;
}

/**
 * The MCP endpoint as its own protected resource, at the address RFC 9728 §3.1 gives it.
 *
 * A resource with a path (`https://node/v1/mcp`) publishes its metadata at
 * `/.well-known/oauth-protected-resource/v1/mcp`, not at the bare well-known URL — that one belongs
 * to the origin. Both are served: this document is what the MCP 401 challenge points at, so a
 * client following the challenge reads a `resource` that matches the resource it is talking to and
 * has nothing to reject.
 */
export const MCP_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource/v1/mcp';

/** The well-known prefix; an MCP address's document is this prefix followed by the address's path. */
const RESOURCE_METADATA_PREFIX = '/.well-known/oauth-protected-resource';

/**
 * The path of the MCP address a request was made to: `/v1/mcp`, its `/mcp` alias, or a
 * `/v2/mcp/<role>` surface. Each one is its own resource identifier, and a client that connected
 * to `/v2/mcp/primitives` rejects (RFC 9728 §3.3) a document that names `/v1/mcp`. Anything else
 * answers `/v1/mcp`, the canonical endpoint. The role is not checked against the surface list
 * here: the MCP route answers an unknown role with 400 before any challenge is written.
 */
export function mcpPathOf(req: Pick<Request, 'baseUrl' | 'path'>): string {
  const path = stripTrailingSlashes(`${req.baseUrl ?? ''}${req.path ?? ''}`);
  if (path === '/mcp') return '/mcp';
  if (/^\/v2\/mcp\/[a-z]+$/.test(path)) return path;
  return '/v1/mcp';
}

/**
 * The full address of an MCP address's metadata, for the `resource_metadata` hint of its 401.
 * `mcpPath` is the address the request was made to (mcpPathOf), `/v1/mcp` when left out.
 */
export function mcpResourceMetadataUrl(config: Pick<AimeatConfig, 'baseUrl'>, mcpPath = '/v1/mcp'): string {
  return `${config.baseUrl.replace(/\/+$/, '')}${RESOURCE_METADATA_PREFIX}${mcpPath}`;
}

/** The RFC 9728 document of one MCP address: `/v1/mcp` when `mcpPath` is left out. */
export function mcpResourceMetadata(config: AimeatConfig, mcpPath = '/v1/mcp'): ProtectedResourceMetadata {
  const apex = config.baseUrl.replace(/\/+$/, '');
  const role = /^\/v2\/mcp\/([a-z]+)$/.exec(mcpPath)?.[1];
  return {
    resource: `${apex}${mcpPath}`,
    authorization_servers: [apex],
    scopes_supported: ['aimeat:full'],
    bearer_methods_supported: ['header'],
    resource_name: role ? `AIMEAT MCP (${role})` : 'AIMEAT MCP',
    resource_documentation: `${apex}/.well-known/mcp.json`,
  };
}

/**
 * Read an app's declared scopes from its `<meta name="aimeat-scopes">`. That meta is the app's own
 * statement of what it will ask the owner to grant (H-2 app grant), so it is the honest answer to
 * "what scopes can a token for this resource carry". Returns [] when the app declares none.
 */
export function parseAppScopes(html: string): string[] {
  // The tags in one pass (utils/html-tag-scan.ts): `/<meta\b[^>]*>/g` ran from every `<meta` to the
  // end of a head that closed none, 0.15 s per call on 64 kB, and every publish, grant and data-map
  // read asks this (secaudit 2026-12, portion 23).
  for (const tag of tagAttributes(html.slice(0, 64 * 1024), 'meta')) {
    if (!/name\s*=\s*["']aimeat-scopes["']/i.test(tag)) continue;
    const m = /content\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (!m) continue;
    return m[1].split(/\s+/).map(s => s.trim()).filter(Boolean);
  }
  return [];
}

/** What an app page asks for when it declares nothing (sdk-libs/auth/config.js APP_DEFAULT_SCOPES). */
export const DEFAULT_APP_SCOPES: readonly string[] = ['memory:read', 'memory:write', 'storage:read', 'storage:write'];

/**
 * The scopes an app asks for: parseAppScopes, else DEFAULT_APP_SCOPES, sorted without repeats.
 * `declared` says which. The one reading for every place that shows, approves or grants them.
 */
export function appScopesOf(html: string): { scopes: string[]; declared: boolean } {
  const declared = parseAppScopes(html);
  return declared.length
    ? { scopes: [...new Set(declared)].sort(), declared: true }
    : { scopes: [...DEFAULT_APP_SCOPES], declared: false };
}

/** Resolve the published app the request's mapped app subdomain serves, or null. */
async function appOfSubdomain(storage: Storage, req: OriginRequest): Promise<AppRecord | null> {
  const site = await siteOfOrigin(storage, req);
  if (!site || !site.enabled || site.kind !== 'app') return null;
  const slash = site.target.indexOf('/');
  if (slash <= 0 || slash === site.target.length - 1) return null;
  const owner = site.target.slice(0, slash);
  const filename = site.target.slice(slash + 1);
  const bare = localAccountName(owner);
  return storage.getAppByOwnerName(bare, filename);
}

/** Decode app body bytes to a UTF-8 string. */
function appHtml(app: AppRecord): string {
  const data = app.data as Buffer | Uint8Array | string;
  return typeof data === 'string' ? data : Buffer.from(data).toString('utf-8');
}

/**
 * Build the protected-resource metadata for the origin this request arrived on.
 *
 * Apex (and anything not on an app/portfolio host) keeps the exact document it has always served:
 * the MCP endpoint as the resource, this node as its authorization server.
 */
export async function buildProtectedResourceMetadata(
  req: Request,
  config: AimeatConfig,
  storage: Storage,
): Promise<ProtectedResourceMetadata> {
  const apex = config.baseUrl.replace(/\/+$/, '');
  // Gated on the ORIGIN the request arrived on, never on the serve-enable flags: the answer to
  // "which resource am I talking to" cannot depend on whether that resource is currently serving.
  const onAppOrigin = Boolean(req.appOrigin);
  const onPortfolioOrigin = Boolean(req.portfolioOrigin);

  if (!onAppOrigin && !onPortfolioOrigin) {
    // THE ORIGIN, because that is what this ADDRESS means. RFC 9728 §3.1 pairs a resource with a
    // path to `/.well-known/oauth-protected-resource<path>`, so the bare well-known URL describes
    // the origin and nothing else; naming `${apex}/v1/mcp` here made the document a mismatch by
    // §3.3 for every client that asked about the origin, and a conformant one rejects a mismatch
    // rather than reading past it. isitagentready reported exactly that against production.
    //
    // This is the same defect this file was written to fix, left in the branch the fix started
    // from: the app and portfolio branches below already answer with their own origin. A rule
    // applied to every place but the one it was noticed in. → pitfalls §43
    //
    // The MCP resource keeps its own document at the path-suffixed address, which is where §3.1
    // says it belongs and where the 401 challenge now sends a client.
    return {
      resource: apex,
      authorization_servers: [apex],
      scopes_supported: ['aimeat:full'],
      bearer_methods_supported: ['header'],
    };
  }

  const origin = requestOrigin(req, config);
  const base: ProtectedResourceMetadata = {
    resource: origin,
    // The node is the authorization server for every origin it serves: an app origin holds no keys
    // and issues no tokens — it receives them, through the apex grant exchange.
    authorization_servers: [apex],
    bearer_methods_supported: ['header'],
  };

  if (onPortfolioOrigin) {
    if (!req.subdomain) return base;
    return {
      ...base,
      scopes_supported: ['memory:read'],
      resource_name: `${req.subdomain} — portfolio on AIMEAT`,
      aimeat: { kind: 'portfolio', owner: req.subdomain, auth_guide: `${apex}/auth.md` },
    };
  }

  if (!req.subdomain) return base;
  const app = await appOfSubdomain(storage, req);
  if (!app) return base;

  // Scopes are parsed out of the served body; cache per published version so a scan (or a burst of
  // 401 hints) does not re-read a 250 KB app on every request.
  const scopes = await cached(
    `prm-scopes:${app.ownerName}/${app.filename}:v${app.versionNumber}`,
    TTL.dashboard,
    async () => parseAppScopes(appHtml(app)),
    ['domain:apps'],
  );

  const o = encodeURIComponent(app.ownerName);
  const f = encodeURIComponent(app.filename);
  return {
    ...base,
    ...(scopes.length ? { scopes_supported: scopes } : {}),
    resource_name: `${app.manifest?.name ?? app.filename} — an app on AIMEAT`,
    resource_documentation: `${origin}/?format=md`,
    aimeat: {
      kind: 'app',
      // The app id is a FILENAME and keeps its extension; the subdomain label drops it, and every
      // tool lookup made from the label alone misses.
      app: `${app.ownerName}/${app.filename}`,
      owner: app.ownerName,
      app_id: app.filename,
      tools: `${apex}/v1/apps/${o}/${f}/webmcp`,
      mcp: `${apex}/v1/mcp`,
      auth_guide: `${apex}/auth.md`,
    },
  };
}
