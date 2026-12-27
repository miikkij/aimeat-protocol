/**
 * @file src/mcp/app-manage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_app_manage on the node's own MCP server: one tool with an `action` parameter
 *   for every setting and read of one of the owner's apps (catalog/definitions/app-manage.ts has the
 *   action table). Each action calls the same service function its REST endpoint calls, so the
 *   validation, the refusals and the side effects are written once. This file reads no storage.
 *
 *   Replaces the node's ten app tools: aimeat_app_seo_set, _marks_set, _legal_set, _audit (app-legal.ts,
 *   app-marks.ts, seo.ts), _screenshot (apps-screenshot.ts), _visitors, _visitors_measure
 *   (app-visitors.ts), _versions (apps.ts) and _ui_get, _ui_set (app-ui.ts).
 *
 *   ORDER OF CHECKS. The field list first (every missing and foreign field in one answer), then the
 *   action's permission word (tool-catalog/action-scopes.ts), then the service, which decides whose
 *   app it is and refuses what it has always refused.
 *
 *   THE MEMBER ACTIONS CALL THE SERVICES TOO. The roster, plan, audit-keeping, development-right and
 *   design-spec actions (mcp/app-manage-members.ts) call the services their routes call, with the
 *   session as the caller (its agent identity, role agent, its scopes). The permission word is the
 *   route's scope word and is checked here first, like every other action's: the route's gate lets
 *   only the app's own token through without the word, and an MCP session is never that token.
 * @structure registerAppManageTool
 * @usage registerAppManageTool(mcp, storage, config, agentGaii, scopes, caller, publishingApp)
 * @version-history
 *   2026-12-27 — lineage names the session, so a copy with suspicious words in another account carries its mark.
 *   2026-12-26 — cost passes the session's credential, so the answer does not say that a closed app exists.
 *   2026-12-25 — agent_instances names the viewer, so an instance's activity is told as its owner shows
 *     their presence (services/contact/presence.ts).
 *   2026-12-25 — visitors without a filename passes the config and whose posts the session may read.
 *   2026-12-24 — visitors without a filename: the statistics of all the caller's apps (statistics.ts).
 *   2026-12-23 — The marks action passes `analytics`.
 *   2026-12-22 — subdomain_delete passes the config, so an app's own domains follow at once.
 *   2026-12-21 — errors without a filename: every app of the caller's that has errors (error-overview.ts).
 *   2026-12-21 — legal with format statement passes the statement's facts to ownerAppLegal.
 *   2026-12-20 — errors and errors_clear call services/app/error-reports.ts, the service of GET and
 *     DELETE /v1/apps/errors, on the caller's own app.
 *   2026-12-16 — config_get asks the app read's sign-in gate for the session, as the REST read does: an
 *     app opened to one organism or to signed-in people gives its config to the readers it admits
 *     (security review portion 23, F-f697b8fc2a).
 *   2026-12-16 — Actions agent_deploy, agent_undeploy, agent_status and agent_instances pass the session's
 *     credential, so an app's audience decides them as on REST (services/app/agent-deploy.ts; decision 2026-12-17).
 *   2026-12-16 — Security review portion 22: action lineage asks the app read's gates for the session
 *     through services/app/lineage.ts appLineageView, as GET .../lineage does, so a hidden app is
 *     NOT_FOUND to another account (C1); config_get passes the access code by read-gate.ts
 *     mayPassAppCode, as the REST read does (C5).
 *   2026-12-12 — The marks action passes `feedback` too.
 *   2026-12-03 — face_set writes the face in the app owner's namespace, the record the app's address
 *     serves, and answers `served` (services/app/agent-face-write.ts faceSetAnswer).
 *   2026-11-28 — registerAppManageTool takes `publishingApp`, the app a role-'app' bearer names; action
 *     rollback passes it, so a rollback through an app's grant names that app (secaudit2026nov26).
 *   2026-11-28 — audit no longer takes `playtest`, and scenarios_set is gone: the node opens no app
 *     in a browser of its own for a test (Jouni, 2026-11-28, after secaudit2026nov26).
 *   2026-11-26 — audit with playtest calls auditAppWithPlaytest beside ownerAppAudit, as the REST door
 *     does; the bundle carries the builder's scenarios.
 *   2026-11-25 — action face_set writes the app's agent face through the shared memory write
 *     (services/app/agent-face-write.ts): the one owed item the appdev surface had no tool for.
 *   2026-11-15 — action icon_upload calls services/app/icon-store.ts, as POST .../icon does; marks
 *     answers `install`, who can install the app and whether it has its own PNG icon
 *     (wish-kirjautumista-vaativa-sovellus-asentuu-puhelimeen-ja-agentti).
 *   2026-11-11 — action agent_status passes the caller's principal, so the permissions it answers for
 *     an agent that does not exist yet are what this caller's proposal would ask for.
 *   2026-11-06 — action seo answers own_words and own_words_min, and switching search on below 150 words
 *     of the app's own text is refused with what to write (TARGET-093).
 *   2026-11-04 — action versions answers what the app read answers for the session: a hidden app is
 *     NOT_FOUND to another account, an app that needs a sign-in is refused to a caller it does not open
 *     for (services/app-read-gate.ts; codebase analysis 2026-11-03, item A1).
 *   2026-10-30 — ui_get on an app not published yet answers the catalogue with no layout, as GET .../ui does.
 *   2026-10-25 — subdomain_set passes `origin` to the update (secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — action "settings" asks the publish gate as PATCH /v1/apps/:filename does: a change that
 *     makes the app public, by an agent without publish:public, is applied without that one field and
 *     answers with `publish_request` (services/app-publish-gate.ts; plan doc-mvcn6c7e4e5q, V4).
 *   2026-12-20 — The marks action passes `errorReports`; errors answers whether the app collects.
 *   2026-10-18 — The marks action passes `info` and `tucked` too.
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.6.0 — 2026-10-05 — The member, plan, audit_archive, audit_keep, builder and spec actions call
 *     the services their routes call (mcp/app-manage-members.ts) and are checked against their
 *     permission word before dispatch; the loopback HTTP call, AimeatClient and the getToken
 *     parameter are gone. aimeat_app_manage calls the service in place of the route over loopback
 *     HTTP (secaudit 2026-10, M6).
 *   v1.5.2 — 2026-10-05 — config_get's owner test is isSameAccount (utils/same-account.ts; secaudit 2026-10, C8).
 *   v1.5.1 — 2026-10-05 — config_get passes the reader to getAppConfig: the session's owner or the
 *     operator's agent passes an app's own gates (secaudit 2026-10, APP-6).
 *   v1.5.0 — 2026-10-02 — spec, spec_set and spec_clear go over loopback to the design-spec routes with
 *     the member actions (MEMBER_ACTIONS in tool-dispatch/app-manage-call.ts).
 *   v1.4.0 — 2026-10-02 — builders, builder_set and builder_remove go over loopback to the dev-grants
 *     routes with the member actions (MEMBER_ACTIONS in tool-dispatch/app-manage-call.ts).
 *   v1.3.1 — 2026-10-01 — agent_deploy passes the caller's principal: with no runner, the agent
 *     becomes a proposal the owner approves.
 *   v1.3.0 — 2026-10-01 — audit answers the archived years and the limit, and reads a year; the new
 *     audit_archive and audit_keep go over their routes with the member actions.
 *   v1.2.0 — 2026-10-01 — The member actions (members, member_set, member_remove, member_decline,
 *     member_dismiss, member_plan_get, member_plan_set, member_sweep, member_me, member_request), over
 *     loopback to routes/app-members.ts with the session's bearer. registerAppManageTool takes getToken.
 *   v1.1.0 — 2026-09-28 — config_get and config_set call services/app-config.ts, as the REST routes do.
 *   v1.0.0 — 2026-09-27 — Initial (wish-app-toiminnot-ilman-mcp-ty-kalua-ja-ty-kalujen-m-r-n-hallint).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { toolError } from './tool-error.js';
import { toDeclaredProvenance, type AiProvenanceToolInput } from '../services/ai/provenance-input.js';
import { checkAppManageInput } from '../tool-catalog/definitions/app-manage.js';
import { requiredScopeForAction } from '../tool-catalog/action-scopes.js';
import { answer, refusalText, plainRefusal, type ToolAnswer } from './app-manage-answers.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { localAccountName } from '../utils/gaii.js';
import { isSameAccount } from '../utils/same-account.js';
import { emitChange } from '../services/event-bus.js';
import { resolveAppTargetScope } from '../services/app/lifecycle.js';
import { resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL } from '../services/operator/principal.js';
import { ownerAppSeo } from '../services/app/seo.js';
import { ownerAppMarks } from '../services/app/marks.js';
import { ownerAppLegal } from '../services/app/legal.js';
import { ownerAppAudit } from '../services/app/audit-read.js';
import { ownerAppSettings, SETTINGS_FIELDS, SETTINGS_OFFERING_FIELDS } from '../services/app/settings.js';
import { listAppVersionsView } from '../services/app/versions.js';
import { callerAppReader, mayPassAppCode } from '../services/app-access/read-gate.js';
import { appLineageView } from '../services/app/lineage.js';
import { captureAppScreenshot } from '../services/headless/screenshot-capture.js';
import { storeAppScreenshot, clearAppScreenshot } from '../services/app/screenshot-store.js';
import { storeAppIcon } from '../services/app/icon-store.js';
import { readerFor } from '../services/classification/reader.js';
import { mintDraftPreview } from '../services/app/draft-preview.js';
import { AppVisitorsError, clampDays, readAppVisitors, setAppMeasurement } from '../services/app/visitors.js';
import { readAppStatistics } from '../services/app/statistics.js';
import { postHoldersOf } from '../services/connections/access.js';
import { readsAsOwner } from '../services/owner-scope/scope-read.js';
import { ownAppErrors } from '../services/app/error-reports.js';
import { ownerAppErrorsOverview } from '../services/app/error-overview.js';
import { buildUiCatalogueView } from '../services/app-ui/catalogue-index.js';
import { AppUiService } from '../services/app-ui-service/ui-service.js';
import { AppUiError } from '../services/app-ui/validate.js';
import { appCostView } from '../services/app/cost.js';
import { getAppConfig, setAppConfig } from '../services/app/config.js';
import { deployAppAgent, appAgentInstances, appAgentStatus } from '../services/app/agent-deploy.js';
import { listActiveAppGrants } from '../services/app/grant-list.js';
import { exportAppsBackupToStorage } from '../services/apps-backup/export.js';
import {
    listSubdomainSites, createSubdomainSite, updateSubdomainSite, deleteSubdomainSite,
} from '../services/subdomain/sites.js';
import { appManageMemberAction } from './app-manage-members.js';
import { writeAgentFace, faceSetAnswer } from '../services/app/agent-face-write.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { publishAskedFields } from '../services/app/publish-gate.js';
import { applyOwnerSettingsGated } from '../services/app/settings-gate.js';

type Args = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** The named fields that are present. Absent means "leave it alone". */
function pick(args: Args, fields: readonly string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const f of fields) if (args[f] !== undefined && args[f] !== null) out[f] = args[f];
    return out;
}

