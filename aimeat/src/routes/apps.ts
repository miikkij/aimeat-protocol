/**
 * @file apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App Catalog routes -- single-file HTML apps with manifest, version
 *   history, search, screenshot, and access-code-gated download. Apps are stored
 *   in the dedicated apps table. Each publish auto-increments the version number;
 *   old versions are preserved. Screenshots use the storage system with key prefix
 *   `apps/screenshots/`. Route handlers live in sibling modules under ./apps/
 *   (registered in original declaration order — Express matches top-to-bottom).
 * @structure
 *   - appsRouter() -- main router factory + the shared canonicalOwner closure
 *   - apps/catalogue-admin.ts -- GET /v1/apps + /v1/admin/apps operator moderation
 *   - apps/read.ts -- versions, forks, lineage, screenshot GET/POST/DELETE, download
 *   - apps/publish.ts -- POST /v1/apps (inline/presigned publish/update)
 *   - apps/drafts.ts -- draft save/preview-token/discard/publish-draft
 *   - apps/fork-manage.ts -- fork, PATCH, DELETE
 *   - apps/helpers.ts -- appOriginUrl + CanonicalOwner type
 * @version-history
 *   2026-12-16 -- registerAppIconRoutes takes canonicalOwner, so the icon read asks the app read's hide
 *     gate (security review portion 22, C1).
 *   v1.0.0 -- pre-2026-05 -- Initial app catalog with versions, manifest, search
 *   v1.1.0 -- 2026-05-29 -- Add strict base64 validation to POST /v1/apps inline
 *     content path. Buffer.from(str, 'base64') silently dropped non-base64 chars
 *     and accepted raw HTML, yielding successful publishes with tiny garbage
 *     payloads served as 200 to downloaders. Now rejects with 400 INVALID_INPUT
 *     before storage write.
 *   v1.2.0 -- 2026-06-05 -- GET download tolerates the legacy full-GHII owner
 *     segment (owner@node) by retrying the lookup with the bare prefix, so links
 *     shared before ownerName normalization still resolve. Fix /versions and
 *     /screenshot routes: they scanned per-agent GAII buckets, but apps + their
 *     screenshots live in the owner's GHII bucket, so both 404'd for every app
 *     published under the current scheme. Now resolve the row via
 *     getAppByOwnerName() and read that bucket directly.
 *   v1.3.0 -- 2026-06-09 -- Canonicalize the owner before computing the storage
 *     bucket in publish/patch/delete (canonicalOwner): strip any @node suffix
 *     and resolve to the owner's GHII. The raw `owner` claim varies by identity
 *     form (dashboard bare name vs MCP/PAT full GHII), which forked the same
 *     owner's app into two buckets with independent version counters. The
 *     startup mergeForkedAppBuckets() migration consolidates pre-existing forks.
 *   v1.4.0 -- 2026-06-16 -- Record a public-activity-feed event on publish/update.
 *   v1.5.0 -- 2026-06-20 -- H-2: when the app origin is provisioned (config.appOriginEnabled),
 *     301-redirect apex inline (runnable) app requests to the isolated app origin
 *     (appOriginUrl: assigned subdomain, else apps.<apex>/<owner>/<file>).
 *   v1.6.0 -- 2026-06-20 -- Add POST /v1/apps/:owner/:filename/screenshot: set/replace an app's
 *     screenshot without re-publishing (owner OR operator). Backs the screenshot worker + manual
 *     override. createStorageFile upserts, so it overwrites any existing screenshot.
 *   v1.7.0 -- 2026-06-20 -- Require a non-empty description when publishing a NEW app (so the
 *     catalogue + landing wall always have one); on an update, carry the existing description
 *     forward when omitted so a re-publish / restore never blanks it.
 *   v1.8.0 -- 2026-06-20 -- appOriginUrl auto-assigns a per-app subdomain (ensureAppSubdomain) so the
 *     apex inline 301 lands on the app's own origin → seamless SSO works with no manual subdomain step.
 *   v1.9.0 -- 2026-06-20 -- Add DELETE /v1/apps/:owner/:filename/screenshot: clear a screenshot
 *     (owner OR operator) without rendering a new one — the scheduled auto-capture job recaptures it
 *     on its next scan (DoS-safe "refresh thumbnail", no on-demand render).
 *   v1.10.0 -- 2026-06-20 -- Parked-app state: GET /v1/apps takes optionalAuth and includes the
 *     caller's own parked apps (hidden from everyone else); responses carry `parked`; PATCH accepts
 *     a `parked` boolean (now field-aware so it no longer clears access_code on a parked-only call);
 *     a re-publish inherits the existing parked state.
 *   v1.11.0 -- 2026-06-24 -- Inline-served HTML apps get a small fixed "aimeat.io · publish your
 *     own app — free" attribution badge appended (injectAimeatBadge): a shared app link is often a
 *     visitor's first contact with AIMEAT, so give them a way to the project + a publish CTA.
 *     Permanent aimeat.io mark (free hosting), idempotent, HTML-only; raw download stays byte-exact.
 *     Content-Length now reflects the injected body.
 *   v1.12.0 -- 2026-06-24 -- Operator moderation: GET /v1/admin/apps (operator) lists every app
 *     including parked + operator-hidden; POST /v1/admin/apps/:owner/:filename/moderate hides/
 *     restores an app from EVERY public surface. operator-hidden apps drop out of /v1/apps for
 *     everyone but the owner (who gets a "moderated by operator: hidden" badge and cannot lift it)
 *     and 404 on direct download for non-owner/non-operator; the flag survives a re-publish so an
 *     owner cannot re-upload to escape moderation. Responses carry operator_hidden + reason.
 *   v1.13.0 -- 2026-06-25 -- Operator hard delete: DELETE /v1/admin/apps/:owner/:filename (operator)
 *     permanently removes an app (every version + screenshot, any owner) from the node — the
 *     irreversible counterpart to the moderation hide.
 *   v1.14.0 -- 2026-07-06 -- Inline-app CSP: font-src gains 'self' so an app can @font-face fonts
 *     from its own origin's public storage (/v1/pub/...). https: already covered prod app origins
 *     but not the http://*.apps.localhost dev origin; 'self' is a tightening-style addition
 *     (same-origin only), verified against the TDR-kit font test (securitypolicyviolation on dev).
 *   v1.15.0 -- 2026-07-07 -- Fork control + provenance: POST /v1/apps/:owner/:filename/fork copies an
 *     app into the caller's catalogue behind two gates — derivative permission (owner/their agents/
 *     operator always; outsiders only when `forkable`) and the paid-app paywall — stamping
 *     manifest.forkedFrom and recording an app_forks lineage event. PATCH accepts a `forkable`
 *     boolean; it survives a re-publish; responses carry `forkable`. Replaces the old client-only
 *     read+republish fork (which had no gate or provenance).
 *   v1.16.0 -- 2026-07-07 -- Fork stats + lineage (Phase 2): listings carry a `forks` count (direct
 *     children); GET /v1/apps/:owner/:filename/forks lists the direct forks with each one's live
 *     status (public/parked/hidden/deleted); GET .../lineage returns the full cross-owner fork tree
 *     (ancestry via forkedFrom + descendants via app_forks, surviving deletions) as nodes/edges.
 *   v1.17.0 -- 2026-07-07 -- Copy-protection (Phase 3): opt-in manifest.protection
 *     (obfuscate/domainLock/watermark/noRawDownload) accepted on publish + PATCH, carried forward on
 *     re-publish, applied to inline serves via applyAppProtection; the raw download 403s when
 *     noRawDownload is set (owner/operator exempt); POST /v1/admin/apps/watermark/decode traces a
 *     leaked fingerprint. Phase 4: GET /v1/admin/apps/similar flags unattributed copies (high
 *     similarity with no fork link) + watermark hits.
 *   v1.18.0 -- 2026-07-10 -- Re-publish carries category, usesCortex and icon forward when the
 *     caller omits them (matching description/protection), so an update never silently resets the
 *     manifest to category 'utility' + empty cortex refs + no icon (TARGET-021 Aalto 1).
 *   v1.19.0 -- 2026-07-13 -- Split route handlers into sibling modules under ./apps/ (max-file-lines);
 *     pure extraction, registration order + behavior preserved.
 *   v1.20.0 -- 2026-07-16 -- Agent-Bundled Apps Slice 1: apps/agents-deploy.ts — deploy/undeploy/
 *     status for crew-defs declared under manifest.cortex.agents (owner-scoped pointer tasks).
 *   2026-08-29 -- registerLegalRoutes: the app's own legal pages and its audit log (apps/legal.ts).
 *   2026-10-18 -- registerAppNewsRoutes: GET /v1/apps/:owner/:filename/news, the version, the latest
 *     changes and, for its builders, the draft under way (apps/news.ts).
 *   2026-10-17 -- registerAppOpenRoutes: POST /v1/apps/:owner/:filename/open hands a signed-in caller
 *     the address of an app that needs a sign-in, with a grant (apps/open.ts).
 *   2026-09-28 -- registerAppConfigRoutes: the config an app declares and its owner's values (apps/app-config.ts).
 *   2026-09-08 -- canonicalOwner resolves the bucket through services/app-dev-grant.ts
 *     (ownAppScope), the one place that answers "whose app does this write land in". Pure move:
 *     this door still extracts the owner from its own `owner` claim, and with nobody else's app
 *     named the answer is the caller's own, exactly as before.
 *   2026-09-24 -- canonicalOwner and appTarget shorten the caller's `owner` claim with
 *     localAccountName: `name@node` of THIS node is still the bare name, and a visitor's home GHII
 *     stays whole, so it no longer lands in the local namesake's app bucket (secaudit 2026-09, F-1).
 *   2026-12-03 -- registerAgentFaceRoutes: PUT /v1/apps/:owner/:filename/agent-face writes the face in
 *     the app owner's record, for the connector's and the CLI's face_set (apps/agent-face.ts).
 *   2026-11-26 -- registerFreshnessRoutes: what beside the app is behind it (apps/freshness.ts).
 *   2026-12-16 -- registerMoveRoutes: an app's addresses forward to another of its owner's apps (apps/move.ts).
 *   2026-11-26 -- registerRollbackRoutes: an earlier version back in one call (apps/rollback.ts).
 *   2026-10-02 -- registerDesignSpecRoutes: the design spec beside the app (apps/design-spec.ts).
 *   2026-10-05 -- registerDesignSpecRoutes takes no appTarget: the build test moved with the handlers'
 *     logic to services/app-design-spec-ops.ts; aimeat_app_manage calls the service in place of the
 *     route over loopback HTTP (secaudit 2026-10, M6).
 *   2026-10-13 -- registerScopeAllowanceRoutes: the permissions an app kept when the node moved to 4.0
 *     (apps/scope-allowance.ts).
 *   2026-10-29 -- registerStructureRoutes: the app's structure and status, and its plan, from the first
 *     moment of building (apps/structure.ts).
 *   2026-12-12 -- registerFeedbackRoutes: the feedback people give on an app and the author's handling
 *     of it (apps/feedback.ts).
 */
