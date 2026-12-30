/**
 * @file portfolio.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Portfolio routes — builder content catalog, per-user portfolio config,
 *   HTML upload (stored as a storage file), public showcase listing, and the public
 *   portfolio-data endpoint consumed by the SPA viewer.
 * @structure catalog / members / config (GET+PUT) / upload / data/:username
 *   portfolioWriteGaii() / portfolioReadGaiis() — which identity a portfolio is stored under
 *   (both in services/portfolio-record/config.ts, re-exported here)
 * @version-history
 *   2026-12-29 — The holder of a computer's connection is left out (security reading of consumer accounts phase 9).
 *   2026-12-30 — PUT /v1/portfolio/upload with a raw body asks the sign-in and the permission again when the
 *     page has arrived, and stores it only while the accounts it is for stand.
 *   2026-12-27 — The data and open routes name the reader, so an owner still opens a page a moderator
 *     decided against (consumer accounts phase 5).
 *   2026-12-26 — GET /v1/portfolio/data/:username says the same for a page switched off and for an account
 *     that does not exist.
 *   2026-12-26 — GET /v1/portfolio/members lists the members whose page the caller may open (security review
 *     U4-6; Jouni, 2026-12-26).
 *   2026-12-26 — Security review portion 64. GET /v1/portfolio/catalog gives an ecosystem app and a visitor
 *     from another node an empty list. PUT /v1/portfolio/upload counts a raw body while it is read.
 *   2026-12-26 — A page that does not fit in the account's file quota answers 413 QUOTA_EXCEEDED.
 *   2026-12-26 — GET /v1/portfolio/config answers the settings in force, and an upload's writer is noted
 *     for the bytes it wrote (security review U9).
 *   2026-12-23 — GET /v1/portfolio/data/:username decides the AI label of a page that opens for anyone as
 *     public (serve-portfolio.ts pageSurface; security review portion 38, coherence C1).
 *   2026-11-13 — portfolioStandaloneUrl moves unchanged to services/portfolio/standalone-url.ts and is
 *     re-exported here, so the home state service no longer imports a route file (structure
 *     programme 2026-11, unit 4).
 *   2026-11-12 — GET and POST /v1/portfolio/:username/access-request: a person the page refuses
 *     because it is opened to one organism's members asks that organism's owners for access
 *     (routes/access-request.ts). resolvePublishedPortfolio and PortfolioResolution move unchanged
 *     to services/portfolio-record/published.ts and are re-exported here.
 *   2026-10-31 — PUT /v1/portfolio/upload by a writer without memory:read files the owner's question
 *     whether the page may read their memory, and answers it as memory_read; GET /v1/portfolio/data
 *     tells the owner viewer_reads_memory and memory_read_request (services/portfolio-read-hold.ts; audit H-9).
 *   2026-10-31 — PUT /v1/portfolio/config stores a truthy `enabled` (1, "yes") as true before the
 *     publish gate, so it asks the gate as true does (secaudit 2026-10-31 inv-10).
 *   2026-10-24 — PUT /v1/portfolio/config and PUT /v1/portfolio/upload refuse the shared anonymous
 *     principal with refuseAnonymousPrincipal: the page is a public page of the account, outside the
 *     anonymous/ namespace (secaudit2026oct22, routes/auth.ts:anonymous-mint:writes-outside-anonymous-namespace).
 *   2026-10-21 — isAuthenticated asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.14.0 — 2026-10-18 — Who may open the page (plan doc-mvcn6c7e4e5q, V3.10): PUT /v1/portfolio/config
 *     and the JSON PUT /v1/portfolio/upload take `access` (anyone, signed-in, organism:<id>; an organism
 *     the setter is not an active member of is refused before any write); opening a page that is on to
 *     anyone passes the publish gate; GET /v1/portfolio/config answers `access`; GET
 *     /v1/portfolio/data/:username answers 401/403 to a caller the page does not open for; new
 *     POST /v1/portfolio/:username/open answers the address with a page grant (routes/page-open.ts).
 *   v1.13.0 — 2026-10-18 — The publish gate (plan doc-mvcn6c7e4e5q, V4): PUT /v1/portfolio/config with
 *     `enabled: true` and PUT /v1/portfolio/upload with `enable: true`, by a caller the owner is asked
 *     about, store everything but the switch and answer 202 with `publish_request`
 *     (services/portfolio-publish-gate.ts). The keys, the identities and the switch writes moved to
 *     services/portfolio-config.ts by pure extraction; the PUT config write is mergePortfolioConfig.
 *   v1.12.0 — 2026-10-17 — SECURITY: portfolio/index.html is stored with visibility 'owner'. The
 *     origin serves the page from storage when the switch is on; the public file answered at
 *     /v1/pub for a page taken off the web (plan doc-mvcn6c7e4e5q, V0.3; migration 0103 for
 *     stored pages). GET /v1/portfolio/config's `html.url` is read by the owner's session.
 *   v1.11.0 — 2026-10-08 — writePortfolioHtml takes the writer and records the page's AI provenance
 *     (an agent's page is stamped model-written, a person's is not); resolvePublishedPortfolio names
 *     the record, and the portfolio origin serves its marks with the page.
 *   v1.10.1 — 2026-10-05 — The file's workspace binding goes to fileTarget (secaudit 2026-10, DATA-4).
 *   v1.10.0 — 2026-10-03 — `enable: true` on the JSON upload (and on the MCP tool) switches the page
 *     on unless the owner switched it off; the answer carries `served`. A card an AI published was
 *     stored and answered 404 for anyone who never pasted a mat. Without `enable`, nothing changes.
 *   v1.9.0 — 2026-09-29 — TARGET-082 review: the catalog's images pass the caller's reader too.
 *   v1.8.0 — 2026-09-29 — TARGET-082 V4: the catalog's memory entries pass the caller's ContentReader
 *     (presentMemories) before a preview is cut from a value.
 *   v1.7.1 — 2026-09-24 — /v1/portfolio/members reads services/portfolio-members.ts (moved there
 *     unchanged, so the /v1/members page body can use the same list).
 *   v1.7.0 — 2026-09-03 — GET /v1/portfolio/config also says where the stored page IS: `html`
 *     carries the public-file address of portfolio/index.html, its size and when it was stored, or
 *     null when no page has been made. The Portfolio tab previews the page and reads its title from
 *     that address, and it works for a page taken off the web too, since the public reader
 *     (data/:username) refuses those and the file itself does not move.
 *   v1.6.0 — 2026-08-10 — PUT /v1/portfolio/upload also accepts application/json { html }. The
 *     raw text/html body is what a browser sends and what this route was built for, but the
 *     connector has one JSON dispatch point for every request, so an agent served locally could
 *     not reach this route at all — which is why aimeat_portfolio_publish reached the agent
 *     surface with no connector half. Raw uploads behave exactly as before.
 *   v1.5.0 — 2026-08-09 — PUT /v1/portfolio/config MERGES onto the stored config instead of
 *     replacing it. A partial PUT from any surface silently dropped every field it did not
 *     send; the welcome-mat path next door has always merged, and the two disagreeing is how
 *     one would eventually erase the other's work.
 *   v1.4.1 — 2026-08-08 — /v1/portfolio/members looks in every identity a portfolio can live
 *     under, not just the owner's first agent. v1.4.0 moved agentless writes to the GHII but left
 *     this listing keyed on the first agent, so an account without an agent had a portfolio that
 *     was published and served yet appeared on no list — and an account that made its mat before
 *     connecting an agent stayed invisible afterwards too.
 *   v1.4.0 — 2026-08-07 — The portfolio no longer requires an agent (remake phase 2). The welcome
 *     mat IS the portfolio and is made BEFORE the first agent, so the 400 NO_AGENT on upload/config
 *     would have blocked the entire new path, and resolvePublishedPortfolio's `no_agent` refusal
 *     would have made the first thing anyone builds here invisible. Writes go to the first agent
 *     when there is one (old path unchanged) and to the owner's GHII when there is not; reads try
 *     every identity, so a mat made before an agent stays visible after one arrives.
 *   v1.3.0 — 2026-07-16 — catalog builds file lists via listStorageFilesForOwners (one IN
 *     query for all agents, was listStorageFiles per agent twice).
 *   v1.2.0 — 2026-07-03 — data/:username returns owner_gaiis (bridge allowlist for the
 *     viewer's fetch proxy); viewer_authenticated no longer counts the anonymous-mode
 *     shared identity as authenticated.
 *   v1.1.0 — 2026-07-03 — Catalog memories entries carry the owning gaii so the builder
 *     can compose anonymous public-read URLs (/v1/memory/:gaii/:key) into the prompt.
 *   v1.0.0 — 2026-03-06 — Initial portfolio API.
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, optionalAuth, requireScope, requireRole, askSignInAgain, stillAdmitted } from '../auth/middleware.js';
import { accountReadOnlyGuard } from '../middleware/account-read-only-guard.js';
import { fileAccountsNow } from '../services/stored-files/accounts.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal, refuseAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { emitChange } from '../services/event-bus.js';
import { listMembersFor } from '../services/portfolio/members.js';
import { readerFor } from '../services/classification/reader.js';
import { presentMemories } from '../services/classification/present-memory.js';
import { fileTarget } from '../services/classification/labels.js';
import { loadServedProvenance, provenanceItemBlock } from '../services/ai/provenance-marks.js';
import { pageSurface } from './serve-portfolio.js';
import { resolveIdentity, isForeignPrincipal } from '../utils/gaii.js';
import { isNodeAccount } from '../services/audience.js';
import { parsePageAccessInput, pageAccessOf, pageNeedsSignIn, mayOpenPage } from '../services/page/access.js';
import { answerPageOpen } from './page-open.js';
import { answerAccessRequest, answerAccessRequestState, type AccessRequestTarget } from './access-request.js';
import { portfolioAccessTarget } from '../services/organism-join-requests/access-targets.js';
import { resolvePublishedPortfolio } from '../services/portfolio-record/published.js';
import { portfolioStandaloneUrl } from '../services/portfolio/standalone-url.js';
import { validateBody } from '../models/schemas.js';
import { AccessRequestBody } from '../models/write-body-schemas.js';
import {
  PORTFOLIO_HTML_KEY, portfolioWriteGaii, portfolioReadGaiis, switchPortfolioOnUnlessTurnedOff,
  mergePortfolioConfig, portfolioConfigInForce,
} from '../services/portfolio-record/config.js';
import { callerOf } from '../middleware/caller.js';
import { portfolioRaiseAsk, filePortfolioAsk } from '../services/portfolio/publish-gate.js';
import { publishAskedFields, askedStatus } from '../services/app/publish-gate.js';
import { notePortfolioWriter, portfolioReadHold } from '../services/portfolio/read-hold.js';
import { writePortfolioHtml } from '../services/portfolio/page-write.js';
import { withoutAnchors } from '../services/agent-record/anchor.js';

export { resolvePublishedPortfolio, type PortfolioResolution } from '../services/portfolio-record/published.js';
// The standalone address lives in services/portfolio/standalone-url.ts, so a service builds it
// without importing this route file; re-exported for every importer of this file.
export { portfolioStandaloneUrl };

// The keys, the identities and the switch writes live in services/portfolio-record/config.ts (a service
// switches the page on too); re-exported here for every importer of this file.
export {
  PORTFOLIO_HTML_KEY, PORTFOLIO_CONFIG_KEY, portfolioWriteGaii, portfolioReadGaiis, switchPortfolioOnUnlessTurnedOff,
} from '../services/portfolio-record/config.js';

// resolvePublishedPortfolio (username → published page and owner identities) lives in
// services/portfolio-record/published.ts since 2026-11-12, so a service reads it without importing this
// route file; it is re-exported above for every importer of this file.

// writePortfolioHtml lives in services/portfolio/page-write.ts since 2026-11-13, so the MCP publish
// tool calls it without importing this route file; re-exported here for every importer of this file.
export { writePortfolioHtml };

export function portfolioRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** The `access` a write carries (services/page/access.ts), checked for its setter; null when absent. */
  const accessInput = async (req: Request, body: Record<string, unknown>) => (!('access' in body) ? null
    : parsePageAccessInput(storage, body.access, { identity: resolveIdentity(req.auth!, config.nodeId), federated: isForeignPrincipal(req.auth) }));

  /** For the owner: whether the page may read their memory through them now (audit H-9). Others: nothing. */
  const ownerReadField = async (isOwner: boolean, ownerName: string) => {
    if (!isOwner) return {};
    const held = await portfolioReadHold({ storage, config }, ownerName);
    return held ? { viewer_reads_memory: false, memory_read_request: held.request_id } : { viewer_reads_memory: true };
  };

  /**
   * GET /v1/portfolio/catalog
   * Returns all publishable content for the authenticated user.
   * Used by the portfolio builder wizard to populate checkboxes.
   */
  router.get('/v1/portfolio/catalog', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const ownerName = req.auth!.owner;
    const caller = callerOf(req, config.nodeId, storage);
    // The list is made of the owner's own records. An ecosystem app is limited to its own namespace and the
    // areas the owner granted, and a visitor from another node has no account here, so neither is given any
    // of it, as the memory list gives them none (routes/memory/crud.ts, ownerScope).
    const agents = caller.visitor || caller.kind === 'ecosystem' ? [] : await storage.getAgentsByOwner(ownerName);
    if (!agents.length) {
      res.json(success(config.nodeId, { images: [], apps: [], boards: [], cortex: [], memories: [] }));
      return;
    }

    // One IN query for all agents' file metadata (was listStorageFiles per agent, twice over).
    const filesByAgent = await storage.listStorageFilesForOwners(agents.map(a => a.gaii));
    // The files the catalog offers pass the caller's classification reader, as its memory entries do.
    const fileReader = readerFor({ storage, config }, req.auth);

    // Gather images from storage files
    const images: Array<{ key: string; gaii: string; mimeType: string; size: number; url: string; tags: string[] }> = [];
    for (const agent of agents) {
      const files = await fileReader.show(filesByAgent[agent.gaii] ?? [], f => fileTarget(f.ownerGaii, f.key, f.workspaceRef));
      for (const f of files) {
        if (f.mimeType.startsWith('image/')) {
          images.push({
            key: f.key,
            gaii: agent.gaii,
            mimeType: f.mimeType,
            size: f.size,
            url: `/v1/pub/${encodeURIComponent(agent.gaii)}/${encodeURIComponent(f.key)}`,
            tags: f.tags || [],
          });
        }
      }
    }

    // Gather apps
    const apps: Array<{ owner: string; filename: string; size: number; url: string }> = [];
    for (const agent of agents) {
      const files = filesByAgent[agent.gaii] ?? [];
      for (const f of files) {
        if (f.key.startsWith('apps/') && !f.key.startsWith('apps/screenshots/') && f.visibility === 'public') {
          apps.push({
            owner: agent.owner,
            filename: f.key.slice(5),
            size: f.size,
            url: `/v1/apps/${encodeURIComponent(agent.owner)}/${encodeURIComponent(f.key.slice(5))}`,
          });
        }
      }
    }

    // Gather boards owned by user
    const allBoards = await storage.listBoards();
    const myBoards = allBoards.filter(b => agents.some(a => a.gaii === b.ownerGaii));
    const boards = myBoards.map(b => ({
      id: b.id,
      name: b.name,
      visibility: b.visibility,
    }));

    // Gather cortex extensions installed by user
    let cortex: Array<{ name: string; description: string; version: string; tags: string[]; componentTypes: string[] }> = [];
    if (config.cortexEnabled) {
      const allExt = await storage.listCortexExtensions({ namespace: ownerName });
      cortex = allExt.map(e => ({
        name: e.name,
        description: e.description,
        version: e.version,
        tags: e.tags,
        componentTypes: [...new Set(e.components.map(c => c.type))],
      }));
    }

    // Gather public/owner memory entries (exclude system keys). gaii identifies the
    // record's owning identity — the builder needs it to compose the anonymous
    // public-read URL (/v1/memory/:gaii/:key) for the generated portfolio.
    const memories: Array<{ key: string; gaii: string; visibility: string; tags: string[]; preview: string }> = [];
    // One IN query for all agents' memory (was listMemory per agent). Records carry ownerGaii.
    // Only the records the builder could list pass the classification check, and it runs before a
    // preview is cut, so a record the caller may not see gives no preview either.
    const mems = await presentMemories(readerFor({ storage, config }, req.auth),
      (await storage.listMemoryForOwners(agents.map(a => a.gaii))).filter(m => m.visibility !== 'private' && !m.key.startsWith('_sys.')));
    for (const m of mems) {
      // Extract a short text preview from the value
      let preview = '';
      if (typeof m.value === 'string') {
        preview = m.value.slice(0, 120);
      } else if (m.value && typeof m.value === 'object') {
        const v = m.value as Record<string, unknown>;
        // Try common text fields: description, summary, title, text, content
        for (const f of ['description', 'summary', 'title', 'text', 'content', 'name']) {
          if (typeof v[f] === 'string' && v[f]) { preview = (v[f] as string).slice(0, 120); break; }
        }
        if (!preview) preview = JSON.stringify(m.value).slice(0, 120);
      }
      memories.push({ key: m.key, gaii: m.ownerGaii, visibility: m.visibility, tags: m.tags || [], preview });
    }

    res.json(success(config.nodeId, {
      images: images.slice(0, config.portfolioMaxImages * 2),
      apps,
      boards,
      cortex,
      memories,
    }));
  });

  /**
   * GET /v1/portfolio/members
   * Public showcase: node members (owners) who have PUBLISHED a portfolio (portfolio.config.enabled) that
   * the caller may open: a page kept to signed-in people or to one organism is listed to them only.
   * Cached briefly — listing all owners + reading each portfolio.config is O(owners). Doubles as the
   * node's "discover people here" list. The listing lives in services/portfolio/members.ts.
   */
  router.get('/v1/portfolio/members', optionalAuth(), async (req, res) => {
    const members = await listMembersFor(storage, config, req.auth);
    res.json(success(config.nodeId, { members, total: members.length }));
  });

  /**
   * GET /v1/portfolio/config
   * Returns the user's portfolio configuration from memory.
   */
  router.get('/v1/portfolio/config', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const ownerName = req.auth!.owner;
    // Read across every identity this owner's portfolio could live under: the mat is written
    // under the GHII before any agent exists, and must stay visible once one does.
    // The settings in force, the ones the page is served by (services/portfolio-record/config.ts).
    const candidates = await portfolioReadGaiis(storage, ownerName, config.nodeId);
    const value = await portfolioConfigInForce(storage, candidates);
    // The stored page itself, wherever it lives. Metadata only: the tab fetches the bytes from the
    // public-file address when it previews, and a config read stays a config read.
    let html: { url: string; size_kb: number; stored_at: string } | null = null;
    for (const gaii of candidates) {
      const meta = await storage.getStorageFileMeta(gaii, PORTFOLIO_HTML_KEY);
      if (meta) {
        html = {
          url: `/v1/pub/${encodeURIComponent(gaii)}/${PORTFOLIO_HTML_KEY}`,
          // Whole kilobytes, rounded up: a 300-byte page is "1 kB", never "0 kB".
          size_kb: Math.ceil(meta.size / 1024),
          stored_at: meta.createdAt,
        };
        break;
      }
    }
    res.json(success(config.nodeId, {
      config: value,
      // Who may open the page: 'anyone', 'signed-in' or 'organism:<id>' (services/page/access.ts).
      access: pageAccessOf(value?.access),
      // Where the portfolio is (or would be) served standalone — null when the
      // portfolio origin is disabled or the username isn't a valid DNS label.
      standalone_url: portfolioStandaloneUrl(config, ownerName),
      html,
    }));
  });

  /**
   * PUT /v1/portfolio/config
   * Saves the user's portfolio configuration to memory.
   *
   * MERGES onto what is already stored. It used to write the body as the whole value, so any other
   * surface that PUTs a partial config silently dropped every field it did not happen to send —
   * the welcome-mat path next door (routes/home/welcome-mat.ts) has always merged, and this generic
   * route disagreeing with it is how one of them would eventually erase the other's work. A caller
   * that wants a field GONE sends it as null rather than omitting it.
   */
  router.put('/v1/portfolio/config', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req, res) => {
    const ownerName = req.auth!.owner;
    const target = await portfolioWriteGaii(storage, ownerName, config.nodeId);
    let body = (req.body ?? {}) as Record<string, unknown>;
    // Who may open the page (plan doc-mvcn6c7e4e5q, V3.10): read and checked before the first write.
    const access = await accessInput(req, body);
    if (access && 'refusal' in access) {
      res.status(access.refusal.status).json(error(config.nodeId, access.refusal.code, access.refusal.message));
      return;
    }
    if (access) body = { ...body, access: access.store };
    // The publish gate (plan doc-mvcn6c7e4e5q, V4): switching the page on, or opening a page that is on
    // to anyone, makes it public. A caller the node asks the owner about saves the rest of the config
    // without that one field, and the request for it is filed after the write.
    // The page reader serves on any truthy switch (resolvePublishedPortfolio), so a truthy one is
    // stored as true and the gate decides on what is served (secaudit 2026-10-31 inv-10).
    if (body.enabled && body.enabled !== true) body = { ...body, enabled: true };
    const enabled = body.enabled === true ? true : body.enabled === false ? false : undefined;
    const gate = enabled === true || access
      ? await portfolioRaiseAsk({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app, ownerName,
        { overridesOff: true, enabled, ...(access ? { access: access.store } : {}) })
      : { kind: 'go' as const };
    if (gate.kind === 'refused') {
      res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
      return;
    }
    if (gate.kind === 'ask') body = Object.fromEntries(Object.entries(body).filter(([k]) => k !== gate.change.field));
    await mergePortfolioConfig(storage, target, body);
    const asked = gate.kind === 'ask' ? await filePortfolioAsk({ storage, config }, ownerName, gate) : undefined;
    res.status(askedStatus(asked, 200)).json(success(config.nodeId, { saved: true, ...publishAskedFields(asked) }));
    emitChange('portfolio');
  });

  /** What PUT /v1/portfolio/upload asks of its caller before a raw body, asked again after it. */
  const stillMayUpload = [askSignInAgain(), accountReadOnlyGuard(config.nodeId, () => storage), refuseAnonymousPrincipal(), requireScope('storage:write')];

  /**
   * PUT /v1/portfolio/upload
   * Upload portfolio HTML file (owner auth, stores under agent's storage).
   * Two content types, one behaviour: `text/html` with the document as the raw body (what the
   * browser sends), or `application/json` with `{ "html": "..." }`.
   */
  router.put('/v1/portfolio/upload', requireAuth(), refuseAnonymousPrincipal(), requireScope('storage:write'), async (req, res) => {
    const ownerName = req.auth!.owner;
    // Read before a raw body: the page is stored only while the accounts it is for stand.
    const accounts = await fileAccountsNow(storage, `${ownerName}@${config.nodeId}`, resolveIdentity(req.auth!, config.nodeId));

    const contentType = req.headers['content-type'] ?? '';
    const isJson = contentType.includes('application/json');
    if (!contentType.includes('text/html') && !isJson) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'Content-Type must be text/html (raw body) or application/json with an "html" field'));
      return;
    }

    const maxBytes = (config.portfolioMaxSizeKb ?? 512) * 1024;
    let size = 0;
    let fileData: Buffer;
    if (isJson) {
      // The JSON door is what an agent can actually reach. The connector speaks JSON over one
      // dispatch point, including the tunnel, so a raw text/html PUT is not a request it can make
      // — and aimeat_portfolio_publish sat on the agent surface with no connector half because of
      // it. Same shape as aimeat_company_portfolio_publish, which has taken { html } all along.
      const html = (req.body as { html?: unknown } | undefined)?.html;
      if (typeof html !== 'string' || html.length === 0) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'html is required and must be a non-empty string'));
        return;
      }
      fileData = Buffer.from(html, 'utf8');
      size = fileData.length;
    } else {
      // The page limit is asked while the body is read, as POST /v1/storage asks its own: what comes past
      // it is read and dropped, so nothing over the limit is held and the refusal reaches the client.
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk as Buffer;
        size += b.length;
        if (size <= maxBytes) chunks.push(b); else chunks.length = 0;
      }
      fileData = Buffer.concat(chunks);
    }
    if (size > maxBytes) {
      res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED', `File exceeds ${config.portfolioMaxSizeKb ?? 512}KB limit`));
      return;
    }
    // What was asked before a raw body is asked again now that it is here, with the same answers. JSON was
    // read before the sign-in was asked.
    if (!isJson && !(await stillAdmitted(req, res, stillMayUpload))) return;
    // The NO_AGENT refusal that used to stand here is gone (11-avoimet-kysymykset.md): under the
    // remake the welcome mat IS the portfolio and it comes BEFORE the first agent, so the check
    // would have blocked the whole path. An owner who has an agent still writes under it. Asked after the
    // body, so the page does not go under an agent removed while it arrived.
    const target = await portfolioWriteGaii(storage, ownerName, config.nodeId);

    // The JSON body is the agent's road (the connector's aimeat_portfolio_publish). `enable: true`
    // switches the page on, as the node's MCP tool does; without it the file and the switch stay two
    // acts. A browser upload keeps the Portfolio tab's own switch.
    const asksOn = isJson && (req.body as { enable?: unknown } | undefined)?.enable === true;
    // Who may open the page, on the JSON body (V3.10): checked before the page is written.
    const access = isJson ? await accessInput(req, (req.body ?? {}) as Record<string, unknown>) : null;
    if (access && 'refusal' in access) {
      res.status(access.refusal.status).json(error(config.nodeId, access.refusal.code, access.refusal.message));
      return;
    }
    // The publish gate (V4): switching a page on that was never switched, or opening a page that is on to
    // anyone, makes it public. Asked before the page is written, so a refusal stores nothing; on an ask
    // the page is stored and the one change waits.
    const gate = asksOn || access
      ? await portfolioRaiseAsk({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app, ownerName,
        { overridesOff: false, ...(asksOn ? { enabled: true } : {}), ...(access ? { access: access.store } : {}) })
      : { kind: 'go' as const };
    if (gate.kind === 'refused') {
      res.status(gate.status).json(error(config.nodeId, gate.code, gate.message));
      return;
    }
    const enable = asksOn && !(gate.kind === 'ask' && gate.change.field === 'enabled');

    const stored = await writePortfolioHtml({ storage, config }, target, fileData,
      { principal: resolveIdentity(req.auth!, config.nodeId), pipeline: 'rest.portfolio.upload' }, accounts);
    if (!stored.ok) {
      res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED', stored.reason));
      return;
    }
    // A writer without memory:read: the page reads the owner's memory once the owner allows it (audit H-9).
    const readAsk = await notePortfolioWriter({ storage, config }, ownerName, callerOf(req, config.nodeId, storage), req.auth?.app, fileData);
    if (access && !(gate.kind === 'ask' && gate.change.field === 'access')) await mergePortfolioConfig(storage, target, { access: access.store });
    const served = isJson ? await switchPortfolioOnUnlessTurnedOff(storage, config.nodeId, ownerName, target, enable) : undefined;
    const asked = gate.kind === 'ask' ? await filePortfolioAsk({ storage, config }, ownerName, gate) : undefined;

    res.status(askedStatus(asked, 200)).json(success(config.nodeId, {
      uploaded: true, sizeKb: Math.round(fileData.length / 1024),
      ...(served === undefined ? {} : { served }),
      ...publishAskedFields(asked),
      ...(readAsk ? { memory_read: publishAskedFields(readAsk) } : {}),
    }));
    emitChange('portfolio');
  });

  /**
   * GET /v1/portfolio/data/:username
   * Returns public portfolio data for a user (no auth required for public, auth for gated sections).
   */
  router.get('/v1/portfolio/data/:username', optionalAuth(), async (req, res) => {
    const username = req.params.username as string;
    const resolved = await resolvePublishedPortfolio(storage, username, isNodeAccount(req.auth) ? req.auth!.owner : undefined);
    if (!resolved.ok) {
      // One answer for a page switched off and for no such account: whether it was made is its owner's.
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No portfolio is open at "${username}"`));
      return;
    }

    // Anonymous-mode note: optionalAuth injects a truthy shared identity
    // (anonymous: true) — a bare !!req.auth would report every visitor as
    // authenticated. The viewer uses this flag for the portfolio auth bridge.
    const isAuthenticated = !!req.auth && !isAnonymousPrincipal(req.auth);
    const isOwner = isAuthenticated && req.auth?.owner === username;

    // Who may open the page (services/page/access.ts, V3.10): the same decision the portfolio origin
    // makes, read here with the caller's own session. The owner always reads their page.
    const access = resolved.portfolioConfig.access;
    if (!isOwner && pageNeedsSignIn(config, access) && !(await mayOpenPage(storage, config, access, req.auth))) {
      const account = isNodeAccount(req.auth);
      res.status(account ? 403 : 401).json(error(config.nodeId, account ? 'ACCESS_DENIED' : 'SIGN_IN_REQUIRED', account
        ? 'This page opens for the people its owner chose, and you are not among them.'
        : 'This page opens for signed-in people only. Sign in and open it again.'));
      return;
    }

    res.json(success(config.nodeId, {
      username,
      display_name: resolved.ghii.displayName,
      bio: resolved.ghii.bio,
      avatar: resolved.ghii.avatar,
      has_html: !!resolved.html,
      portfolio_html: resolved.html,
      // How the page was made (`ai_provenance`), when it names a record, so a viewer can show the label.
      ...provenanceItemBlock(await loadServedProvenance(storage, config, resolved.aiProvenanceId, pageSurface(config, access))),
      viewer_authenticated: isAuthenticated,
      viewer_is_owner: isOwner,
      // Whether the viewer's fetch bridge reads records for the page with the viewer's session. False for
      // the owner while a page a writer without memory:read wrote waits for the owner (audit H-9): the
      // page reads what anyone signed out reads, and memory_read_request is the question that asks.
      ...(await ownerReadField(isOwner, username)),
      // Identities whose memory records the viewer's fetch bridge may proxy on
      // behalf of the portfolio iframe (GHII + all agent GAIIs of this owner) —
      // the allowlist that keeps the bridge from reading anyone else's records.
      owner_gaiis: [resolved.ghii.ghii, ...withoutAnchors(resolved.agents).map(a => a.gaii)],
      // Standalone-origin URL (<username>.portfolio.<apex>) when the portfolio
      // origin is enabled and the username is a usable DNS label; null otherwise.
      standalone_url: portfolioStandaloneUrl(config, username),
    }));
  });

  /**
   * POST /v1/portfolio/:username/open
   * The address that opens a welcome page needing a sign-in (V3.10), for the signed-in person: the
   * portfolio origin with a one-hour page grant, or the apex page on a node without that origin
   * (it reads the page with the person's session). routes/page-open.ts answerPageOpen decides.
   */
  router.post('/v1/portfolio/:username/open', requireAuth(), requireRole('owner'), async (req, res) => {
    const username = req.params.username as string;
    const resolved = await resolvePublishedPortfolio(storage, username, isNodeAccount(req.auth) ? req.auth!.owner : undefined);
    if (!resolved.ok || !resolved.html) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No page here.'));
      return;
    }
    const ownerName = resolved.ghii.username;
    await answerPageOpen(req, res, config, storage, {
      ref: { kind: 'portfolio', owner: ownerName }, access: resolved.portfolioConfig.access, ownerName,
      url: portfolioStandaloneUrl(config, ownerName),
      apexUrl: `${config.baseUrl.replace(/\/+$/, '')}/v1/portfolio/${encodeURIComponent(ownerName)}`,
    });
  });

  /**
   * GET and POST /v1/portfolio/:username/access-request
   * A person the welcome page refuses because it is opened to one organism's members asks that
   * organism's owners for access; GET says what the refusal page shows them (routes/access-request.ts).
   * The label the approver reads is the page owner's account name.
   */
  const pageAccessTarget = async (req: Request, res: Response): Promise<AccessRequestTarget | null> => {
    const target = await portfolioAccessTarget(storage, req.params.username as string);
    if (!target) res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No page here.'));
    return target;
  };
  router.get('/v1/portfolio/:username/access-request', requireAuth(), requireRole('agent'), requireScope('social:write'), async (req, res) => {
    const target = await pageAccessTarget(req, res);
    if (target) await answerAccessRequestState(req, res, config, storage, target);
  });
  router.post('/v1/portfolio/:username/access-request', requireAuth(), requireRole('agent'), requireScope('social:write'), validateBody(AccessRequestBody, config.nodeId), async (req, res) => {
    const target = await pageAccessTarget(req, res);
    if (target) await answerAccessRequest(req, res, config, storage, target);
  });

  return router;
}