export function registerAppManageTool(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    scopes: string[],
    /** The session's caller (services/caller-context.ts), for the actions the route services take. */
    caller: () => CallerContext,
    /** The app (`<author>/<filename>`) a role-'app' bearer of this request names (publishingAppOfVerifiedToken). */
    publishingApp: () => string | undefined = () => undefined,
): void {
    const ui = new AppUiService(storage, config);

    mcp.registerTool(
        'aimeat_app_manage',
        {
            description: descriptionFor('aimeat_app_manage'),
            inputSchema: zodShapeFor('aimeat_app_manage'),
            annotations: annotationsFor('aimeat_app_manage'),
        },
        async (raw) => {
            const args = raw as Args;
            const checked = checkAppManageInput(args);
            if (!checked.ok) return toolError('INVALID_INPUT', checked.message);
            const action = checked.action;
            const word = requiredScopeForAction('aimeat_app_manage', action);
            if (word && !scopeIsCovered(scopes, word)) {
                return toolError('SCOPE_DENIED', `action "${action}" needs the "${word}" permission, which the owner grants this agent in its settings.`);
            }
            try {
                return await dispatch(action, args);
            } catch (err) {
                if (err instanceof AppVisitorsError || err instanceof AppUiError) return toolError(err.code, err.message);
                throw err;
            }
        },
    );

    async function dispatch(action: string, args: Args): Promise<ToolAnswer> {
        const callerGaii = getAgentGaii();
        const callerOwner = localAccountName(callerGaii);
        // The roster, plan, audit-keeping, development-right and design-spec actions: the services
        // their routes call, with this session as the caller. An MCP session is a local agent.
        const shared = await appManageMemberAction(storage, config, caller().auth, action, args, publishingApp());
        if (shared) return shared;
        const ownerGhii = `${callerOwner}@${config.nodeId}`;
        const filename = String(args.filename ?? '');
        const appOwner = str(args.owner) ?? callerOwner;
        const declared = toDeclaredProvenance(args.ai_provenance as AiProvenanceToolInput | undefined);
        const declaredId = str(args.ai_provenance_id);
        /** The session's credential for an app's audience; the minted anonymous token reads as signed out. */
        const sessionAudienceAuth = () => {
            const session = caller();
            return { ...session.auth, ...(session.anonymous ? { anonymous: true } : {}) };
        };

        /** Whose app, for an act a development grant may carry; a refusal names why not. */
        const target = async (act: 'draft' | 'presentation' | 'operate') => {
            const scope = await resolveAppTargetScope(storage, config, { principal: callerGaii, owner: str(args.owner), filename, act });
            if (!scope) return { refusal: 'Failed to parse the agent identity.' };
            return scope;
        };

        switch (action) {
            case 'settings': {
                const fields = pick(args, SETTINGS_FIELDS);
                const touchesOffering = SETTINGS_OFFERING_FIELDS.some(f => f in fields);
                const scope = await target(touchesOffering ? 'operate' : 'presentation');
                if ('refusal' in scope) return toolError('FORBIDDEN', scope.refusal);
                const appTarget = { ownerGaii: scope.ownerGhii, ownerName: scope.ownerName, filename };
                // Through the publish gate, as PATCH /v1/apps/:filename asks it (services/app/publish-gate.ts):
                // a change that makes the app public is applied without that one field, which the
                // owner is asked about.
                const out = await applyOwnerSettingsGated({ storage, config }, caller(), undefined, { ...appTarget, callerGaii }, fields);
                if ('refusal' in out) return refusalText(out.refusal);
                const state = await ownerAppSettings(storage, config, appTarget);
                if ('refusal' in state) return refusalText(state.refusal);
                return answer({ ...state, ...(out.notes.length ? { note: out.notes.join(' ') } : {}), ...publishAskedFields(out.asked) });
            }
            case 'seo': {
                const out = await ownerAppSeo(storage, config, { callerGaii, filename, seo: pick(args, ['index', 'title', 'description', 'keywords', 'image', 'lang']) });
                if ('error' in out) return plainRefusal(out.error);
                return answer({ filename, state: out.state, ...(out.note ? { note: out.note } : {}), seo: out.seo,
                    own_words: out.own_words, own_words_min: out.own_words_min });
            }
            case 'marks': {
                const out = await ownerAppMarks(storage, config, { callerGaii, filename, marks: pick(args, ['badge', 'install', 'aiUse', 'info', 'tucked', 'errorReports', 'analytics', 'feedback']) });
                if ('error' in out) return plainRefusal(out.error);
                return answer({ filename, ...(out.note ? { note: out.note } : {}), marks: out.state.marks, reviewer: out.state.authorship?.name ?? null, install: out.install });
            }
            case 'legal': {
                // One page per call; naming no kind is a question.
                let legal: Record<string, unknown> | undefined;
                const kind = str(args.kind);
                if (kind) {
                    if (args.remove) legal = { [kind]: null };
                    else if (args.format === 'statement') legal = { [kind]: { format: 'statement', ...pick(args, ['conformance', 'checked', 'method', 'limitations', 'language', 'contact']) } };
                    else if (args.format && args.content !== undefined) legal = { [kind]: { format: args.format, content: args.content } };
                    else return toolError('INVALID_INPUT', 'To set a page give format and content (or format statement and its facts for kind accessibility); to remove it give remove: true.');
                }
                const out = await ownerAppLegal(storage, config, { callerGaii, filename, legal, declared, declaredId });
                if ('error' in out) return plainRefusal(out.error);
                return answer({ filename, ...(out.note ? { note: out.note } : {}), pages: out.state, readiness: out.readiness });
            }
            case 'audit': {
                const out = await ownerAppAudit(storage, config, {
                    callerGaii, filename, limit: typeof args.limit === 'number' ? args.limit : undefined,
                    year: typeof args.year === 'string' && args.year ? args.year : undefined,
                });
                if ('error' in out) return plainRefusal(out.error);
                return answer({
                    filename, total: out.total, entries: out.entries, archives: out.archives, keep: out.keep,
                    ...(out.year ? { year: out.year } : {}), ...(out.changes ? { changes: out.changes } : {}),
                });
            }
            case 'versions': {
                // The app read's gates for this session: a hidden app is NOT_FOUND to another account.
                const out = await listAppVersionsView(storage, config, appOwner, filename, callerAppReader(storage, config, caller(), filename));
                if (!out.ok) return refusalText(out);
                return answer({ ...out.data, ...(out.provenance ? { provenance: out.provenance } : {}) });
            }
            case 'lineage': {
                // The app read's gates for this session, as GET .../lineage asks them (services/app/lineage.ts).
                const out = await appLineageView(storage, config, appOwner, filename, callerAppReader(storage, config, caller(), filename), caller());
                if (!out.ok) return refusalText(out);
                return answer(out.data);
            }
            case 'screenshot': {
                const scope = await target('presentation');
                if ('refusal' in scope) return toolError('FORBIDDEN', scope.refusal);
                const out = await captureAppScreenshot(config, storage, { ownerName: scope.ownerName, filename });
                if (!out.ok) return toolError(out.code, out.message);
                const base = config.baseUrl.replace(/\/+$/, '');
                return answer({
                    filename, captured: true, size_bytes: out.sizeBytes,
                    screenshot_url: `${base}/v1/apps/${encodeURIComponent(scope.ownerName)}/${encodeURIComponent(filename)}/screenshot`,
                    note: 'The page was rendered at 1200x750 and the image stored. The URL needs no authentication, so you can pass '
                        + 'it straight to a vision model to look at what you built. It also replaces the thumbnail the catalogue showed.',
                });
            }
            case 'screenshot_upload': {
                const scope = await target('presentation');
                if ('refusal' in scope) return toolError('FORBIDDEN', scope.refusal);
                const out = await storeAppScreenshot(storage, {
                    owner: scope.ownerName, filename, screenshot: args.screenshot, screenshot_mime_type: args.screenshot_mime_type,
                });
                return out.ok ? answer(out.data) : refusalText(out);
            }
            case 'icon_upload': {
                // Reading one of the caller's stored files is a storage read, as POST .../icon asks it.
                if (args.storage_key !== undefined && args.storage_key !== null && !scopeIsCovered(scopes, 'storage:read')) {
                    return toolError('SCOPE_DENIED', 'storage_key reads one of your stored files, which needs the "storage:read" permission. Send the PNG as icon instead, or ask the owner to grant it.');
                }
                const scope = await target('presentation');
                if ('refusal' in scope) return toolError('FORBIDDEN', scope.refusal);
                const out = await storeAppIcon({ storage, config }, {
                    owner: scope.ownerName, filename, icon: args.icon, storageKey: args.storage_key,
                    reader: readerFor({ storage, config }, caller().auth),
                });
                if (!out.ok) return toolError(out.code, out.message);
                return answer({
                    ...out.data,
                    note: 'The PNG is now the app\'s icon in the owner\'s storage. A phone shows it when the app is installed; one that installed it before shows it after the app is installed again.',
                });
            }
            case 'screenshot_clear': {
                const scope = await target('presentation');
                if ('refusal' in scope) return toolError('FORBIDDEN', scope.refusal);
                const out = await clearAppScreenshot(storage, config, { owner: scope.ownerName, filename });
                return out.ok ? answer(out.data) : refusalText(out);
            }
            case 'preview_link': {
                const scope = await target('draft');
                if ('refusal' in scope) return toolError('FORBIDDEN', scope.refusal);
                const out = await mintDraftPreview(storage, config, { owner: scope.ownerName, ownerGhii: scope.ownerGhii, filename });
                return 'refusal' in out ? refusalText(out.refusal) : answer(out);
            }
            case 'visitors':
                // No app named: every app of the caller's account, as GET /v1/apps/visitors without one.
                if (!filename) {
                    return answer(await readAppStatistics(storage, config, {
                        ownerGhii, days: clampDays(args.days as number | undefined),
                        limit: args.limit as number | undefined, offset: args.offset as number | undefined,
                        postHolders: postHoldersOf(caller()), readsAs: { principal: caller().principal, all: readsAsOwner(caller()) },
                        reader: readerFor({ storage, config }, caller().auth),
                    }));
                }
                return answer(await readAppVisitors(storage, {
                    app: { owner: callerOwner, filename }, days: clampDays(args.days as number | undefined),
                    geoAvailable: config.geoHeaders, geoAttribution: config.geoAttribution,
                }));
            case 'errors':
            case 'errors_clear': {
                // No app named: every app of the caller's account that has errors, as GET /v1/apps/errors without a filename.
                if (action === 'errors' && !filename) return answer(await ownerAppErrorsOverview(storage, config, ownerGhii));
                // The same service the REST route calls (routes/apps/errors.ts), on the caller's own app.
                const out = await ownAppErrors(storage, ownerGhii, filename, action === 'errors_clear' ? 'clear' : 'read', config);
                return 'refusal' in out ? toolError(out.refusal.code, out.refusal.message) : answer(out.answer);
            }
            case 'visitors_measure': {
                const out = await setAppMeasurement(storage, { app: { owner: callerOwner, filename }, on: args.on === true, geo: str(args.geo) });
                emitChange('signals', ownerGhii);
                return answer({ app: `${callerOwner}/${filename}`, ...out, geo_available: config.geoHeaders });
            }
            case 'ui_get': {
                // The catalogue is the node's: an app not published yet gets it with no layout, as
                // GET .../ui answers. Cold runs asked for the layouts here while planning a new app.
                const app = await ui.ownApp(callerGaii, filename).catch((err: unknown) => {
                    if (err instanceof AppUiError && err.code === 'NOT_FOUND') return null;
                    throw err;
                });
                if (!app) {
                    return answer({
                        filename, layout: null, version: null, source: 'unpublished',
                        catalogue: buildUiCatalogueView('index', Array.isArray(args.detail) ? args.detail as string[] : []),
                        note: 'The app is not published yet, so it has no stored layout. The catalogue above is the vocabulary; while planning, draw the layouts for the structure page in structure_set proposals.',
                    });
                }
                const { layout, version } = await ui.read(app.ownerGaii, filename);
                return answer({
                    filename, layout, version, source: layout ? 'stored' : 'none',
                    catalogue: buildUiCatalogueView('index', Array.isArray(args.detail) ? args.detail as string[] : []),
                    note: layout
                        ? 'Send the WHOLE changed layout back with action "ui_set": it replaces, never merges.'
                        : 'No stored layout yet: the app\'s own code decides. The catalogue above is the vocabulary a first layout is written in.',
                });
            }
            case 'ui_set': {
                const app = await ui.ownApp(callerGaii, filename);
                const layout = (args.layout ?? {}) as Record<string, unknown>;
                const withNote = args.note ? { ...layout, meta: { ...((layout.meta as object) ?? {}), note: args.note } } : layout;
                const out = await ui.write(app.ownerGaii, filename, withNote, { principal: callerGaii, declaredId, declared });
                return answer({
                    filename, version: out.version, replaced_version: out.replaced_version,
                    note: out.replaced_version === null
                        ? 'First stored layout. The app renders it on its next open.'
                        : `Replaced version ${out.replaced_version}. It is archived; action "ui_restore" with that version puts it back.`,
                });
            }
            case 'ui_restore': {
                const app = await ui.ownApp(callerGaii, filename);
                return answer(await ui.restore(app.ownerGaii, filename, Number(args.version), { principal: callerGaii }));
            }
            case 'face_set': {
                // The shared memory write with the face's key and level, in the app owner's own namespace
                // whoever calls (services/app/agent-face-write.ts): the record the app's address serves.
                const out = await writeAgentFace({ storage, config }, caller().principalView,
                    callerOwner, filename, args.markdown, { declared, declaredId }, 'mcp.app_manage.face_set');
                if (!out.ok) return toolError(out.code, out.message);
                return answer(faceSetAnswer(out));
            }
            case 'config_get': {
                // The same gates as the REST read: this session's owner, or an operator, sees a hidden
                // app; the access code is passed as the app read passes it (read-gate.ts mayPassAppCode:
                // an agent holding app:write) or by an operator (security review portion 22, C5).
                const isOperator = !!(await resolveOperatorAgentName(storage, callerGaii, scopes));
                const out = await getAppConfig(storage, appOwner, filename, {
                    ownerOrOperator: isSameAccount(appOwner, callerOwner) || isOperator,
                    passesCode: isOperator || mayPassAppCode(caller(), callerOwner, { ownerName: localAccountName(appOwner), filename }),
                    // The app read's sign-in gate, as the REST read asks it (F-f697b8fc2a).
                    gate: callerAppReader(storage, config, caller(), filename)(localAccountName(appOwner)),
                }, config);
                return out.ok ? answer(out.view) : toolError(out.code, out.message);
            }
            case 'config_set': {
                const out = await setAppConfig(storage, { callerOwnerGhii: ownerGhii, ownerName: appOwner, filename, values: args.values });
                return out.ok ? answer(out.view) : toolError(out.code, out.message);
            }
            case 'cost': {
                const out = await appCostView(storage, config, { auth: sessionAudienceAuth(), owner: callerOwner, ownerGhii, appId: `${localAccountName(appOwner)}/${filename}` });
                return out.ok ? answer(out.view) : refusalText(out);
            }
            case 'agent_deploy':
            case 'agent_undeploy': {
                const out = await deployAppAgent(storage, config, {
                    callerOwner, appOwner, filename, agentName: String(args.bundled_agent),
                    runnerAgent: str(args.runner_agent), organismId: str(args.organism_id), undeploy: action === 'agent_undeploy',
                    // A deploy with no runner becomes a proposal for the owner (services/app/agent-propose.ts).
                    principal: { sub: callerGaii, owner: callerOwner, roles: callerGaii.includes('#') ? ['agent'] : ['owner'], scopes },
                    auth: sessionAudienceAuth(),
                });
                return out.ok ? answer(out.view) : refusalText(out);
            }
            case 'agent_instances': {
                const out = await appAgentInstances(storage, config, { appOwner, filename, agentName: String(args.bundled_agent), callerOwner, auth: sessionAudienceAuth(), viewerIdentity: callerGaii });
                return out.ok ? answer(out.view) : refusalText(out);
            }
            case 'agent_status': {
                const out = await appAgentStatus(storage, config, {
                    callerOwner, appOwner, filename, agentName: String(args.bundled_agent), runnerAgent: str(args.runner_agent),
                    principal: { sub: callerGaii, owner: callerOwner, roles: callerGaii.includes('#') ? ['agent'] : ['owner'], scopes },
                    auth: sessionAudienceAuth(),
                });
                return out.ok ? answer(out.view) : refusalText(out);
            }
            case 'grants':
                return answer({
                    ...(await listActiveAppGrants(storage, callerOwner)),
                    next: 'Revoking an app\'s permissions is the owner\'s own act, on the Access page of their settings.',
                });
            case 'backup_export': {
                const out = await exportAppsBackupToStorage(storage, config, ownerGhii, callerOwner);
                if (!out.ok) return refusalText(out);
                return answer({
                    ...out,
                    next: 'Fetch the file with aimeat_storage_download. Restoring a backup is the owner\'s own act, on the App Catalog page.',
                });
            }
            case 'subdomain_list':
            case 'subdomain_set':
            case 'subdomain_delete': {
                // The operator's own agent, holding operator:admin: the same test the REST gate makes.
                if (!(await resolveOperatorAgentName(storage, callerGaii, scopes))) return toolError('ACCESS_DENIED', OPERATOR_AGENT_REFUSAL);
                if (action === 'subdomain_list') return answer(await listSubdomainSites(storage));
                const sub = String(args.subdomain);
                if (action === 'subdomain_delete') {
                    const out = await deleteSubdomainSite(storage, config, sub);
                    return out.ok ? answer(out) : refusalText(out);
                }
                const body: Record<string, unknown> = pick(args, ['target', 'enabled', 'origin']);
                if (args.subdomain_kind !== undefined) body.kind = args.subdomain_kind;
                const updated = await updateSubdomainSite(storage, config, sub, body);
                if (updated.ok) return answer({ site: updated.site, created: false });
                if (updated.code !== 'NOT_FOUND') return refusalText(updated);
                const created = await createSubdomainSite(storage, config, { subdomain: sub, ...body }, callerGaii);
                return created.ok ? answer({ site: created.site, created: true }) : refusalText(created);
            }
            default:
                return toolError('INVALID_INPUT', `Unknown action "${action}".`);
        }
    }
}