import { Router } from 'express';
import { localAccountName } from '../utils/gaii.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import type { AppTargetFor, CanonicalOwner } from './apps/helpers.js';
import { resolveAppTarget, type AppDevAct } from '../services/app-rights/dev-grant.js';
import { registerCatalogueAdminRoutes } from './apps/catalogue-admin.js';
import { registerReadRoutes } from './apps/read.js';
import { registerAppIconRoutes } from './apps/icon.js';
import { registerPublishRoutes } from './apps/publish.js';
import { registerDraftRoutes } from './apps/drafts.js';
import { registerForkManageRoutes } from './apps/fork-manage.js';
import { registerLegalRoutes } from './apps/legal.js';
import { registerRoadmapRoutes } from './apps/roadmap.js';
import { registerFeedbackRoutes } from './apps/feedback.js';
import { registerAppNewsRoutes } from './apps/news.js';
import { registerDesignSpecRoutes } from './apps/design-spec.js';
import { registerAgentFaceRoutes } from './apps/agent-face.js';
import { registerRollbackRoutes } from './apps/rollback.js';
import { registerMoveRoutes } from './apps/move.js';
import { registerFreshnessRoutes } from './apps/freshness.js';
import { registerStructureRoutes } from './apps/structure.js';
import { registerAppAgentRoutes } from './apps/agents-deploy.js';
import { registerScopeAllowanceRoutes } from './apps/scope-allowance.js';
import { registerAppConfigRoutes } from './apps/app-config.js';
import { registerAppOpenRoutes } from './apps/open.js';
import { registerAdminSeoRoutes } from './admin/seo.js';

