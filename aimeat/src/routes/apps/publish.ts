/**
 * @file src/routes/apps/publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App-catalog publish route: POST /v1/apps — the INLINE door (base64 body), plus the
 *   presigned-mode handshake that mints an upload URL for the other one. Everything the three
 *   publish doors share now lives in services/app/publish.ts; what stays here is the inline door's
 *   own business: validating the payload, decoding the base64, the optional screenshot, and this
 *   route's response document.
 * @version-history
 *   2026-12-26 -- The answer says who may open the app (services/app-access/access.ts openToAnswer).
 *   2026-12-25 -- The step that added the 3.x `priceMorsels` mirror to the answer is gone; the answer is unchanged.
 *   2026-12-16 -- The POST /v1/apps answer carries `listing` beside the older `parked`.
 *   2026-11-20 -- POST /v1/apps takes the app's name without `.html`: it updates the owner's
 *     `name.html`, and a new HTML app named without an extension is stored as `name.html`.
 *   v2.12.0 -- 2026-10-27 -- A publish through an app's grant names that app on the version, inline and
 *     presigned (`publishing_app` in the signed token) (secaudit2026oct26, app-grant-publisher-reads-as-owner).
 *   v2.11.0 -- 2026-10-18 -- The publish gate (services/app-publish-gate.ts): a first publish the node's
 *     defaults make public, by a caller the owner is asked about, is stored unlisted and answers 202
 *     with `publish_request`; presigned mode carries the gate's answer in the signed token (`publish_ask`).
 *   v2.10.0 -- 2026-10-11 -- `toll_morsels` sets the app's pacing amount (a morsel is pacing, not a
 *     price). The 3.x `price_morsels` / `priceMorsels` are read as pacing until 4.0.0, then refused with
 *     400 MORSEL_PRICE_REMOVED; a delegate is refused all three. The response manifest carries the
 *     deprecated `priceMorsels` mirror (services/app-pacing.ts).
 *   v2.9.0 -- 2026-10-02 -- design_spec_hint in the answer (services/app-design-spec.ts).
 *   v2.8.2 -- 2026-09-24 -- A GIF or AVIF screenshot is a picture too, and is accepted.
 *   v2.8.1 -- 2026-09-24 -- The optional screenshot is checked before the publish rather than after
 *     it, and must be a PNG, JPEG or WebP image, stored as the type its bytes are (A7-2). It was
 *     stored with the caller's label, and a bad one answered 400 on a version already live.
 *   v2.8.0 -- 2026-09-13 -- The response carries `served_marks_removed` and `served_marks_note` when
 *     the upload was a served copy: the publish stored it without the node's serve marks (the
 *     developer's decision; services/app-serve-marks-strip.ts) instead of warning in `app_hints`.
 *   v2.7.0 -- 2026-09-13 -- `cortex.agents` is validated before either mode and rides the presigned
 *     token as `cortex_agents`. The mint used to skip the check and leave them out, so the upload
 *     published the app without its agents.
 *   v2.6.0 -- 2026-09-08 -- `roadmap`: one sentence saying what this version changed. A warning on
 *     your own app and a REFUSAL on one somebody else helps build, because there the person who
 *     loses by the silence is not the person who chose it. The line rides in this call, so
 *     satisfying the gate costs no second round trip -- a gate that costs one gets worked around.
 *   v2.5.0 -- 2026-09-08 -- The body may name an `owner`: publishing into somebody else's catalogue,
 *     when they granted this caller a rung that carries `publish`. The price and the licence are
 *     refused for a delegate, because no rung carries what the app costs.
 *   v2.4.0 -- 2026-09-07 -- Require app:write before inline publishing or presigned authorization.
 *   v2.3.0 — 2026-08-24 — The publish response carries `data_map` and `data_map_hints`, on the same
 *     terms as `ai_posture` / `ai_hints`: what the node now believes, and what to fix. Neither has
 *     ever been able to turn a publish into a refusal.
 *   v2.2.0 — 2026-08-11 — Both modes carry `spec_token` / `spec_ack` (the presigned handshake puts
 *     them in the token, as it does for the provenance declaration), and the response document gains
 *     `spec_check`, `app_hints` and `next_steps`. A blocking artifact finding comes back as 422
 *     APP_ARTIFACT_BROKEN with the findings in `error.details`.
 *   v2.1.0 — 2026-08-01 — TARGET-058: BOTH modes of this route carry a provenance declaration —
 *     the inline body reads `ai_provenance` / `ai_provenance_id`, and the presigned handshake puts
 *     them in the token via buildUploadMeta so the PUT can mint from them. Phase 4 wired the
 *     declaration into the MCP inline branch only; the other three doors accepted the parameter and
 *     discarded it, which is why no app on this node carried a declared record.
 *   v2.0.0 — 2026-08-01 — TARGET-058 Phase 8 step 0a: the body of the publish is now
 *     services/app-publish.ts, shared with the presigned-upload and publish-draft doors. Provenance
 *     went missing at a forgotten door in Phase 4 AND in Phase 5, and Phase 5 found the doors had
 *     drifted on far more than provenance — so the fix is one function rather than a fourth copy.
 *   v1.5.0 — 2026-08-01 — TARGET-058 Phase 5: the AI transparency check. An app that requests
 *     `ai:use` and never tells the user a model made what they are reading gets `ai_hints` in the
 *     response and a recorded gap on `manifest.aiPosture` — a WARNING, never a rejection (decision
 *     D2: a publish that fails is a publish that gets worked around, and the app then ships with
 *     less transparency rather than more). A declaration carries forward across updates and forks.
 *   v1.4.0 — 2026-07-22 — priceMorsels + licenseType carry forward on an update that omits them
 *     (an update must never silently turn a paid app free; price_morsels: 0 unprices explicitly).
 *   v1.3.0 — 2026-07-19 — non-blocking `mobile_hints` in the publish response (lintAppHtmlForMobile):
 *     catches the recurring phone-overflow bugs (missing viewport meta, grid 1fr blowout) at publish.
 *   v1.2.0 — 2026-07-19 — provision the per-app subdomain (ensureAppSubdomain) at publish time
 *     so a new app's vanity URL works immediately (pitfall publish/new-app-subdomain-provisioning-lag).
 *   v1.1.0 — 2026-07-16 — Agent-Bundled Apps Slice 1: accept `cortex.agents` (declarative
 *     crew-defs) in the publish payload, validated fail-loud against CrewDefSchema — a
 *     malformed agents[] REJECTS the publish; carried forward on update when omitted.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/apps.ts (max-file-lines)
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppManifest } from '../../storage/interface.js';
import { validateCortexAgents } from '../../models/crew-def-schemas.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { generateUploadToken, buildUploadMeta } from '../../services/upload/token.js';
import { parseDeclaredProvenanceInput } from '../../services/ai/provenance-input.js';
import { resolveIdentity, localAccountName } from '../../utils/gaii.js';
import { publishFilename } from '../../services/app-record/app-ref.js';
import { publishApp } from '../../services/app/publish.js';
import { openToAnswer } from '../../services/app-access/access.js';
import { servedMarksResponse } from '../../services/app/serve-marks-strip.js';
import { modelResponse } from '../../services/app/data-model-report.js';
import { isSharedApp } from '../../services/app-rights/dev-grant.js';
import { roadmapGate } from '../../services/app/roadmap.js';
import { decodeStrictBase64 } from '../../utils/base64.js';
import { imageUploadType } from '../../utils/raster-image.js';
import { sanitizeProtection } from '../../utils/app-protect.js';
import { appTargetOr, type AppTargetFor } from './helpers.js';
import { readAppTollInput } from '../../services/app-record/pacing.js';
import { callerOf } from '../../middleware/caller.js';
import { publishAskOf } from '../../services/publish-requests/ask.js';
import { publishAskedFields, askedStatus } from '../../services/app/publish-gate.js';
import { publishingAppOf } from '../../services/app/published-by-app.js';

export function registerPublishRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    appTarget: AppTargetFor,
): void {
    // Permission is checked before either publishing bytes or minting a presigned upload token.
    router.post('/v1/apps', requireAuth(), requireScope('app:write'), async (req, res) => {
        // Apps are OWNER-scoped resources. Whether the owner or one of their
        // agents publishes, the canonical record lives under the owner's GHII
        // so `/v1/apps/<owner>/<filename>` resolves to a single row and the
        // version counter is shared (not two parallel buckets that shadow
        // each other). The caller's GAII is preserved in audit logs only.
        const callerGaii = resolveIdentity(req.auth!, config.nodeId);
        // The name the publish writes, settled before any gate reads it: `notes` updates the owner's
        // `notes.html`, and a new HTML app named without an extension is stored as `notes.html`
        // (services/app-record/app-ref.ts publishFilename). The target, the development right and the
        // publish all see this one value.
        if (req.body && typeof req.body.filename === 'string') {
            const bodyOwner = typeof req.body.owner === 'string' && req.body.owner ? req.body.owner : req.auth!.owner;
            const mime = typeof req.body.mime_type === 'string' ? req.body.mime_type : 'text/html';
            req.body.filename = await publishFilename(storage, { ownerName: localAccountName(bodyOwner) }, req.body.filename, mime);
        }
        // `owner` in the body names somebody else's catalogue; absent, it is the caller's own, which
        // is what this door has always done. A rung that does not carry `publish` is refused here,
        // before a single byte is decoded.
        const t = await appTargetOr(appTarget, config, req, res, 'publish');
        if (!t) return;
        const { owner, ownerGhii, delegated } = t;
        // The app's pacing amount and licence are the owner's terms with whoever takes the app, and
        // no rung carries them. Refused rather than ignored: a publish that silently dropped the
        // amount would leave the caller believing they had set one.
        if (delegated && (req.body?.toll_morsels !== undefined || req.body?.price_morsels !== undefined
            || req.body?.priceMorsels !== undefined || req.body?.license_type !== undefined)) {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN',
                `You may build ${owner}'s app, but its pacing amount and licence are theirs to set.`));
            return;
        }
        // `toll_morsels` (services/app-record/pacing.ts); the 3.x `price_morsels` / `priceMorsels` are 400
        // MORSEL_PRICE_REMOVED.
        const tollIn = readAppTollInput(req.body);
        if (!tollIn.ok) {
            res.status(400).json(error(config.nodeId, tollIn.code, tollIn.message));
            return;
        }
        const {
            filename, content, mime_type, access_code,
            screenshot, screenshot_mime_type,
            name, description, descriptions, version: semver, category, tags, icon,
            uses_cortex, cortex, license_type, protection,
            ai_provenance, ai_provenance_id, spec_token, spec_ack, roadmap,
        } = req.body ?? {};

        // Validated at the door, against the SAME block every other surface uses. A malformed
        // declaration is a 400 rather than a silently dropped field: dropping it is what this route
        // used to do by never reading the key at all, and the result was an app that published
        // successfully with no record while its author believed they had declared one.
        const declared = parseDeclaredProvenanceInput(ai_provenance);
        if (!declared.ok) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                'Invalid ai_provenance declaration.', 400, { violations: declared.violations }));
            return;
        }

        if (!filename || typeof filename !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'filename is required'));
            return;
        }

        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(filename)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Invalid filename. Use alphanumeric, dots, hyphens, underscores. Max 100 chars.'));
            return;
        }

        // WHAT DID THIS CHANGE? Asked before the bytes are decoded, because on a shared app it is a
        // refusal and a refusal that arrives after the work is a refusal that arrives too late.
        const shared = await isSharedApp(storage, owner, filename);
        const road = roadmapGate({ line: typeof roadmap === 'string' ? roadmap : undefined, shared });
        if (!road.ok) {
            res.status(400).json(error(config.nodeId, 'ROADMAP_REQUIRED', road.message));
            return;
        }

        // Agent-Bundled Apps (Slice 1): an app may declare its own agent(s) as DECLARATIVE
        // crew-defs under `cortex.agents`. Validation is the publish gate — a non-conforming
        // agents[] REJECTS the publish with the real errors, so a malformed crew-def never
        // reaches a fleet. The node never executes these; it stores data and routes a pointer.
        // Asked before BOTH modes: the presigned mint used to skip this and leave the crew-defs out
        // of the token, so the upload published the app without them and nothing said so.
        let cortexAgents: Record<string, unknown>[] | undefined;
        if (cortex !== undefined) {
            if (cortex === null || typeof cortex !== 'object' || Array.isArray(cortex)) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'cortex must be an object (e.g. { "agents": [ ... ] })'));
                return;
            }
            if ((cortex as Record<string, unknown>).agents !== undefined) {
                const check = validateCortexAgents((cortex as Record<string, unknown>).agents);
                if (!check.ok) {
                    res.status(400).json(error(config.nodeId, 'INVALID_CREW_DEF', check.errors.join('; ')));
                    return;
                }
                cortexAgents = check.agents as unknown as Record<string, unknown>[];
            }
        }

        // The publish gate's answer for this session (services/app/publish-gate.ts), asked once for
        // both modes. The presigned PUT has no session, so the signed token carries the answer.
        const publishGate = publishAskOf({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app);

        // --- PRESIGNED MODE: return upload URL instead of requiring content ---
        if (req.body.mode === 'presigned') {
            const MAX_APP_SIZE = config.appMaxSizeMb * 1024 * 1024;
            const token = await generateUploadToken({
                sub: ownerGhii,
                // WHO is publishing, kept alongside WHERE it lands. An app always lands in the
                // owner's bucket, so `sub` alone erased the agent — and the provenance stamp on the
                // upload side has nothing to infer from once that is gone (TARGET-058 MINT-3).
                // Server-resolved, never client-supplied.
                actor: callerGaii,
                utype: 'app',
                // Only what the caller ACTUALLY sent. Defaulting the name to the filename here made
                // "the caller omitted it" indistinguishable from "the caller asked for it" by the
                // time the upload completed, so every presigned update renamed the app to its own
                // filename — NUOTTA became "nuotta.html" in the catalogue, in public. buildUploadMeta
                // keeps that property (it drops undefined) and adds the carry-over list's guarantee
                // that a newly accepted option cannot be forgotten here — which is how the
                // provenance declaration went missing on this door.
                meta: {
                    ...buildUploadMeta('app', {
                        filename, description, category, tags, icon,
                        ...(typeof req.body.name === 'string' ? { name: req.body.name } : {}),
                        ...(typeof semver === 'string' ? { version: semver } : {}),
                        ai_provenance, ai_provenance_id, spec_token, spec_ack, roadmap,
                        cortex_agents: cortexAgents,
                    }),
                    // Server-side, never from the body: buildUploadMeta picks only the declared keys.
                    publish_ask: publishGate,
                    // The app whose grant publishes, stamped on the version (services/app/published-by-app.ts).
                    ...(publishingAppOf(req.auth) ? { publishing_app: publishingAppOf(req.auth) } : {}),
                },
                maxBytes: MAX_APP_SIZE,
                contentType: 'text/html',
            });

            res.json(success(config.nodeId, {
                upload_url: `${config.baseUrl}/v1/upload/${token}`,
                upload_method: 'PUT',
                content_type: 'text/html',
                max_size_bytes: MAX_APP_SIZE,
                expires_in_seconds: 3600,
            }));
            return;
        }

        if (!content || typeof content !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'content is required (base64 encoded)'));
            return;
        }

        const data = decodeStrictBase64(content);
        if (!data) {
            res.status(400).json(error(
                config.nodeId,
                'INVALID_INPUT',
                'content must be base64-encoded. Encode with Buffer.from(html).toString("base64") (Node) or btoa(html) (browser). For files larger than 1 KB, prefer the presigned upload mode (mode: "presigned").',
            ));
            return;
        }
        const MAX_APP_SIZE = config.appMaxSizeMb * 1024 * 1024;
        if (data.length > MAX_APP_SIZE) {
            res.status(413).json(error(config.nodeId, 'TOO_LARGE', `App file exceeds ${config.appMaxSizeMb}MB limit (${data.length} bytes)`));
            return;
        }

        const accessCode = typeof access_code === 'string' && access_code.length > 0 ? access_code : undefined;
        if (accessCode && (accessCode.length < 4 || accessCode.length > 64)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'access_code must be 4-64 characters'));
            return;
        }

        // The optional screenshot is checked BEFORE the publish, so a refusal leaves the app as it
        // was; checked after, a bad screenshot answered 400 on a version that had already gone live.
        // The bytes must be a PNG, JPEG, WebP, GIF or AVIF image and are stored as the type they are,
        // the same test the screenshot door applies, because the GET door serves them to anybody (A7-2).
        let shot: { data: Buffer; mimeType: string } | null = null;
        if (screenshot && typeof screenshot === 'string') {
            const screenshotData = decodeStrictBase64(screenshot);
            if (!screenshotData) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'screenshot must be base64-encoded image data'));
                return;
            }
            const MAX_SCREENSHOT_SIZE = 2 * 1024 * 1024;
            if (screenshotData.length > MAX_SCREENSHOT_SIZE) {
                res.status(413).json(error(config.nodeId, 'TOO_LARGE', `Screenshot exceeds 2MB limit (${screenshotData.length} bytes)`));
                return;
            }
            const screenshotMime = imageUploadType(screenshotData, screenshot_mime_type);
            if (!screenshotMime) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                    'A screenshot must be a PNG, JPEG, WebP, GIF or AVIF image, and screenshot_mime_type, when given, must say which.'));
                return;
            }
            shot = { data: screenshotData, mimeType: screenshotMime };
        }

        const out = await publishApp(storage, config, {
            ownerName: owner,
            ownerGhii,
            callerGaii,
            filename,
            data,
            mimeType: typeof mime_type === 'string' ? mime_type : 'text/html',
            requested: {
                name: typeof name === 'string' ? name : undefined,
                description: typeof description === 'string' ? description : undefined,
                descriptions: descriptions && typeof descriptions === 'object' && !Array.isArray(descriptions)
                    ? descriptions as Record<string, string> : undefined,
                version: typeof semver === 'string' ? semver : undefined,
                category: typeof category === 'string' ? category : undefined,
                tags: Array.isArray(tags) ? tags.filter((t: unknown): t is string => typeof t === 'string') : undefined,
                icon: typeof icon === 'string' ? icon : undefined,
                usesCortex: Array.isArray(uses_cortex)
                    ? uses_cortex.filter((c: unknown): c is string => typeof c === 'string') : undefined,
                cortexAgents,
                tollMorsels: tollIn.toll,
                licenseType: license_type === 'single' || license_type === 'lifetime'
                    ? license_type as AppManifest['licenseType'] : undefined,
                protection: sanitizeProtection(protection),
            },
            // The inline door is the only one whose payload can carry an access code, so it states
            // one explicitly. The other two carry the live app's forward — they have no way to say.
            accessCode: Object.hasOwn(req.body, 'access_code') ? { mode: 'explicit', value: accessCode } : { mode: 'carry' },
            source: 'inline',
            publishGate,
            publishingApp: publishingAppOf(req.auth),
            roadmap,
            declaredProvenanceId: typeof ai_provenance_id === 'string' ? ai_provenance_id : undefined,
            declaredProvenance: declared.declared,
            specToken: typeof spec_token === 'string' ? spec_token : undefined,
            specAck: typeof spec_ack === 'string' ? spec_ack : undefined,
        });
        if ('refusal' in out) {
            res.status(out.refusal.status).json(error(
                config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
            return;
        }

        // The optional screenshot, checked above (still uses file storage). Inline-only: it rides in
        // this route's body and there is nothing equivalent on the other two doors.
        if (shot) {
            await storage.createStorageFile({
                key: `apps/screenshots/${filename}`,
                ownerGaii: ownerGhii,   // match app row's ownerGaii so reads find it
                visibility: 'public',
                mimeType: shot.mimeType,
                size: shot.data.length,
                data: shot.data,
                createdAt: new Date().toISOString(),
            });
        }
        const hasScreenshot = shot !== null;


        // 202 when the new app was published unlisted and listing it waits for the owner.
        res.status(askedStatus(out.publishAsked, 201)).json(success(config.nodeId, {
            ...publishAskedFields(out.publishAsked),
            filename,
            ...('warning' in road ? { roadmap_hint: road.warning } : {}),
            ...(out.designSpecHint ? { design_spec_hint: out.designSpecHint } : {}),
            version_number: out.versionNumber,
            manifest: out.manifest,
            size: out.size,
            mime_type: out.mimeType,
            protected: !!out.accessCode,
            listing: out.listing,
            ...openToAnswer(out.openTo),
            parked: out.parked,
            forkable: out.forkable,
            has_screenshot: hasScreenshot,
            download_url: out.downloadUrl,
            versions_url: `${out.downloadUrl}/versions`,
            screenshot_url: hasScreenshot ? `${out.downloadUrl}/screenshot` : null,
            note: out.isUpdate
                ? `App updated to version ${out.versionNumber}. Previous version${out.versionNumber > 2 ? 's are' : ' is'} preserved.`
                : 'App published. Others can download this file and open it locally.',
            ...(out.mobileHints.length ? { mobile_hints: out.mobileHints } : {}),
            // Non-blocking, and worded for the model that built the app — that is who reads a publish
            // response. `ai_posture` is what the node now believes; `ai_hints` is what to fix.
            ...(out.aiLint ? { ai_posture: out.aiLint.posture } : {}),
            ...(out.aiLint?.hints.length ? { ai_hints: out.aiLint.hints } : {}),
            // Where this app puts what. Same split as above: `data_map` is what the node now believes,
            // `data_map_hints` is what to fix, and neither ever turned this into a refusal.
            ...(out.manifest.dataMap ? { data_map: out.manifest.dataMap } : {}),
            ...(out.dataMap ? { data_map: out.dataMap } : {}),
            spec_check: out.specCheck,
            ...(out.artifactWarnings.length ? { app_hints: out.artifactWarnings } : {}),
            // A served copy was stored as its source: which of the node's marks came out, and why.
            ...servedMarksResponse(out),
            ...modelResponse(out),
            ...(out.nextSteps ? { next_steps: out.nextSteps } : {}),
        }, [
            { description: 'View all versions', method: 'GET', url: `${out.downloadUrl}/versions` },
        ]));
    });
}
