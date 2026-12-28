/**
 * @file apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP app management tools. Provides 6 tools for the app lifecycle: publish, list,
 *   get details, delete, list versions, and fork. Apps are single-file HTML applications stored
 *   with auto-incrementing version numbers and manifest metadata.
 * @structure
 *   - registerAppsTools() — registers all app tools on an McpServer instance
 * @usage
 *   import { registerAppsTools } from './apps.js';
 *   registerAppsTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged);
 * @version-history
 *   2026-12-28 — The content risk marks of an app's words are imported from services/content/app-words-risk.ts.
 *   2026-12-27 — aimeat_app_delete with `owner` takes the reason the app's owner is told (consumer accounts phase 5).
 *   2026-12-27 — aimeat_app_draft_save of a hidden app answers without a preview link and says why (consumer accounts phase 5).
 *   2026-12-27 — aimeat_app_list and aimeat_app_get give the content risk marks of another account's app words,
 *     the news of the app among them.
 *   2026-12-26 — The answer says who may open the app (services/app-access/access.ts openToAnswer).
 *   2026-12-26 — aimeat_app_delete with a version that names none answers INVALID_INPUT and deletes nothing;
 *     0 deleted the whole app (security review, decision U3-9).
 *   2026-12-25 — aimeat_app_get's step that added the 3.x `priceMorsels` mirror is gone; the answer is unchanged.
 *   2026-12-25 — aimeat_app_list takes its page bounds from cataloguePageBounds, which GET /v1/apps takes too.
 *   2026-12-16 — aimeat_app_list lists an app opened to signed-in people or to one organism only to the
 *     readers that audience admits, as GET /v1/apps does (services/app/catalogue-page.ts; decision 2026-12-17).
 *   2026-12-16 — aimeat_app_delete takes `owner`: the operator's agent deletes another account's app whole,
 *     through services/app/lifecycle.ts operatorDeleteApp, the function DELETE /v1/admin/apps/:owner/:filename runs.
 *   2026-12-16 — The answers name where an app is listed with `listing` alone: aimeat_app_list and
 *     aimeat_app_get drop `parked`, and the publish and draft-publish answers carry `listing`. An AI
 *     read `parked: true` on an app listed to signed-in people and told the person it was "parked".
 *   2026-12-08 — aimeat_app_get answers `stable_id`, the app's id that never changes (utils/app-id.ts).
 *   2026-11-28 — sessionIsMember and the catalogue list ask session.anonymous, the caller field that covers
 *     the minted anonymous token, in place of the two tests written by hand (secaudit2026nov26).
 *   2026-11-20 — aimeat_app_publish takes the app's name without `.html`: it updates the owner's
 *     `name.html`, and a new HTML app named without an extension is stored as `name.html`.
 *   2026-11-19 — aimeat_app_delete passes the config to deleteOwnedApp, which now removes what the app leaves.
 *   2026-11-14 — aimeat_app_list reads its page through catalogueAppPage (services/app/catalogue-page.ts),
 *     as GET /v1/apps does: own and building are refused to the anonymous credential instead of
 *     answering it an empty list (structure programme 2026-11, unit 2b, B7).
 *   2026-11-13 — aimeat_app_draft_publish reads the draft and asks the roadmap question through
 *     services/app/draft-to-publish.ts, which POST .../publish-draft calls (structure programme 2026-11, unit 2b).
 *   2026-11-13 — aimeat_app_draft_save hands mime_type to stageAppDraft, as the PUT draft route does (unit 3b).
 *   2026-11-13 — aimeat_app_publish takes toll_morsels and license_type on an inline publish, refused
 *     to a delegated builder as on POST /v1/apps (structure programme 2026-11, unit 3b).
 *   2026-10-31 — aimeat_app_publish and aimeat_app_draft_publish answer with `url`, the address to hand
 *     the person, as aimeat_app_list does. They answered with download_url first, the raw file served
 *     as an attachment, and the node chat gave a buyer that link: it downloaded the app (v28 #12).
 *   2026-10-27 — aimeat_app_publish and aimeat_app_draft_publish under a role-'app' token name that app on the version (`publishingApp`; secaudit2026oct26).
 *   2026-10-27 — aimeat_app_get and aimeat_app_list count the minted anonymous token as no member of this node, so it neither reads nor lists an app listed to members, as on REST (secaudit2026oct26, minted-anonymous-token-counted-as-member).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-19 — aimeat_app_draft_save and aimeat_app_draft_publish take `version` (the display version
 *     the draft publishes with) and pass it to the shared service; the draft save answers with the
 *     draft's `version` (wish-the-app-draft-tools-can-set-the-display-version).
 *   2026-10-18 — aimeat_app_publish and aimeat_app_draft_publish pass the publish gate's answer for the
 *     session (upload mode puts it in the signed token): a new app the node's defaults make public, by an
 *     agent without publish:public, is published unlisted and answers with `publish_request`. `caller`
 *     is required (services/app-publish-gate.ts; plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-16 — aimeat_app_get applies the app visibility rule (services/app-visibility.ts): a hidden,
 *     access-coded or unlisted app is the owner's and an operator's, a community-listed app also a
 *     member's of this node; anyone else gets the not-found answer (QA audit W15).
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-18 — aimeat_app_draft_save takes `notice` (what the draft changes), and
 *     aimeat_app_draft_publish takes the draft's notice as its roadmap line when none is given.
 *     aimeat_app_get carries `news`: the latest changes and, for a builder, the draft under way.
 *   2026-10-12 — aimeat_app_list and aimeat_app_get carry `listing` (listed, community, unlisted), and
 *     aimeat_app_list returns the apps other owners listed to the node's members.
 *   2026-10-11 — aimeat_app_get carries the deprecated `priceMorsels` mirror of the pacing amount, as the
 *     REST read does (services/app-pacing.ts presentAppManifest).
 *   2026-10-06 —aimeat_app_publish and aimeat_app_draft_save register the catalog's schema: publish
 *     takes plain `content` too, the draft takes `content` as well as content_base64 (secaudit 2026-10
 *     follow-up, Part B).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.19.0 — 2026-10-02 — design_spec_hint in the publish and draft-publish answers (services/app-design-spec.ts).
 *   v1.18.0 — 2026-09-27 — aimeat_app_versions moved into aimeat_app_manage (action "versions"), which
 *     calls services/app-versions.ts like the REST endpoint; this file read storage for it.
 *   v1.17.4 — 2026-09-27 — aimeat_app_draft_save builds its preview link with mintDraftPreview
 *     (services/app-draft-preview.ts), so it returns the app-origin URL as the REST endpoint does.
 *   v1.17.3 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.17.2 — 2026-09-26 — aimeat_app_get shows another owner's app through publicAppManifest
 *     (services/app-public-manifest.ts), the one function every door that shows a manifest to
 *     somebody other than its owner calls (secaudit 2026-09, A6-10).
 *   v1.17.1 — 2026-09-18 — `url` on aimeat_app_list and aimeat_app_get is filled on a node without
 *     an app origin as well (routes/apps/helpers.ts v1.3.0). Comments here said it was absent.
 *   v1.17.0 — 2026-09-13 — aimeat_app_publish and aimeat_app_draft_publish return
 *     `served_marks_removed` / `served_marks_note` when the HTML was a served copy, which the shared
 *     publish now stores without the node's serve marks (the developer's decision). The draft save
 *     renders the same fields from the slot, through the same servedMarksResponse the REST doors use.
 *   v1.16.0 — 2026-09-13 — aimeat_app_publish validates cortex_agents before either mode and carries
 *     them through the upload token. Upload mode had accepted them, checked nothing and published
 *     the app without its agents.
 *   v1.15.0 — 2026-09-03 — app_get carries `requires` (the dependency map).
 *   v1.14.0 — 2026-08-24 — Both publish tools return `data_map` / `data_map_hints`, so an agent
 *     publishing an app is told where the node believes that app puts things.
 *   v1.13.0 — 2026-08-11 — August 2026 audit step 8: the draft save, the draft promotion and the
 *     delete go through services/app-lifecycle.ts, the same functions the HTTP routes call. Three
 *     divergences went with the duplication. The delete removed ONE bucket and left the app's
 *     screenshot in storage with no change-log line, where the route sweeps every bucket the owner
 *     has for that filename (old publish paths left ghost rows), deletes the screenshot and logs. The
 *     draft save defaulted a new app's category to 'tool' where every other door says 'utility'. And
 *     all five tools composed the owner bucket as `owner@nodeId` by hand instead of resolving the
 *     owner's canonical GHII, which is the key routes/apps.ts addresses and the key the startup
 *     bucket-merge migration consolidates onto.
 *   v1.12.0 — 2026-08-11 — Both publish tools take `spec_token` / `spec_ack` (carried into the token
 *     in upload mode) and return `spec_check` + `app_hints`. A blocking artifact finding comes back
 *     as an error carrying the findings, so the remedy survives MCP's plain-text error channel.
 *     `buildNextSteps` moved to services/app-publish-next-steps.ts and now runs on the shared publish
 *     path — it lived here, so the agent-face and bound-skill reminder reached MCP-inline callers
 *     only, and never the presigned door this very tool recommends above 1 KB.
 *   v1.11.0 — 2026-08-09 — aimeat_app_list is an MCP App: `_meta.ui.resourceUri` names the card grid
 *     in ./apps-ui.ts, which a host that supports the extension renders inside the conversation.
 *     Moved from mcp.tool to mcp.registerTool because only the config form carries `_meta`. First
 *     use of the extension on this node, deliberately on ONE tool: the sandbox's deny-by-default
 *     CSP and the absence of a portal session are the parts worth proving before the catalogue
 *     leans on them.
 *   v1.10.0 — 2026-08-09 — aimeat_app_list and aimeat_app_get carry `url`, the app's public
 *     app-origin address (its own subdomain when it has one, else the shared path form). Both
 *     served only `download_url`, a node-relative path, so an agent asked to show someone their
 *     apps had nothing it could hand over: the address existed and the chat surface never saw it.
 *     Resolved read-only via resolveAppUrls (one subdomain-table read for the whole page) rather
 *     than appOriginUrl, which would mint a subdomain per app as a side effect of listing.
 *   v1.9.0 — 2026-08-01 — TARGET-058: aimeat_app_publish's UPLOAD mode mints its token through
 *     buildUploadMeta and carries `ai_provenance` / `ai_provenance_id` + `actor`. Phase 4 gave this
 *     tool the parameter and Phase 8 shared the publish, but the presigned branch still hand-wrote
 *     `meta: { filename, name, description, category, tags, icon, version }` — so the door the tool
 *     itself recommends for anything over 1 KB accepted a declaration, dropped it at mint, and
 *     published with `aiProvenanceId: null`. The missing `actor` blocked MINT-3 on the same branch,
 *     so neither the caller's statement nor the node's fallback stamp could reach a presigned app.
 *   v1.8.0 — 2026-08-01 — TARGET-058 Phase 8 step 0a: aimeat_app_publish and aimeat_app_draft_publish
 *     go through services/app-publish.ts, the one function the three REST doors already call. They
 *     were the fourth and fifth partial copies of the publish — no transparency lint, no quota, no
 *     change log, no announcement, no public feed, no subdomain, and a carry-forward list missing
 *     the description, tags, icon, pricing, the access code and the operator-hidden flag. Promoting
 *     a draft over MCP was consequently a way out of an operator hide.
 *   v1.7.0 — 2026-08-01 — TARGET-058 Phase 4: aimeat_app_publish and aimeat_app_draft_publish accept
 *     an `ai_provenance` declaration and go through provenanceForWrite() instead of straight to
 *     Mint-3, so an agent that DOES say how it built the app is believed about the how while the node
 *     still fills in the who, the when and the content hash. Both results echo the stored record.
 *   2026-07-19 — publish/draft_publish next_steps nudge (face+bound-skills+template hint, best-effort) (AppDev KB Phase 6)
 *   v1.0.0 — 2026-05-02 — Initial creation: 5 tools for app publish, list, get, delete, versions
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-06-20 -- aimeat_app_publish requires a description for a NEW app (carried forward
 *     on update when omitted), mirroring POST /v1/apps.
 *   v1.4.0 -- 2026-07-07 -- Add aimeat_app_fork (sanctioned, provenance-recording fork behind the
 *     forkable/paid gates); publish carries the forkable flag forward; list/get surface forkable +
 *     forked_from.
 *   v1.5.0 -- 2026-07-16 -- aimeat_app_list metrics via 2 batch queries (getAppDownloadsForApps +
 *     countAppForksForApps), was getAppDownloads + countAppForks PER app (Phase 3).
 *   v1.6.0 -- 2026-07-16 -- Agent-Bundled Apps Slice 1: aimeat_app_publish accepts cortex_agents
 *     (declarative crew-defs → manifest.cortex.agents), validated fail-loud; carried forward on
 *     update + draft save when omitted.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { appListingOf } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { publishFilename } from '../services/app-record/app-ref.js';
import { logger } from '../utils/logger.js';
import { generateUploadToken, buildUploadMeta } from '../services/upload/token.js';
import { mintDraftPreview } from '../services/app/draft-preview.js';
import { validateCortexAgents } from '../models/crew-def-schemas.js';
import { annotationsFor } from './annotations.js';
import { requirementsOf, appRef as depAppRef } from '../services/dependency-map.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { publishApp } from '../services/app/publish.js';
import { openToAnswer } from '../services/app-access/access.js';
import { servedMarksResponse } from '../services/app/serve-marks-strip.js';
import { modelResponse } from '../services/app/data-model-report.js';
import {
    appFilenameRefusal, resolveAppOwnerScope, resolveAppTargetScope, stageAppDraft, discardAppDraft,
    publishAppDraft, deleteOwnedApp,
} from '../services/app/lifecycle.js';
import { isSharedApp, levelName } from '../services/app-rights/dev-grant.js';
import { deleteAppAsStaff } from '../services/content-review/app-acts.js';
import { catalogueAppPage, cataloguePageBounds } from '../services/app/catalogue-page.js';
import { roadmapGate } from '../services/app/roadmap.js';
import { draftToPublish } from '../services/app/draft-to-publish.js';
import { draftNoticeFrom, appViewerStanding, readAppNews } from '../services/app/news.js';
import { publicAppManifest } from '../services/app/public-manifest.js';
import { appWordsOf, newsWordsOf } from '../services/app/listing-risk.js';
import { appRowsForReader, appWordsRisk } from '../services/content/app-words-risk.js';
import { resolveAppUrls } from '../services/app-address/urls.js';
import { registerAppIndexUi, APP_INDEX_UI_URI, uiToolMeta, appUiAvailable } from './apps-ui.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import { loadServedProvenance } from '../services/ai/provenance-marks.js';
import { registerAppForkTool } from './apps-fork.js';
import { readAppTollInput } from '../services/app-record/pacing.js';
import { toolError } from './tool-error.js';
import { OPERATOR_AGENT_REFUSAL } from '../services/operator/principal.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { mayViewApp } from '../services/app-access/visibility.js';
import type { CallerContext } from '../services/caller-context.js';
import { publishAskOf } from '../services/publish-requests/ask.js';
import { publishAskedFields } from '../services/app/publish-gate.js';
import { stableIdOfApp } from '../services/app-record/app-space-identity.js';

/** The address a person opens a just-published app at: the one aimeat_app_list gives, read-only. */
async function publishedAppUrl(config: AimeatConfig, storage: Storage, ownerName: string, filename: string): Promise<string | null> {
    const byApp = await resolveAppUrls(config, storage, [{ owner: ownerName, filename }]);
    return Object.values(byApp)[0] ?? null;
}

