/**
 * @file src/routes/apps/drafts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App-catalog draft (staging) routes: PUT /v1/apps/:owner/:filename/draft, POST .../draft/
 *   preview-token, DELETE .../draft, POST .../publish-draft. Edit + test the next version without
 *   touching the live one. Extracted from src/routes/apps.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-26 -- The answer says who may open the app (services/app-access/access.ts openToAnswer).
 *   2026-12-25 -- The step that added the 3.x `priceMorsels` mirror to the publish-draft answer is gone; the answer is unchanged.
 *   v2.13.1 -- 2026-12-16 -- The publish-draft answer carries `listing` beside the older `parked`.
 *   v2.13.0 -- 2026-11-27 -- POST .../draft/seed takes `template`: a shipped genre or shell as the source.
 *   v2.12.0 -- 2026-11-20 -- A new draft named without an extension is stored as `name.html`, and
 *     seed's `from_filename` takes the app's name without `.html` (services/app-record/app-ref.ts).
 *   v2.11.2 -- 2026-11-13 -- POST .../publish-draft reads the draft and asks the roadmap question through
 *     services/app/draft-to-publish.ts, which aimeat_app_draft_publish calls too (structure programme 2026-11, unit 2b).
 *   v2.11.1 -- 2026-10-27 -- POST .../publish-draft through an app's grant names that app on the version (secaudit2026oct26).
 *   v2.11.0 -- 2026-10-19 -- PUT .../draft and POST .../publish-draft take `version`, the display version
 *     the promotion publishes with (services/app-display-version.ts judges it); PUT .../draft answers with
 *     the draft's `version` (wish-the-app-draft-tools-can-set-the-display-version).
 *   v2.9.0 -- 2026-10-18 -- publish-draft passes the publish gate's answer (services/app-publish-gate.ts):
 *     a first publish the node's defaults make public, by a caller the owner is asked about, is stored
 *     unlisted and answers 202 with `publish_request`.
 *   v2.10.0 -- 2026-10-18 -- PUT .../draft, .../draft/write and .../draft/seed take `notice`: one
 *     sentence on what the draft changes, which the app page shows its builders and which becomes the
 *     roadmap line when publish-draft is given none (services/app-news.ts).
 *   v2.8.1 -- 2026-10-11 -- The publish-draft answer's manifest carries the deprecated `priceMorsels`
 *     mirror of the app's pacing amount `tollMorsels` (services/app-pacing.ts). The draft still carries
 *     the live pacing amount forward and accepts none of its own.
 *   v2.8.0 -- 2026-10-02 -- design_spec_hint in the publish-draft answer (services/app-design-spec.ts).
 *   v2.7.2 -- 2026-09-27 -- POST .../draft/preview-token calls mintDraftPreview
 *     (services/app-draft-preview.ts), shared with aimeat_app_draft_save. The answer is unchanged.
 *   v2.7.1 -- 2026-09-24 -- POST .../frame-token refuses a delegated caller with 403 before any other
 *     check (A6-6). It was authorised on the `draft` act, which every development rung carries, so a
 *     drafter could mint a grant for any Origin. The owner and the owner's own agents still mint.
 *   v2.7.0 -- 2026-09-13 -- publish-draft answers with `served_marks_removed` / `served_marks_note`
 *     when the draft was a served copy, which the promotion now stores without the node's serve
 *     marks (the developer's decision; services/app-serve-marks-strip.ts). The four draft-slot
 *     writes render the same two fields from whatever the slot reports, one function for every door.
 *   v2.6.0 -- 2026-09-07 -- Require app:write before promoting or consuming a saved draft.
 *   v2.5.0 — 2026-08-24 — The draft-publish response carries `data_map` / `data_map_hints` too, so
 *     the third publish door says the same thing as the other two.
 *   v2.4.0 — 2026-08-16 — Four routes for incremental editing: .../draft/write appends a piece,
 *     .../draft/replace does an exact old to new, .../draft/lines returns a bounded range, and
 *     .../draft/seed copies a published version back into the slot. PUT .../draft takes the WHOLE
 *     app base64-encoded in one request, which suits a client holding the file and is impossible
 *     for a caller composing one, since no model emits 400 kB in a single response. These take
 *     plain text, and each asks for `app:write` rather than requireAuth alone.
 *   v2.3.0 — 2026-08-11 — August 2026 audit step 8: the draft save, the discard and the promotion go
 *     through services/app-lifecycle.ts, shared with aimeat_app_draft_save / _discard / _publish.
 *     The two manifest builders disagreed on the default category for a NEW app ('utility' here and
 *     in publishApp, 'tool' over MCP), and the nine-field draft→publish mapping was written out
 *     twice. What stays here: the body decode, and this door's own "no draft" wording.
 *   v2.2.0 — 2026-08-11 — publish-draft accepts `spec_token` / `spec_ack` and echoes `spec_check`,
 *     `app_hints` and `next_steps`. A blocking artifact finding refuses the promotion AND leaves the
 *     draft in place, so the fix has something to be applied to.
 *   v2.1.0 — 2026-08-01 — TARGET-058: publish-draft accepts `ai_provenance` / `ai_provenance_id`.
 *     aimeat_app_draft_publish has advertised both since Phase 4 and this route never read them, so
 *     the declaration died at the last hop before the mint.
 *   v2.0.0 — 2026-08-01 — TARGET-058 Phase 8 step 0a: publish-draft is now services/app-publish.ts,
 *     shared with POST /v1/apps and the presigned upload. Promoting a draft consequently stops
 *     dropping `priceMorsels`, `licenseType` and the per-locale `descriptions` (a draft manifest
 *     cannot express them and this route published it verbatim, so a promoted draft turned a paid
 *     app free), and now provisions the app's subdomain and announces like the other two doors.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/apps.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — Draft save carries the live app's cortex.agents (bundled crew-defs)
 *     into the draft manifest so a draft-publish never drops them (Agent-Bundled Apps).
 *   v1.2.0 — 2026-07-25 — POST .../frame-token: a frame grant naming the CALLER'S origin as the
 *     one page allowed to embed this app. Owner-only. Constant-size, unlike listing origins in
 *     frame-ancestors, which scaled with the owner's app count and 502'd production.
 *   v1.3.0 — 2026-08-01 — TARGET-058 Phase 5: publish-draft now does what POST /v1/apps already did —
 *     it stamps the bytes with a provenance record (MINT-3) and runs the AI transparency check. It
 *     did neither, so an app that went through the STAGING flow (the one the catalogue's own editor
 *     uses) arrived live unstamped while the identical bytes posted directly were stamped. Two doors
 *     to the same act have to give the same answer.
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { generateFrameToken } from '../../services/app/draft-token.js';
import { mintDraftPreview } from '../../services/app/draft-preview.js';
import { openToAnswer } from '../../services/app-access/access.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { decodeStrictBase64 } from '../../utils/base64.js';
import { sanitizeProtection } from '../../utils/app-protect.js';
import { stageAppDraft, discardAppDraft, publishAppDraft } from '../../services/app/lifecycle.js';
import { servedMarksResponse } from '../../services/app/serve-marks-strip.js';
import { modelResponse } from '../../services/app/data-model-report.js';
import {
    writeAppDraft, replaceInAppDraft, readAppDraft, seedAppDraft,
} from '../../services/app/draft-edit.js';
import { parseDeclaredProvenanceInput } from '../../services/ai/provenance-input.js';
import { appOriginUrl, appTargetOr, type AppTargetFor } from './helpers.js';
import { draftToPublish } from '../../services/app/draft-to-publish.js';
import { callerOf } from '../../middleware/caller.js';
import { publishAskOf } from '../../services/publish-requests/ask.js';
import { publishAskedFields, askedStatus } from '../../services/app/publish-gate.js';
import { draftNoticeFrom } from '../../services/app/news.js';
import type { AppDraftNotice } from '../../storage/interface.js';
import { appDisplayVersionRefusal } from '../../services/app/display-version.js';
import { publishingAppOf } from '../../services/app/published-by-app.js';
import { publishFilename, resolveAppFilename } from '../../services/app-record/app-ref.js';

/**
 * The body's `notice` (what the draft changes) as the record the slot keeps: undefined when not sent,
 * null to clear it. Answers 400 and returns false on a notice the service refuses.
 */