export function appsRouter(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): Router {
    const router = Router();

    // Apps are OWNER-scoped. The same owner can authenticate under different
    // identity forms: the dashboard presents the bare owner name as the `owner`
    // claim, while MCP / a Personal Access Token presents the full GHII
    // (`owner@node`). Left unnormalized, those forks the owner into two app
    // buckets with independent version counters. Strip any `@node` suffix to a
    // single bare owner name, then resolve to the owner's canonical GHII via the
    // identity table — the SAME key the startup `mergeForkedAppBuckets()`
    // migration consolidates onto, so route and migration never diverge.
    const canonicalOwner: CanonicalOwner = async (req) => {
        const rawOwner = req.auth!.owner;
        // This door's OWN extraction, unchanged: the `owner` claim is a bare name or `name@node`,
        // and it stays here because the MCP door parses a GAII instead and the two disagree about
        // which strings they accept. What they agreed on — resolve the identity record, fall back to
        // `owner@node` — is now one function, so a change to where an app lands lands in one place.
        const owner = localAccountName(rawOwner);
        const t = await resolveAppTarget(storage, config, { callerOwner: owner, act: 'draft' });
        // The own-owner branch cannot refuse, and this closure has no way to report one: every door
        // that can name a DIFFERENT owner asks `appTarget` instead, which answers with the refusal.
        return t.ok ? { owner: t.ownerName, ownerGhii: t.ownerGhii } : { owner, ownerGhii: `${owner}@${config.nodeId}` };
    };

    /**
     * WHOSE bucket does this act land in?
     *
     * The owner the request NAMES is `:owner` where the path carries one and `owner` in the body
     * where it does not; `me`, an empty value and the caller's own name all mean the same thing and
     * mean it the way they always did. Everything else is a claim on somebody else's app, and it is
     * `resolveAppTarget` that decides whether the caller holds a rung that carries this act.
     *
     * The `:owner` segment was READ AND IGNORED on the draft routes until now: whatever a client put
     * there, the draft it edited was its own. Honouring it is what makes co-development reachable
     * from a URL, and `me` stays spelled out because the legal routes already publish that spelling.
     */
    const appTarget: AppTargetFor = async (req, act: AppDevAct) => {
        const raw = String(req.params?.owner ?? (req.body as Record<string, unknown> | undefined)?.owner ?? '');
        const named = raw === 'me' ? '' : raw;
        const rawOwner = req.auth!.owner;
        const callerOwner = localAccountName(rawOwner);
        const t = await resolveAppTarget(storage, config, {
            callerOwner,
            requestedOwner: named,
            filename: String(req.params?.filename ?? (req.body as Record<string, unknown> | undefined)?.filename ?? ''),
            act,
        });
        return t.ok
            ? { ok: true as const, owner: t.ownerName, ownerGhii: t.ownerGhii, delegated: t.delegated }
            : { ok: false as const, status: t.status, code: t.code, message: t.message };
    };

    registerCatalogueAdminRoutes(router, config, storage, peers, canonicalOwner);
    registerReadRoutes(router, config, storage, canonicalOwner, appTarget);
    registerAppIconRoutes(router, config, storage, appTarget, canonicalOwner);
    registerPublishRoutes(router, config, storage, appTarget);
    registerDraftRoutes(router, config, storage, appTarget);
    registerForkManageRoutes(router, config, storage, canonicalOwner, appTarget);
    registerLegalRoutes(router, config, storage, canonicalOwner);
    registerRoadmapRoutes(router, config, storage, appTarget);
    registerFeedbackRoutes(router, config, storage);
    registerAppNewsRoutes(router, config, storage);
    registerDesignSpecRoutes(router, config, storage);
    registerAgentFaceRoutes(router, config, storage);
    registerRollbackRoutes(router, config, storage);
    registerMoveRoutes(router, config, storage);
    registerFreshnessRoutes(router, config, storage);
    registerStructureRoutes(router, config, storage);
    registerScopeAllowanceRoutes(router, config, storage);
    registerAppAgentRoutes(router, config, storage);
    registerAppConfigRoutes(router, config, storage);
    registerAppOpenRoutes(router, config, storage, canonicalOwner);
    // The operator's search-visibility surface: the node's own status, and the per-app block and
    // approval. Registered here rather than in its own mount so it reuses this router's
    // canonicalOwner closure, which is what turns an authenticated operator into a name for the
    // audit fields.
    registerAdminSeoRoutes(router, config, storage, canonicalOwner);

    return router;
}