export function registerAppsTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    emitResourceListChanged: (agentGaii: string) => void,
    /** The session's caller (register-all.ts): who asks, for the app visibility rule of aimeat_app_get and the publish gate. */
    caller: () => CallerContext,
    /** The app whose grant the session's token carries, when it is a role-'app' token (services/app/published-by-app.ts). */
    publishingApp: () => string | undefined = () => undefined,
): void {

    /**
     * A refusal, rendered for the model that will read it.
     *
     * MCP has no status codes and no error envelope, so a refusal is a paragraph of text — and a
     * paragraph is exactly where a per-finding remedy gets lost. The findings are appended as JSON
     * so `pitfall` and `url` survive, and the agent can fetch the full entry instead of inferring
     * one from prose.
     */
    function refusalText(refusal: { message: string; details?: Record<string, unknown> }): string {
        if (!refusal.details) return refusal.message;
        return `${refusal.message}\n\n${JSON.stringify(refusal.details)}`;
    }

    /**
     * Whether the session is a member of this node, for an app listed to members. The minted anonymous
     * token is an agent session here (kind 'agent') and is nobody's membership, as on the REST reads
     * (services/app-access/visibility.ts; secaudit2026oct26).
     */
    function sessionIsMember(session: CallerContext): boolean {
        return !session.anonymous && !session.visitor;
    }

    // ── Tool 1: aimeat_app_publish ──
    mcp.registerTool(
        'aimeat_app_publish',
        {
            description: descriptionFor('aimeat_app_publish'),
            // The catalog's schema, the one the connector and the shell take too (secaudit 2026-10
            // follow-up, Part B): `content` is plain HTML this tool encodes, `content_base64` the same
            // already encoded, as on the other two surfaces.
            inputSchema: zodShapeFor('aimeat_app_publish'),
            annotations: annotationsFor('aimeat_app_publish'),
        },
        async ({ filename: named, owner, roadmap, content, content_base64: givenBase64, name, description, category, tags, icon, version, cortex_agents, ai_provenance, ai_provenance_id, spec_token, spec_ack, toll_morsels, license_type }) => {
            const content_base64 = givenBase64 ?? (content !== undefined ? Buffer.from(content, 'utf-8').toString('base64') : undefined);
            const agentGaii = getAgentGaii();
            // `notes` publishes over the owner's `notes.html`, and a new HTML app named without an
            // extension is stored as `notes.html` (services/app-record/app-ref.ts publishFilename). Resolved
            // before the target scope, because a development right names the stored filename.
            const filename = await publishFilename(storage, { ownerName: localAccountName(owner ?? agentGaii) }, named, 'text/html');
            // The same target the HTTP door resolves, through the same function: whose catalogue this
            // lands in, and whether a rung carries publishing into it. Composing `owner@nodeId` here
            // addressed a different bucket than routes/apps.ts for any owner whose GHII record says
            // otherwise, which is why neither surface builds that string for itself any more.
            const scope = await resolveAppTargetScope(storage, config,
                { principal: agentGaii, owner, filename, act: 'publish' });
            if (!scope) {
                return { content: [{ type: 'text' as const, text: 'Failed to parse agent GAII' }], isError: true };
            }
            if ('refusal' in scope) {
                return { content: [{ type: 'text' as const, text: scope.refusal }], isError: true };
            }
            // The pacing amount and the licence are the owner's terms, and no development right
            // carries them: refused to a delegated builder, as POST /v1/apps refuses them.
            if (scope.delegated && (toll_morsels !== undefined || license_type !== undefined)) {
                return toolError('FORBIDDEN', `You may build ${scope.ownerName}'s app, but its pacing amount and licence are theirs to set.`);
            }
            const tollIn = readAppTollInput({ toll_morsels });
            if (!tollIn.ok) return toolError(tollIn.code, tollIn.message);
            // What did this change? A warning alone, a refusal on an app somebody else helps build.
            // Asked here rather than only on the HTTP door, because this tool does not go through it.
            const road = roadmapGate({
                line: roadmap,
                shared: await isSharedApp(storage, scope.ownerName, filename),
            });
            if (!road.ok) return { content: [{ type: 'text' as const, text: road.message }], isError: true };

            const badName = appFilenameRefusal(filename);
            if (badName) {
                return { content: [{ type: 'text' as const, text: badName.refusal.message }], isError: true };
            }

            // Agent-Bundled Apps: validate declared crew-defs fail-loud — a malformed agents[]
            // rejects the publish so it never reaches a fleet. Asked BEFORE either mode, because
            // upload mode used to mint its URL first and carry nothing: the crew-def was neither
            // checked nor published, and the app went live without its agents.
            let cortexAgents: Record<string, unknown>[] | undefined;
            if (cortex_agents !== undefined) {
                const check = validateCortexAgents(cortex_agents);
                if (!check.ok) {
                    return { content: [{ type: 'text' as const, text: `Invalid cortex_agents (crew-def validation failed):\n${check.errors.join('\n')}` }], isError: true };
                }
                cortexAgents = check.agents as unknown as Record<string, unknown>[];
            }

            // --- UPLOAD MODE: no content provided, return presigned upload URL ---
            if (!content_base64) {
                const MAX_APP_SIZE = config.appMaxSizeMb * 1024 * 1024;
                const token = await generateUploadToken({
                    sub: scope.ownerGhii,
                    // WHO asked, next to WHERE it lands. An app always lands in the owner's bucket,
                    // so `sub` alone erased the publishing agent — and with it everything MINT-3 has
                    // to reason from, on the door this tool recommends for anything over 1 KB. The
                    // REST presigned mint has carried `actor` since Phase 5; this one had not.
                    actor: agentGaii,
                    utype: 'app',
                    // buildUploadMeta, not a hand-written object: the hand-written one is what
                    // dropped `ai_provenance`. The carry-over list lives with the token, so a new
                    // option is covered by declaring it there once AND passing it here; the
                    // crew-defs were declared in neither place until 2026-09-13.
                    meta: {
                        ...buildUploadMeta('app', {
                            filename, name, description, category, tags, icon, version,
                            ai_provenance, ai_provenance_id, spec_token, spec_ack, roadmap,
                            cortex_agents: cortexAgents,
                        }),
                        // The publish gate's answer for this session; the PUT has none to ask
                        // (services/app/publish-gate.ts). Server-side, never from the input.
                        publish_ask: publishAskOf({ storage, config }, caller()),
                        ...(publishingApp() ? { publishing_app: publishingApp() } : {}),
                    },
                    maxBytes: MAX_APP_SIZE,
                    contentType: 'text/html',
                });

                const uploadUrl = `${config.baseUrl}/v1/upload/${token}`;

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            mode: 'upload',
                            upload_url: uploadUrl,
                            upload_method: 'PUT',
                            content_type: 'text/html',
                            max_size_bytes: MAX_APP_SIZE,
                            expires_in_seconds: 3600,
                            note: 'PUT the raw HTML file to upload_url. The response contains the publish result as JSON.',
                        }),
                    }],
                };
            }

            // --- INLINE MODE: content provided, process immediately ---
            const data = Buffer.from(content_base64, 'base64');
            const MAX_APP_SIZE = config.appMaxSizeMb * 1024 * 1024;
            if (data.length > MAX_APP_SIZE) {
                return {
                    content: [{ type: 'text' as const, text: `App file exceeds ${config.appMaxSizeMb}MB limit (${data.length} bytes)` }],
                    isError: true,
                };
            }

            // From here it is services/app/publish.ts — the same function POST /v1/apps, the
            // presigned upload and publish-draft call. This tool was a FOURTH partial copy of the
            // publish: no transparency lint, no protection-cache invalidation, no quota, no
            // change-log entry, no announcement, no public feed, no subdomain provisioning, and a
            // carry-forward list that dropped the description, tags, icon, pricing, the access code
            // and the operator-hidden flag — so an agent could escape an operator hide by
            // re-publishing over MCP.
            try {
                const out = await publishApp(storage, config, {
                    ownerName: scope.ownerName,
                    ownerGhii: scope.ownerGhii,
                    callerGaii: agentGaii,
                    filename,
                    data,
                    mimeType: 'text/html',
                    requested: { name, description, category, tags, icon, version, cortexAgents, tollMorsels: tollIn.toll, licenseType: license_type },
                    accessCode: { mode: 'carry' },
                    source: 'inline',
                    publishGate: publishAskOf({ storage, config }, caller()),
                    publishingApp: publishingApp(),
                    declaredProvenanceId: ai_provenance_id,
                    declaredProvenance: toDeclaredProvenance(ai_provenance),
                    specToken: spec_token,
                    specAck: spec_ack,
                    roadmap,
                });
                if ('refusal' in out) {
                    return { content: [{ type: 'text' as const, text: refusalText(out.refusal) }], isError: true };
                }

                logger.info(`App ${out.isUpdate ? 'updated' : 'published'} via MCP: ${filename} v${out.versionNumber}`, { by: agentGaii });
                emitResourceListChanged(agentGaii);

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            mode: 'inline',
                            filename,
                            ...('warning' in road ? { roadmap_hint: road.warning } : {}),
                            ...(out.designSpecHint ? { design_spec_hint: out.designSpecHint } : {}),
                            version_number: out.versionNumber,
                            name: out.manifest.name,
                            size: out.size,
                            is_update: out.isUpdate,
                            listing: out.listing,
                            ...openToAnswer(out.openTo),
                            url: await publishedAppUrl(config, storage, scope.ownerName, filename),
                            download_url: out.downloadUrl,
                            inline_url: `${out.downloadUrl}?mode=inline`,
                            ...(out.mobileHints.length ? { mobile_hints: out.mobileHints } : {}),
                            ...(out.aiLint ? { ai_posture: out.aiLint.posture } : {}),
                            ...(out.aiLint?.hints.length ? { ai_hints: out.aiLint.hints } : {}),
                            ...(out.manifest.dataMap ? { data_map: out.manifest.dataMap } : {}),
                            ...(out.dataMap ? { data_map: out.dataMap } : {}),
                            ...(await writeProvenanceEcho(storage, config, out.aiProvenanceId)),
                            spec_check: out.specCheck,
                            ...(out.artifactWarnings.length ? { app_hints: out.artifactWarnings } : {}),
                            ...servedMarksResponse(out),
                            ...modelResponse(out),
                            next_steps: out.nextSteps,
                            // Published unlisted, not public yet: the owner approves (its next_step says what to tell them).
                            ...publishAskedFields(out.publishAsked),
                        }),
                    }],
                };
            } catch (err) {
                return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to publish app: ${(err as Error).message}` }], isError: true }, err);
            }
        },
    );

    // ── Tool: aimeat_app_draft_save ──
    // Staging: save the NEXT version as a draft WITHOUT touching the live app, and get a
    // preview URL to test it on a real origin (mic/camera work) before deciding to publish.
    mcp.registerTool(
        'aimeat_app_draft_save',
        {
            description: descriptionFor('aimeat_app_draft_save'),
            // The catalog's schema (secaudit 2026-10 follow-up, Part B): the draft's base64 HTML as
            // content_base64, the name this tool used, or as content, the name the other surfaces use.
            inputSchema: zodShapeFor('aimeat_app_draft_save'),
            annotations: annotationsFor('aimeat_app_draft_save'),
        },
        async ({ filename, owner, content, content_base64: givenBase64, name, description, category, tags, icon, version, notice, mime_type }) => {
            const content_base64 = givenBase64 ?? content;
            if (!content_base64) return { content: [{ type: 'text' as const, text: 'INVALID_INPUT: give the draft\'s base64-encoded HTML as content_base64 (or content).' }], isError: true };
            const agentGaii = getAgentGaii();
            const draftNotice = draftNoticeFrom(notice, agentGaii);
            if (draftNotice && 'refusal' in draftNotice) return { content: [{ type: 'text' as const, text: `INVALID_INPUT: ${draftNotice.refusal}` }], isError: true };
            const scope = await resolveAppTargetScope(storage, config,
                { principal: agentGaii, owner, filename, act: 'draft' });
            if (!scope) return { content: [{ type: 'text' as const, text: 'Failed to parse agent GAII' }], isError: true };
            if ('refusal' in scope) return { content: [{ type: 'text' as const, text: scope.refusal }], isError: true };
            const data = Buffer.from(content_base64, 'base64');
            try {
                // The draft slot is written in services/app/lifecycle.ts, the same function
                // PUT /v1/apps/:owner/:filename/draft calls. The two used to build the manifest
                // separately and disagreed on the default category.
                const staged = await stageAppDraft(storage, config, {
                    ownerName: scope.ownerName,
                    ownerGhii: scope.ownerGhii,
                    filename,
                    data,
                    requested: { name, description, category, tags, icon, version, draftNotice, ...(mime_type ? { mimeType: mime_type } : {}) },
                });
                if ('refusal' in staged) {
                    return { content: [{ type: 'text' as const, text: refusalText(staged.refusal) }], isError: true };
                }
                // The preview link is services/app/draft-preview.ts, the same function
                // POST .../draft/preview-token calls, so both return the app-origin URL when it is on.
                const preview = await mintDraftPreview(storage, config,
                    { owner: scope.ownerName, ownerGhii: scope.ownerGhii, filename });
                // The draft of a hidden app is saved and gets no link (APP_HIDDEN), and the note says why.
                const noLink = 'refusal' in preview ? preview.refusal : null;
                if (noLink && noLink.code !== 'APP_HIDDEN') {
                    return { content: [{ type: 'text' as const, text: refusalText(noLink) }], isError: true };
                }
                logger.info(`App draft saved via MCP: ${filename}`, { by: agentGaii });
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            filename,
                            saved: true,
                            has_live_version: staged.hasLiveVersion,
                            live_version_number: staged.liveVersionNumber,
                            version: staged.manifest.version,
                            preview_url: 'refusal' in preview ? null : preview.preview_url,
                            preview_expires_in_seconds: 'refusal' in preview ? null : preview.expires_in_seconds,
                            note: noLink ? noLink.message : 'Draft saved — the LIVE app is unchanged. Open preview_url in a browser to test this next version on a real origin (mic/camera prompts work). When it is good, call aimeat_app_draft_publish to make it live; to throw it away call aimeat_app_draft_discard. To ship straight to live without staging, use aimeat_app_publish instead.',
                            ...servedMarksResponse(staged),
                            ...modelResponse(staged),
                        }),
                    }],
                };
            } catch (err) {
                return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to save draft: ${(err as Error).message}` }], isError: true }, err);
            }
        },
    );

    // ── Tool: aimeat_app_draft_publish ──
    mcp.registerTool(
        'aimeat_app_draft_publish',
        {
            description: descriptionFor('aimeat_app_draft_publish'),
            inputSchema: zodShapeFor('aimeat_app_draft_publish'),
            annotations: annotationsFor('aimeat_app_draft_publish'),
        },
        async ({ filename, owner, roadmap, version, ai_provenance, ai_provenance_id, spec_token, spec_ack }) => {
            const agentGaii = getAgentGaii();
            const scope = await resolveAppTargetScope(storage, config,
                { principal: agentGaii, owner, filename, act: 'publish' });
            if (!scope) return { content: [{ type: 'text' as const, text: 'Failed to parse agent GAII' }], isError: true };
            if ('refusal' in scope) return { content: [{ type: 'text' as const, text: scope.refusal }], isError: true };
            // Loaded here rather than in the service so this door can name ITS remedy; the HTTP door
            // points at `PUT .../draft` for the same condition.
            // The draft read and the roadmap question (the draft's own notice answers it when no line is
            // given) are services/app/draft-to-publish.ts, which POST .../publish-draft calls too.
            const checked = await draftToPublish(storage, { ownerName: scope.ownerName, ownerGhii: scope.ownerGhii, filename }, roadmap);
            if (!checked.ok) {
                return { content: [{ type: 'text' as const, text: checked.code === 'NO_DRAFT'
                    ? `No draft to publish for "${filename}". Save one with aimeat_app_draft_save first.`
                    : checked.message }], isError: true };
            }
            const draft = checked.draft;
            try {
                // The promotion, including the draft-slot clear, is services/app/lifecycle.ts — the
                // same function POST .../publish-draft calls. Both doors used to map the draft
                // manifest onto the publish input by hand, nine fields each.
                const out = await publishAppDraft(storage, config, {
                    ownerName: scope.ownerName,
                    ownerGhii: scope.ownerGhii,
                    callerGaii: agentGaii,
                    filename,
                    draft,
                    declaredProvenanceId: ai_provenance_id,
                    declaredProvenance: toDeclaredProvenance(ai_provenance),
                    specToken: spec_token,
                    specAck: spec_ack,
                    roadmap,
                    version,
                    publishGate: publishAskOf({ storage, config }, caller()),
                    publishingApp: publishingApp(),
                });
                if ('refusal' in out) {
                    // The draft stays: a refused promotion is work to fix, not work to lose.
                    return { content: [{ type: 'text' as const, text: refusalText(out.refusal) }], isError: true };
                }
                emitResourceListChanged(agentGaii);
                logger.info(`App draft published via MCP: ${filename} v${out.versionNumber}`, { by: agentGaii });
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            filename, version_number: out.versionNumber, is_update: out.isUpdate,
                            listing: out.listing, ...openToAnswer(out.openTo), url: await publishedAppUrl(config, storage, scope.ownerName, filename),
                            download_url: out.downloadUrl, inline_url: `${out.downloadUrl}?mode=inline`,
                            note: 'Draft published as the new live version; the draft slot is cleared.',
                            ...(out.roadmapHint ? { roadmap_hint: out.roadmapHint } : {}),
                            ...(out.designSpecHint ? { design_spec_hint: out.designSpecHint } : {}),
                            ...(out.aiLint ? { ai_posture: out.aiLint.posture } : {}),
                            ...(out.aiLint?.hints.length ? { ai_hints: out.aiLint.hints } : {}),
                            ...(out.manifest.dataMap ? { data_map: out.manifest.dataMap } : {}),
                            ...(out.dataMap ? { data_map: out.dataMap } : {}),
                            ...(await writeProvenanceEcho(storage, config, out.aiProvenanceId)),
                            spec_check: out.specCheck,
                            ...(out.artifactWarnings.length ? { app_hints: out.artifactWarnings } : {}),
                            ...servedMarksResponse(out),
                            ...modelResponse(out),
                            next_steps: out.nextSteps,
                            ...publishAskedFields(out.publishAsked),
                        }),
                    }],
                };
            } catch (err) {
                return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to publish draft: ${(err as Error).message}` }], isError: true }, err);
            }
        },
    );

    // ── Tool: aimeat_app_draft_discard ──
    mcp.registerTool(
        'aimeat_app_draft_discard',
        {
            description: descriptionFor('aimeat_app_draft_discard'),
            inputSchema: zodShapeFor('aimeat_app_draft_discard'),
            annotations: annotationsFor('aimeat_app_draft_discard'),
        },
        async ({ filename, owner }) => {
            const agentGaii = getAgentGaii();
            const scope = await resolveAppTargetScope(storage, config,
                { principal: agentGaii, owner, filename, act: 'draft' });
            if (!scope) return { content: [{ type: 'text' as const, text: 'Failed to parse agent GAII' }], isError: true };
            if ('refusal' in scope) return { content: [{ type: 'text' as const, text: scope.refusal }], isError: true };
            const discarded = await discardAppDraft(storage, scope.ownerGhii, filename);
            if (!discarded) {
                return { content: [{ type: 'text' as const, text: `No draft to discard for "${filename}".` }], isError: true };
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify({ filename, discarded: true }) }] };
        },
    );

    // ── The app index as an MCP App (the page aimeat_app_list's _meta.ui points at) ──
    registerAppIndexUi(mcp);

    // ── Tool 2: aimeat_app_list ──
    // registerTool rather than mcp.tool: only the config form carries `_meta`, and `_meta.ui` is
    // how a tool tells the host "render my result as this page". Same gate, same catalog entry.
    mcp.registerTool(
        'aimeat_app_list',
        {
            description: descriptionFor('aimeat_app_list'),
            inputSchema: zodShapeFor('aimeat_app_list'),
            annotations: annotationsFor('aimeat_app_list'),
            // A host that renders MCP Apps shows the card grid; one that does not ignores this
            // field and shows the same JSON it always did. Nothing is lost either way.
            // Both keys, for the reason spelled out on uiToolMeta. Omitted entirely on a node that
            // cannot build the page, so a host is never pointed at a resource that is not there.
            ...(appUiAvailable() ? { _meta: uiToolMeta(APP_INDEX_UI_URI) } : {}),
        },
        async ({ category, search, tag, own, building, limit, offset }) => {
            const agentGaii = getAgentGaii();
            // The same bucket key the write tools use, so `own: true` cannot list a set the delete
            // tool then fails to find.
            const ownerGhii = (await resolveAppOwnerScope(storage, config, agentGaii))?.ownerGhii
                ?? `${agentGaii}@${config.nodeId}`;

            // PAGING, because the catalogue outgrew the page. A fixed 50 with no way to ask for the
            // rest left the agent explaining its own instrument to the person — "there are 138, I
            // can see 50, tell me a filter" — which is a tool making its limitation somebody else's
            // problem. The window is the caller's, the total is the truth, and `has_more` says
            // whether another call is worth making.
            const { limit: take, offset: skip } = cataloguePageBounds(limit, offset);
            const session = caller();
            const opts = {
                category,
                q: search,
                tag,
                sort: 'newest' as const,
                limit: take,
                offset: skip,
                // Browsing the full catalogue still surfaces the caller's OWN parked apps
                // (hidden from everyone else), so an owner's agent can act on them. The agent acts
                // for a member of this node, so it sees the community apps the member sees too. The
                // minted anonymous token is no member and does not (secaudit2026oct26).
                includeCommunity: sessionIsMember(session),
            };

            // `own` narrows to the caller's own apps; `building` is a different question, the apps
            // somebody else asked this person to help build. The function GET /v1/apps asks decides
            // both, refuses both to the anonymous credential, and reads the page and its counts.
            const page = await catalogueAppPage(storage, config, {
                principal: agentGaii, ownerGhii,
                anonymous: session.anonymous,
                // An app opened to signed-in people or to one organism is listed to the readers it admits.
                auth: { ...session.auth, ...(session.anonymous ? { anonymous: true } : {}) },
                operator: await session.operator(),
            }, { own: !!own, building: !!building, list: opts });
            if ('refusal' in page) {
                return {
                    content: [{ type: 'text' as const, text: `UNAUTHORIZED: ${page.refusal}: true lists the apps of a signed-in account, and this connection has none. Sign in, or list the catalogue without it.` }],
                    isError: true,
                };
            }
            const { apps, total, downloadsByApp, forksByApp } = page;
            // Public addresses in ONE subdomain-table read for the whole page. Read-only on
            // purpose: appOriginUrl would mint a subdomain per app, and listing must not write.
            const urlByApp = await resolveAppUrls(config, storage, apps.map(a => ({ owner: a.ownerName, filename: a.filename })));

            const result = apps.map((app) => {
                const metricKey = `${app.ownerGaii} ${app.filename}`;
                const downloads = downloadsByApp[metricKey] ?? 0;
                const forks = forksByApp[metricKey] ?? 0;
                return {
                    owner: app.ownerName,
                    // Only on the `building` answer: whose app it is, and at which rung.
                    ...((app as { devLevel?: number }).devLevel !== undefined
                        ? { dev_level_name: levelName((app as { devLevel?: number }).devLevel as number),
                            building_for: app.ownerName }
                        : {}),
                    filename: app.filename,
                    name: app.manifest.name,
                    description: app.manifest.description,
                    version: app.manifest.version,
                    version_number: app.versionNumber,
                    category: app.manifest.category,
                    tags: app.manifest.tags,
                    icon: app.manifest.icon,
                    size: app.size,
                    listing: appListingOf(app),
                    forkable: !!app.forkable,
                    downloads,
                    forks,
                    // The address to give a person: the app's own origin, or on a node without one,
                    // the node's own address in inline mode. Never absent since 2026-09-18.
                    url: urlByApp[`${app.ownerName}/${app.filename}`] ?? null,
                    download_url: `/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}`,
                    created_at: app.createdAt,
                };
            });

            // The words another account wrote about its app carry their content risk marks (services/app/listing-risk.ts).
            const marked = await appRowsForReader({ storage, config }, session, result,
                r => ({ owner: r.owner, filename: r.filename, words: appWordsOf(r) }));

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...marked.warning,
                        apps: marked.rows,
                        total,
                        limit: take,
                        offset: skip,
                        has_more: skip + result.length < total,
                    }),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_app_get ──
    mcp.registerTool(
        'aimeat_app_get',
        {
            description: descriptionFor('aimeat_app_get'),
            inputSchema: zodShapeFor('aimeat_app_get'),
            annotations: annotationsFor('aimeat_app_get'),
        },
        async ({ owner, filename }) => {
            const app = await storage.getAppByOwnerName(owner, filename);
            // An app the caller may not see (hidden, behind an access code, unlisted, or listed to this
            // node's members for a caller who is not one) is answered as absent, as the app read routes
            // answer it (services/app-access/visibility.ts; QA audit W15).
            const session = caller();
            const viewer = { ownerName: session.owner, member: sessionIsMember(session), auth: session.auth };
            if (!app || !(await mayViewApp(storage, config, viewer, app, 'detail'))) {
                return { content: [{ type: 'text' as const, text: `App "${filename}" not found for owner "${owner}"` }], isError: true };
            }

            const downloads = await storage.getAppDownloads(app.ownerGaii, app.filename);
            const forks = await storage.countAppForks(app.ownerGaii, app.filename);
            // TARGET-058: the same record the REST envelope, the markdown face and the WebMCP
            // listing serve for this app. An agent reading an app through MCP must not be the one
            // surface that silently drops how it was made. Absent = UNSTATED, never "human-written".
            const prov = await loadServedProvenance(storage, config, app.aiProvenanceId);
            const urlByApp = await resolveAppUrls(config, storage, [{ owner: app.ownerName, filename: app.filename }]);

            // Some notes on the manifest are the OWNER's own (the publish checks' findings, the
            // build-spec state, the reviewer log), and this tool reads any owner's app. They come off
            // in one place for every door that shows a manifest to somebody else.
            const isOwn = localAccountName(getAgentGaii()) === app.ownerName;
            const manifest = isOwn ? app.manifest : publicAppManifest(app.manifest);
            // What changed lately and, for the people who build it, the draft under way: the same
            // answer as GET /v1/apps/:owner/:filename/news (services/app/news.ts).
            const standing = await appViewerStanding(storage, config, session?.auth ?? null, app);
            const news = await readAppNews(storage, app, standing.builder);
            const words = await appWordsRisk({ storage, config }, session, [{ owner: app.ownerName, filename: app.filename, words: [...appWordsOf(manifest), ...newsWordsOf(news)] }]);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        ...(words.warning ? { content_risk_warning: words.warning } : {}),
                        ...(words.risks[0] ? { content_risk: words.risks[0] } : {}),
                        owner: app.ownerName,
                        filename: app.filename,
                        // The app's stable id: it never changes, and the app space is keyed on it.
                        stable_id: await stableIdOfApp(storage, app.ownerGaii, app.filename),
                        version_number: app.versionNumber,
                        manifest,
                        size: app.size,
                        mime_type: app.mimeType,
                        protected: !!app.accessCode,
                        listing: appListingOf(app),
                        forkable: !!app.forkable,
                        forked_from: app.manifest.forkedFrom ?? null,
                        downloads,
                        forks,
                        // The address to give a person; on a node without an app origin, its inline address.
                        url: urlByApp[`${app.ownerName}/${app.filename}`] ?? null,
                        download_url: `/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}`,
                        inline_url: `/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}?mode=inline`,
                        created_at: app.createdAt,
                        ai_provenance: prov?.record ?? null,
                        ai_provenance_url: prov?.recordUrl ?? null,
                        // What the app loads and calls, read from its bytes at publish (the dependency map).
                        requires: await requirementsOf(storage, 'app', depAppRef(app.ownerName, app.filename)),
                        news,
                    }),
                }],
            };
        },
    );

    // ── Tool 4: aimeat_app_delete ──
    mcp.registerTool(
        'aimeat_app_delete',
        {
            description: descriptionFor('aimeat_app_delete'),
            inputSchema: zodShapeFor('aimeat_app_delete'),
            annotations: annotationsFor('aimeat_app_delete'),
        },
        async ({ filename, version, owner, reason }) => {
            const agentGaii = getAgentGaii();
            const scope = await resolveAppOwnerScope(storage, config, agentGaii);
            if (!scope) {
                return { content: [{ type: 'text' as const, text: 'Failed to parse agent GAII' }], isError: true };
            }

            // Another account's app: only the node operator's agent, through the same function
            // DELETE /v1/admin/apps/:owner/:filename runs (services/content-review/app-acts.ts deleteAppAsStaff).
            // `owner` is the operator's field whichever account it names, as on the CLI dispatch, which
            // sends every call with it to the operator route: an own app is deleted without it.
            const target = typeof owner === 'string' && owner.trim() ? localAccountName(owner.trim()) : null;
            if (target) {
                // ACCESS_DENIED: the code DELETE /v1/admin/apps/:owner/:filename answers (tool-surfaces.md).
                if (!(await caller().operator())) return toolError('ACCESS_DENIED', OPERATOR_AGENT_REFUSAL);
                if (version !== undefined) {
                    return toolError('INVALID_INPUT', 'The operator deletes another account\'s app whole; leave version out.');
                }
                try {
                    const out = await deleteAppAsStaff({ storage, config }, caller().auth, { owner: target, filename, by: scope.ownerName, reason });
                    if (!out.ok) return toolError(out.code, out.message);
                    logger.info(`App of ${target} deleted by the operator via MCP: ${filename}`, { by: agentGaii });
                    // The REST route's answer, so the node MCP and the CLI dispatch answer alike.
                    return { content: [{ type: 'text' as const, text: JSON.stringify({
                        owner: target, filename, deleted: true, note: 'App permanently deleted from the node (all versions + screenshot).',
                    }) }] };
                } catch (err) {
                    return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to delete app: ${(err as Error).message}` }], isError: true }, err);
                }
            }

            try {
                // The delete is services/app/lifecycle.ts, the same function DELETE /v1/apps/:filename
                // calls. This tool used to delete one bucket and stop: the ghost rows an old publish
                // path left behind stayed listed, and the app's screenshot stayed in storage forever.
                const out = await deleteOwnedApp(storage, {
                    ownerName: scope.ownerName,
                    ownerGhii: scope.ownerGhii,
                    callerGaii: agentGaii,
                    filename,
                    version,
                    config,
                });
                if ('refusal' in out) {
                    if (out.refusal.code === 'INVALID_INPUT') return toolError(out.refusal.code, out.refusal.message);
                    return { content: [{ type: 'text' as const, text: out.refusal.message }], isError: true };
                }

                logger.info(`App deleted via MCP: ${filename}${version ? ` v${version}` : ' (all versions)'}`, { by: agentGaii });
                emitResourceListChanged(agentGaii);

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            filename,
                            version_deleted: out.versionDeleted,
                            note: version ? `Version ${version} deleted.` : 'App deleted (all versions).',
                        }),
                    }],
                };
            } catch (err) {
                return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to delete app: ${(err as Error).message}` }], isError: true }, err);
            }
        },
    );

    registerAppForkTool(mcp, storage, config, getAgentGaii, emitResourceListChanged, caller);
}