/**
 * The body's `version` (the display version) as the string the service judges: undefined when not
 * sent. A value that is not a string is refused here with the shared rule's answer, because the
 * service takes a string; answers 400 and returns false then.
 */
function versionFromBody(
    config: AimeatConfig, req: import('express').Request, res: import('express').Response,
): string | undefined | false {
    const version: unknown = (req.body ?? {}).version;
    if (version === undefined || version === null) return undefined;
    if (typeof version === 'string') return version;
    const bad = appDisplayVersionRefusal(version)!;
    res.status(bad.status).json(error(config.nodeId, bad.code, bad.message, bad.status, bad.details));
    return false;
}

function noticeFromBody(
    config: AimeatConfig, req: import('express').Request, res: import('express').Response,
): AppDraftNotice | null | undefined | false {
    const out = draftNoticeFrom((req.body ?? {}).notice, resolveIdentity(req.auth!, config.nodeId));
    if (out && 'refusal' in out) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', out.refusal));
        return false;
    }
    return out;
}

export function registerDraftRoutes(
    router: Router,
    config: AimeatConfig,
    storage: Storage,
    appTarget: AppTargetFor,
): void {
    // ── App drafts (staging): edit + test the NEXT version without touching the
    //    live one. A draft is a single unpublished slot per app; it is owner-only,
    //    never listed/public, and testable end-to-end (real origin → mic/camera,
    //    real permissions) via a short-lived signed preview token. Publishing the
    //    draft promotes it to a new version and clears the slot. ──────────────────

    // PUT /v1/apps/:owner/:filename/draft — save (upsert) the app's draft. The live
    // published versions are untouched. Manifest fields default from the current live
    // app when omitted, so a draft that only changes the HTML keeps its name/category.
    router.put('/v1/apps/:owner/:filename/draft', requireAuth(), requireScope('app:write'), async (req, res) => {
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        const { owner, ownerGhii } = t;
        const { content, mime_type, name, description, category, tags, icon, uses_cortex, protection } = req.body ?? {};
        // A new draft named without an extension is `name.html`, like every app; an existing one
        // was already resolved in the path (middleware/app-ref-path.ts, services/app-record/app-ref.ts).
        const filename = await publishFilename(storage, { ownerName: owner }, req.params.filename as string, typeof mime_type === 'string' ? mime_type : undefined);

        if (!content || typeof content !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'content is required (base64 encoded)'));
            return;
        }
        const data = decodeStrictBase64(content);
        if (!data) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'content must be base64-encoded (Buffer.from(html).toString("base64") / btoa(html)).'));
            return;
        }
        const draftNotice = noticeFromBody(config, req, res);
        if (draftNotice === false) return;
        const version = versionFromBody(config, req, res);
        if (version === false) return;

        // The filename rule, the size cap and the manifest that inherits from the live app are
        // services/app/lifecycle.ts — the same function aimeat_app_draft_save calls. This route maps
        // its JSON body onto that one shape and nothing more.
        const staged = await stageAppDraft(storage, config, {
            ownerName: owner,
            ownerGhii,
            filename,
            data,
            requested: {
                name: typeof name === 'string' ? name : undefined,
                description: typeof description === 'string' ? description : undefined,
                category: typeof category === 'string' ? category : undefined,
                tags: Array.isArray(tags) ? tags.filter((t: unknown): t is string => typeof t === 'string') : undefined,
                icon: typeof icon === 'string' ? icon : undefined,
                usesCortex: Array.isArray(uses_cortex)
                    ? uses_cortex.filter((c: unknown): c is string => typeof c === 'string') : undefined,
                version,
                protection: sanitizeProtection(protection),
                mimeType: typeof mime_type === 'string' ? mime_type : undefined,
                draftNotice,
            },
        });
        if ('refusal' in staged) {
            res.status(staged.refusal.status).json(error(
                config.nodeId, staged.refusal.code, staged.refusal.message, staged.refusal.status, staged.refusal.details));
            return;
        }

        res.json(success(config.nodeId, {
            filename,
            saved: true,
            size: staged.size,
            updated_at: staged.updatedAt,
            has_live_version: staged.hasLiveVersion,
            live_version_number: staged.liveVersionNumber,
            // The display version publish-draft will use: the one stated here, or the live app's.
            version: staged.manifest.version,
            note: 'Draft saved. The live app is unchanged. Mint a preview token to test it, then publish the draft when ready.',
            // Rendered when the draft slot reports serve marks it took out of a served copy. The
            // promotion takes them out regardless (publish-draft below), so nothing reaches the
            // live app with them either way.
            ...servedMarksResponse(staged),
            ...modelResponse(staged),
        }, [
            { description: 'Get a preview URL', method: 'POST', url: `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/draft/preview-token` },
            { description: 'Publish the draft', method: 'POST', url: `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/publish-draft` },
        ]));
    });

    // ── Incremental draft editing ─────────────────────────────────────────────────
    // The four routes below exist because PUT .../draft is all-or-nothing: it takes the WHOLE app,
    // base64-encoded, in one request. That is fine for a client with the file on disk and impossible
    // for an agent authoring one, since no model emits 400 kB in a single response. These take PLAIN
    // TEXT rather than base64 — the caller is composing HTML, not moving a file, and base64 would
    // inflate the body by a third for nothing. Their MCP twins call the same service functions.

    // POST /v1/apps/:owner/:filename/draft/write — append a piece, or replace the whole draft.
    router.post('/v1/apps/:owner/:filename/draft/write', requireAuth(), requireScope('app:write'), async (req, res) => {
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        const { owner, ownerGhii } = t;
        const filename = await publishFilename(storage, { ownerName: owner }, req.params.filename as string, 'text/html');
        const { content, mode, expected_size_bytes, name, description } = req.body ?? {};

        if (typeof content !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'content is required (plain UTF-8 text, not base64)'));
            return;
        }
        if (mode !== undefined && mode !== 'append' && mode !== 'replace') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'mode must be "append" or "replace"'));
            return;
        }
        if (expected_size_bytes !== undefined && typeof expected_size_bytes !== 'number') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'expected_size_bytes must be a number'));
            return;
        }
        const draftNotice = noticeFromBody(config, req, res);
        if (draftNotice === false) return;

        const out = await writeAppDraft(storage, config, {
            ownerName: owner, ownerGhii, filename, content, mode,
            expectedSizeBytes: expected_size_bytes,
            requested: {
                name: typeof name === 'string' ? name : undefined,
                description: typeof description === 'string' ? description : undefined,
                draftNotice,
            },
        });
        if ('refusal' in out) {
            res.status(out.refusal.status).json(error(
                config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
            return;
        }
        res.json(success(config.nodeId, {
            filename,
            mode: mode ?? 'append',
            size: out.size,
            updated_at: out.updatedAt,
            has_live_version: out.hasLiveVersion,
            live_version_number: out.liveVersionNumber,
            ...servedMarksResponse(out),
            ...modelResponse(out),
        }, [
            { description: 'Publish the draft', method: 'POST', url: `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/publish-draft` },
        ]));
    });

    // POST /v1/apps/:owner/:filename/draft/replace — exact old → new inside the draft.
    router.post('/v1/apps/:owner/:filename/draft/replace', requireAuth(), requireScope('app:write'), async (req, res) => {
        const filename = req.params.filename as string;
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        const { owner, ownerGhii } = t;
        const { old_string, new_string, replace_all } = req.body ?? {};

        if (typeof old_string !== 'string' || typeof new_string !== 'string') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'old_string and new_string are both required strings'));
            return;
        }

        const out = await replaceInAppDraft(storage, config, {
            ownerName: owner, ownerGhii, filename,
            oldString: old_string, newString: new_string,
            replaceAll: replace_all === true,
        });
        if ('refusal' in out) {
            res.status(out.refusal.status).json(error(
                config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
            return;
        }
        res.json(success(config.nodeId, {
            filename,
            replacements: out.replacements,
            size: out.size,
            updated_at: out.updatedAt,
            ...servedMarksResponse(out),
            ...modelResponse(out),
        }, [
            { description: 'Publish the draft', method: 'POST', url: `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/publish-draft` },
        ]));
    });

    // GET /v1/apps/:owner/:filename/draft/lines — a line range of the draft, as text.
    // Distinct from GET .../draft, which returns the WHOLE slot base64-encoded: that is the right
    // answer for a client restoring its working copy and the wrong one for a caller that wants the
    // twenty lines it is about to change.
    router.get('/v1/apps/:owner/:filename/draft/lines', requireAuth(), requireScope('app:write'), async (req, res) => {
        const filename = req.params.filename as string;
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        const { ownerGhii, owner } = t;
        const rawOffset = req.query.offset;
        const rawLimit = req.query.limit;

        const out = await readAppDraft(storage, {
            ownerName: owner, ownerGhii, filename,
            offset: typeof rawOffset === 'string' ? Number(rawOffset) : undefined,
            limit: typeof rawLimit === 'string' ? Number(rawLimit) : undefined,
        });
        if ('refusal' in out) {
            res.status(out.refusal.status).json(error(
                config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
            return;
        }
        res.json(success(config.nodeId, {
            filename: out.filename,
            size: out.sizeBytes,
            total_lines: out.totalLines,
            from_line: out.fromLine,
            to_line: out.toLine,
            has_more: out.hasMore,
            mime_type: out.mimeType,
            updated_at: out.updatedAt,
            content: out.content,
        }));
    });

    // POST /v1/apps/:owner/:filename/draft/seed — copy a published version into the slot.
    router.post('/v1/apps/:owner/:filename/draft/seed', requireAuth(), requireScope('app:write'), async (req, res) => {
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        const { owner, ownerGhii } = t;
        const filename = await publishFilename(storage, { ownerName: owner }, req.params.filename as string, 'text/html');
        const { version } = req.body ?? {};
        const from_filename = typeof req.body?.from_filename === 'string'
            ? await resolveAppFilename(storage, { ownerName: owner }, req.body.from_filename) : undefined;

        if (version !== undefined && typeof version !== 'number') {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'version must be a number'));
            return;
        }
        const draftNotice = noticeFromBody(config, req, res);
        if (draftNotice === false) return;

        const out = await seedAppDraft(storage, config, {
            callerGaii: resolveIdentity(req.auth!, config.nodeId),
            ownerName: owner, ownerGhii, filename,
            fromFilename: typeof from_filename === 'string' ? from_filename : undefined,
            version,
            draftNotice,
            // A genre or a shell the node ships, in place of a published app (services/app/draft-edit.ts).
            ...(typeof req.body?.template === 'string' ? { fromTemplate: req.body.template } : {}),
        });
        if ('refusal' in out) {
            res.status(out.refusal.status).json(error(
                config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
            return;
        }
        res.json(success(config.nodeId, {
            filename,
            seeded_from: out.seededFrom,
            seeded_version: out.seededVersion,
            size: out.size,
            updated_at: out.updatedAt,
            ...servedMarksResponse(out),
            ...modelResponse(out),
        }, [
            { description: 'Read a range to edit', method: 'GET', url: `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/draft/lines` },
        ]));
    });

    // GET /v1/apps/:owner/:filename/draft — read your OWN draft back (base64). The write side has
    // always existed (PUT/publish/discard) but there was no way to READ the slot, so a client that
    // reloaded could only re-fetch the LIVE bytes — and would then show the published app while
    // calling it "your working copy", silently overwriting the real draft on the next save. Serving
    // it through the ?preview= URL is not an option for a client: on an app-origin node that path
    // 301s to the isolated origin, which is deliberately cross-origin and CORS-less.
    // Owner-only: canonicalOwner resolves the caller, so a draft is never readable by anyone else.
    router.get('/v1/apps/:owner/:filename/draft', requireAuth(), requireScope('app:write'), async (req, res) => {
        const filename = req.params.filename as string;
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        const { ownerGhii } = t;
        const draft = await storage.getAppDraft(ownerGhii, filename);
        if (!draft) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No draft exists for "${filename}".`));
            return;
        }
        res.json(success(config.nodeId, {
            filename,
            content: Buffer.from(draft.data).toString('base64'),
            mime_type: draft.mimeType,
            size: draft.size,
            updated_at: draft.updatedAt,
            manifest: draft.manifest,
        }));
    });

    // POST /v1/apps/:owner/:filename/draft/preview-token — mint a short-lived preview
    // URL for the draft. On a node with the app origin ON, the URL points at the
    // isolated app origin (a real, session-less origin where getUserMedia works); with
    // it OFF, at the apex inline URL. Either way it opens TOP-LEVEL as a clean page.
    router.post('/v1/apps/:owner/:filename/draft/preview-token', requireAuth(), requireScope('app:write'), async (req, res) => {
        const filename = req.params.filename as string;
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        const { owner, ownerGhii } = t;
        // The token and the URL are services/app/draft-preview.ts, shared with aimeat_app_draft_save.
        const out = await mintDraftPreview(storage, config, { owner, ownerGhii, filename });
        if ('refusal' in out) {
            res.status(out.refusal.status).json(error(config.nodeId, out.refusal.code, out.refusal.message));
            return;
        }
        res.json(success(config.nodeId, {
            preview_url: out.preview_url,
            token: out.token,
            expires_in_seconds: out.expires_in_seconds,
            note: out.note,
        }));
    });

    // POST /v1/apps/:owner/:filename/frame-token — mint a FRAME GRANT: permission for ONE origin
    // to embed this app. The caller's own Origin is what gets written into the grant; a body
    // field would let a page ask for permission on someone else's behalf. Owner-only, because a
    // grant to frame an app you do not own is a clickjacking primitive.
    //
    // Why a grant at all, rather than listing allowed origins in the app's frame-ancestors: that
    // list grows with how many apps the owner has, and at 76 it overran the reverse proxy's
    // header buffer and 502'd every app subdomain. A grant puts exactly one origin in the header,
    // so its size does not depend on anything the user accumulates.
    router.post('/v1/apps/:owner/:filename/frame-token', requireAuth(), requireScope('app:write'), async (req, res) => {
        const filename = req.params.filename as string;
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        // OWNER-ONLY, ENFORCED HERE. The resolver answers "may this caller work on the app", and
        // every development rung carries `draft`, so a builder the owner invited only to write the
        // draft passed it and got a twelve-hour grant for any Origin they sent (A6-6). Framing is a
        // security grant, not part of building the app, so a delegated caller is refused before
        // anything else is looked at. The owner and the owner's own agents are not delegated.
        if (t.delegated) {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN',
                `Only ${t.owner} may let another page frame this app. A development right covers building it, not who embeds it.`));
            return;
        }
        const { owner, ownerGhii } = t;

        const app = await storage.getAppByOwnerName(owner, filename);
        if (!app) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No app "${filename}" you own`));
            return;
        }
        if (!config.appOriginEnabled || !config.appHost) {
            res.status(409).json(error(config.nodeId, 'APP_ORIGIN_DISABLED', 'App origins are not enabled on this node, so there is nothing to frame.'));
            return;
        }

        const requester = String(req.get('origin') ?? '');
        if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(requester)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'A frame grant is issued to the calling page\'s Origin, and this request carried none.'));
            return;
        }

        const ttlSeconds = 43200;
        const token = await generateFrameToken({ sub: ownerGhii, filename, origin: requester }, ttlSeconds);
        const originBase = await appOriginUrl(config, storage, owner, filename);
        const sep = originBase.includes('?') ? '&' : '?';
        res.json(success(config.nodeId, {
            frame_url: `${originBase}${sep}frame=${encodeURIComponent(token)}`,
            app_origin_url: originBase,
            granted_to: requester,
            expires_in_seconds: ttlSeconds,
            note: 'Use frame_url as an iframe src. The grant names this one origin and no other, and it expires.',
        }));
    });

    // DELETE /v1/apps/:owner/:filename/draft — discard the draft. The live app is
    // untouched. Idempotent (404 only signals there was nothing to discard).
    router.delete('/v1/apps/:owner/:filename/draft', requireAuth(), requireScope('app:write'), async (req, res) => {
        const filename = req.params.filename as string;
        const t = await appTargetOr(appTarget, config, req, res, 'draft');
        if (!t) return;
        const { ownerGhii } = t;
        const deleted = await discardAppDraft(storage, ownerGhii, filename);
        if (!deleted) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No draft to discard for "${filename}"`));
            return;
        }
        res.json(success(config.nodeId, { filename, discarded: true }));
    });

    // POST /v1/apps/:owner/:filename/publish-draft — promote the draft to a NEW live
    // version. Carries the live app's parked/forkable/protection/operator-hidden state
    // forward (exactly like a normal re-publish), then clears the draft slot. THIS is
    // the moment the live app changes + the public feed fires — saving/testing a draft
    // never does.
    router.post('/v1/apps/:owner/:filename/publish-draft', requireAuth(), requireScope('app:write'), async (req, res) => {
        const filename = req.params.filename as string;
        const callerGaii = resolveIdentity(req.auth!, config.nodeId);
        const t = await appTargetOr(appTarget, config, req, res, 'publish');
        if (!t) return;
        const { owner, ownerGhii } = t;

        // The draft read and the same question POST /v1/apps asks (what did this change? A warning on
        // your own app, a refusal on one somebody else helps build) are services/app/draft-to-publish.ts,
        // which aimeat_app_draft_publish calls too. Asked before the promotion, so a refusal never
        // arrives after the bytes are live. The draft's own notice answers it when the publisher gives
        // no line (publishAppDraft).
        const checked = await draftToPublish(storage, { ownerName: owner, ownerGhii, filename }, req.body?.roadmap);
        if (!checked.ok) {
            if (checked.code === 'NO_DRAFT') {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No draft to publish for "${filename}". Save one with PUT .../draft first.`));
            } else {
                res.status(400).json(error(config.nodeId, 'ROADMAP_REQUIRED', checked.message));
            }
            return;
        }
        const draft = checked.draft;

        // The declaration belongs to the PUBLISH, not to the draft save: promoting a draft is the act
        // that puts bytes in front of readers, and it is the moment the publisher is answering for how
        // they were made. Accepted here so aimeat_app_draft_publish's advertised `ai_provenance` has
        // somewhere to land — it reached this route and was dropped, like the other two doors.
        const { ai_provenance, ai_provenance_id, spec_token, spec_ack } = req.body ?? {};
        const declared = parseDeclaredProvenanceInput(ai_provenance);
        if (!declared.ok) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                'Invalid ai_provenance declaration.', 400, { violations: declared.violations }));
            return;
        }
        // A display version stated at the promotion overrides the draft's; publishApp judges it.
        const version = versionFromBody(config, req, res);
        if (version === false) return;

        // The promotion — the draft manifest mapped onto the publish input, publishApp, and the slot
        // cleared afterwards — is services/app/lifecycle.ts, shared with aimeat_app_draft_publish.
        // The draft manifest IS the caller's statement, so every field it can express is passed as
        // stated; what it CANNOT express (the pacing amount, licence, per-locale descriptions) is left
        // unmentioned and carried from the live app.
        const out = await publishAppDraft(storage, config, {
            ownerName: owner,
            ownerGhii,
            callerGaii,
            roadmap: typeof req.body?.roadmap === 'string' ? req.body.roadmap : undefined,
            version,
            filename,
            draft,
            declaredProvenanceId: typeof ai_provenance_id === 'string' ? ai_provenance_id : undefined,
            declaredProvenance: declared.declared,
            specToken: typeof spec_token === 'string' ? spec_token : undefined,
            specAck: typeof spec_ack === 'string' ? spec_ack : undefined,
            publishGate: publishAskOf({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app),
            publishingApp: publishingAppOf(req.auth),
        });
        if ('refusal' in out) {
            // The draft SURVIVES a refusal. A broken artifact is something to fix and publish again,
            // and clearing the staging slot would delete the only copy of the work.
            res.status(out.refusal.status).json(error(
                config.nodeId, out.refusal.code, out.refusal.message, out.refusal.status, out.refusal.details));
            return;
        }

        // 202 when a new app was published unlisted and listing it waits for the owner (app-publish-gate.ts).
        res.status(askedStatus(out.publishAsked, 201)).json(success(config.nodeId, {
            ...publishAskedFields(out.publishAsked),
            filename,
            ... (out.roadmapHint ? { roadmap_hint: out.roadmapHint } : {}),
            ...(out.designSpecHint ? { design_spec_hint: out.designSpecHint } : {}),
            version_number: out.versionNumber,
            manifest: out.manifest,
            size: out.size,
            listing: out.listing,
            ...openToAnswer(out.openTo),
            parked: out.parked,
            forkable: out.forkable,
            download_url: out.downloadUrl,
            note: out.isUpdate
                ? `Draft published as version ${out.versionNumber}. It is now the live app; the draft slot is cleared.`
                : 'Draft published as version 1. It is now live; the draft slot is cleared.',
            ...(out.mobileHints.length ? { mobile_hints: out.mobileHints } : {}),
            ...(out.aiLint ? { ai_posture: out.aiLint.posture } : {}),
            ...(out.aiLint?.hints.length ? { ai_hints: out.aiLint.hints } : {}),
            ...(out.manifest.dataMap ? { data_map: out.manifest.dataMap } : {}),
            ...(out.dataMap ? { data_map: out.dataMap } : {}),
            spec_check: out.specCheck,
            ...(out.artifactWarnings.length ? { app_hints: out.artifactWarnings } : {}),
            // A draft staged from a served copy is stored live as its source; what came out, and why.
            ...servedMarksResponse(out),
            ...modelResponse(out),
            ...(out.nextSteps ? { next_steps: out.nextSteps } : {}),
        }, [
            { description: 'View all versions', method: 'GET', url: `${out.downloadUrl}/versions` },
        ]));
    });
}
