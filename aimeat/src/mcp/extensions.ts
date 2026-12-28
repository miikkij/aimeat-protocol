/**
 * @file extensions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP extension tools and resource registrations. Provides 8 tools for extension
 *   lifecycle management (list, invoke, install, activate, config_set, deactivate, delete, get) and 1
 *   resource template for reading extension details via the MCP resource protocol.
 * @structure
 *   - registerExtensionsTools() — registers all extension tools and resources on an McpServer instance
 * @usage
 *   import { registerExtensionsTools } from './extensions.js';
 *   registerExtensionsTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller, getToken);
 * @version-history
 *   2026-12-28 — An install with activate: true leaves an extension a moderator decided against switched
 *     off, and the answer names the decision (security review portion 85, H-1).
 *   2026-12-27 — A manifest's schedules are held to the installing account's own limit (consumer accounts phase 6).
 *   2026-12-27 — extensionOff() is imported from services/feature-switch/shipped.ts.
 *   2026-12-27 — A closed account's extension is not listed and answers as a missing one (services/extension/withheld.ts; consumer accounts phase 5).
 *   2026-12-27 — Switching an extension on asks the moderator's decision, and an operator's act against somebody's extension asks a reason (consumer accounts phase 5).
 *   2026-12-26 — aimeat_extension_get shows the config values an owner set only to that account and the
 *     operator (services/extension/config-shown.ts).
 *   2026-12-26 — `used_by` names the apps the app list shows the caller and the cortexes they may see, as
 *     GET /v1/extensions does (security review portion 63, CB1, F-70907eeaff).
 *   2026-12-26 — Install, its upload address and activate are refused FEATURE_DISABLED while the operator
 *     has extensions turned off; reading, deactivating and deleting stay (security review portion U8).
 *   2026-12-26 — aimeat_extension_get answers each script once (`scripts`, named by each action's
 *     `script` in place of `script_content`), inside the answer limit; `script` and `offset` read one
 *     that did not fit (services/extension/source-answer.ts).
 *   2026-12-25 — aimeat_extension_install under a plain name another account holds stores the extension
 *     as `<owner>/<name>` in place of a refusal, and `warnings` says so (component-address/address.ts).
 *   2026-12-26 — aimeat_extension_get answers person_data (services/extension/person-data-declaration.ts).
 *   2026-12-24 — The users of an extension count also when they name it by its full address (usersOf).
 *   2026-12-17 — aimeat_extension_list and the extension resource list read the active extensions lean,
 *     without their action scripts, which neither answers (security review portion 27, C5).
 *     aimeat_extension_invoke's ctx.email sends through the node's mail service (invoke.ts, C1).
 *   2026-12-17 — aimeat_extension_activate, and aimeat_extension_install with activate, answer a
 *     SCHEDULE_LIMIT warning naming the manifest schedules left out at schedules.max_per_owner, as
 *     POST /v1/extensions/:name/activate does (services/extension/lifecycle.ts scheduleLimitWarning).
 *   2026-12-10 — aimeat_extension_config_set takes shared_vault_secrets (services/extension/shared-vault-secrets.ts);
 *     aimeat_extension_get answers it.
 *   2026-12-01 — aimeat_extension_install answers config_kept and config_dropped on an update: the
 *     owner's own config values it kept (services/extension/owner-config.ts).
 *   2026-11-21 — aimeat_extension_get with include_source also answers `manifest` (YAML) and `scripts`,
 *     which install the extension again as it is (services/extension/manifest-export.ts).
 *   2026-11-21 — aimeat_extension_invoke of an action marked `decision: person` answers the approval
 *     request the person allows; nothing ran (services/extension/internal/person-decision.ts).
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   2026-10-29 — aimeat_extension_activate refuses an extension whose code a package brought in under
 *     install role operator until an operator allows it, as the REST door does; an operator's activate
 *     is that approval (services/extension-code-hold.ts; secaudit2026oct26 round 8c).
 *   2026-10-26 — The owner is additive: aimeat_extension_install keeps the bare name and meets another account's record as before (services/component-address.ts; Jouni, 2026-10-26).
 *   2026-10-25 — Names live in the owner's namespace (services/component-address.ts): install stores `<owner>/<name>` (or the owner's existing or released bare name), and every tool reads `name` as an address: the managing tools the caller's own first, get and invoke the bare record first (owner namespaces wish, secaudit2026oct22).
 *   2026-10-25 — aimeat_extension_install asks the install rule before it hands out an upload URL, and a refusal by the install role names the setting and the operator (secaudit2026oct22 lead 128).
 *   2026-10-25 — aimeat_extension_get answers installed_by_principal, the principal that wrote the code, as the REST detail does (secaudit2026oct22 lead 98, transparency).
 *   2026-10-25 — emailPolicy 'unrestricted' from a caller that is not an operator caller is asked of the
 *     operators: aimeat_extension_config_set and aimeat_extension_install answer `approval_request`,
 *     pending until an operator answers (secaudit2026oct22, the approval standard).
 *   2026-10-25 — aimeat_extension_config_set tells the service whether the agent may choose a secret's host (secaudit2026oct22).
 *   2026-10-25 — aimeat_extension_install with update: true asks the manage rule as a code write (writesCode) (secaudit2026oct22).
 *   2026-10-25 — aimeat_extension_config_set tells the service whether the caller is an operator caller: only one sets emailPolicy (secaudit2026oct22).
 *   2026-10-24 — aimeat_extension_invoke no longer hands the session's bearer to the run: ctx.buy runs
 *     the seller's action for the buying extension's GEAI (secaudit2026oct22,
 *     ext-purchase:buy-forwards-outer-caller-bearer).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-21 — aimeat_extension_get answers `uses_secrets`: which vault secrets the scripts send where.
 *   v2.10.0 — 2026-10-20 — aimeat_extension_unattended_reader: what an extension may read with nobody
 *     present. READ ONLY, because the write is the person's own decision and takes
 *     requireOwnerPrincipal; the answer carries where they make it (Jouni, 2026-10-20).
 *   2026-10-16 — aimeat_extension_invoke runs services/extension-invoke.ts, the sequence
 *     POST /v1/ext/:extName/:actionId runs: the error text is redacted of credential-shaped text, the
 *     call duration and count are recorded, a version pin (name@version) resolves, the app membership
 *     and ctx.buy reach the script, and a refusal reads `CODE: message` (QA audit D2-05).
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   v2.9.1 — 2026-10-09 — aimeat_extension_invoke decrypts secret config for the field it is bound to
 *     (SecretBinding; secrets audit 2026-10-09, 1.1).
 *   v2.9.0 — 2026-10-09 — aimeat_extension_config_set (services/extension-config-set.ts).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v2.8.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v2.7.0 — 2026-10-05 — The action run passes the extension's capabilities to buildExtensionCtx
 *     (secaudit 2026-10, PKG-3).
 *   v2.6.0 — 2026-10-01 — aimeat_iam_define takes default_role, version, author and ext_name and passes
 *     them to defineAppIam (audit 2026-10-01, defect B).
 *   v2.5.0 — 2026-09-29 — ctx.files is told the caller is this session's agent, so a file read
 *     passes the classification check as an AI (TARGET-082 V4).
 *   v2.4.2 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v2.4.1 — 2026-09-13 — An install refusal carries its details (ODPS_FIELD_TOO_LONG names the field,
 *     its length, the cap and the room left).
 *   v2.4.0 — 2026-09-13 — aimeat_extension_get takes include_source and returns each action's
 *     script_content past the installer check GET /v1/extensions/:name?full=true applies. The scripts
 *     were readable over HTTP only, so an agent extending its own installed extension had to rebuild
 *     every existing action from memory.
 *   v2.3.0 — 2026-09-06 — aimeat_extension_invoke passes the session's scopes into ctx.caller, as
 *     the HTTP door does, so a script holding a permission word answers the same on both surfaces.
 *   v2.2.0 — 2026-09-05 — aimeat_extension_invoke attaches ctx.workspace when the manifest declares
 *     it, as the session's agent with the session's scopes (services/extension-workspace.ts), so
 *     an action that keeps a shared workspace record works through this door as it does over HTTP.
 *   v2.1.0 — 2026-09-03 — extension_list carries installed_by and used_by; extension_get carries used_by (the dependency map).
 *   v2.0.0 — 2026-08-11 — Install, activate, deactivate and delete go through
 *     services/extension-lifecycle.ts instead of calling storage here. Four side effects the HTTP
 *     door has always had were missing on this one: deleting removed the row and left the scheduled
 *     jobs and the whole ext: namespace behind, activating never registered the manifest's schedules
 *     or ran its @activate jobs, deactivating left the cron firing, and a redeploy of an identical
 *     manifest re-ran the extension's initialisation instead of answering "unchanged".
 *   v1.0.0 — 2026-03-21 — Initial creation: 2 tools + 1 resource for extension management via MCP
 *   v1.1.0 — 2026-05-02 — Add 5 lifecycle tools: install, activate, deactivate, delete, get
 *   v1.2.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.3.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.1 -- 2026-06-19 -- Security (CR-1): ctx.wallet.consume rejects non-positive/non-finite amounts before debiting.
 *   v1.4.0 — 2026-07-16 — ctx.memory.getPublic owner-agent fallback batches into one listMemoryForOwners
 *   v1.5.0 — 2026-07-19 — aimeat_extension_install gains update:true (in-place upsert preserving
 *     lifecycle + ext: memory, owner-gated) and activate:true (skip separate activate call);
 *     closes pitfall ext/extension-install-no-upsert
 *   v1.9.0 — 2026-08-11 — The two money steps that ran after the paywall on the HTTP door only:
 *     the refund when a paid script throws, and the accrual of the provider's beneficiary
 *     designation. The same failure cost the buyer through one door and nothing through the
 *     other, and a promised revenue share was credited for HTTP calls and not for agent calls.
 *   v1.8.0 — 2026-08-11 — The install ceilings (node-wide and per-owner) that POST/PUT /v1/extensions
 *     have always applied, the shared ownership rule instead of a local copy that read an empty
 *     installedBy as permission, and sandboxLimits for the invoke path.
 *   v1.7.0 — 2026-08-10 — The sandbox context comes from buildExtensionCtx, and the paywall runs
 *                         here too. This door executed the script without asking, so a priced
 *                         action was free through a tool call and metered over HTTP. The wallet is
 *                         the shared one, so the per-call debit ceiling applies here as well.
 *   v1.6.0 — 2026-08-05 — aimeat_extension_invoke ctx gains files (makeExtensionFiles, parity with
 *     the REST door): file-storing actions (universe render/checkpoint) no longer answer
 *     UNAVAILABLE over MCP
 */

import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import { buildExtensionRecordFromManifest } from '../services/extension/manifest.js';
import { getExtSecretKeys, maskSecretFields } from '../services/extension-record/secrets.js';
import { usesSecretsOf } from '../services/extension-record/secret-uses.js';
import { personDataOf } from '../services/extension/person-data-declaration.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { enforcePaywall } from '../services/extension-access/paywall.js';
import { createRefusalRecorder, refusalText } from '../services/extension-access/metered-response.js';
import { invokeExtensionAction } from '../services/extension/invoke.js';
import { capabilitiesOfRecord } from '../services/extension-record/capability-declaration.js';
import { canManageExtensionAs, type ExtensionCaller } from '../services/extension-access/manage.js';
import { installRoleRefusal } from '../services/extension-record/install-role.js';
import { findExtension, placeExtensionInstall } from '../services/component-address/address.js';
import { extensionsListedTo } from '../services/extension/listed-to.js';
import { extensionKnownTo } from '../services/extension/withheld.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { codeHoldRefusal, takeHoldOff } from '../services/extension/code-hold.js';
import {
    writeExtensionRecord, activateExtension, deactivateExtension, uninstallExtension, scheduleLimitWarning,
} from '../services/extension/lifecycle.js';
import { actGate } from '../services/moderation/decision.js';
import { switchOnHeld } from '../services/moderation/install-hold.js';
import { carriedConfigAnswer } from '../services/extension/owner-config.js';
import { shownConfig } from '../services/extension/config-shown.js';
import { nodeContext } from '../services/node/context.js';
import { logger } from '../utils/logger.js';
import { generateUploadToken, buildUploadMeta } from '../services/upload/token.js';
import { annotationsFor } from './annotations.js';
import { dependencyIndex, usersOf, usedBySummary } from '../services/dependency-map.js';
import { namesForReader } from '../services/cortex/names-for-reader.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { defineAppIam } from '../services/iam/define-app-iam.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { setExtensionConfig, mayChooseSecretHost } from '../services/extension/config-set.js';
import { setSharedVaultSecrets, sharedVaultNames } from '../services/extension/shared-vault-secrets.js';
import { requesterOf } from '../services/publish-requests/ask.js';
import {
    askOperatorsForEmailPolicy, manifestAsksUnrestrictedEmail, grantsUnrestrictedEmail, type EmailPolicyAsk,
} from '../services/extension/email-policy-ask.js';
import { readAuthorityOf, readAuthorityPayload } from '../services/extension/read-authority.js';
import { toolError } from './tool-error.js';
import { scriptFilesOf } from '../services/extension/manifest-export.js';
import { limitsFor } from '../services/quota-record/own-limits.js';
import { extensionOff } from '../services/feature-switch/shipped.js';
import { featureOff } from '../services/feature-switch/switch.js';
import { extensionScript, extensionSource, noSuchScript } from '../services/extension/source-answer.js';
import { toolAnswerBudgetChars } from '../models/answer-budget.js';

export function registerExtensionsTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The session's own scopes. Unused here: the session caller below carries them. */
    _sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts), for the ownership guard on
     *  activate/deactivate/delete and the caller an action runs as. */
    caller: () => CallerContext,
    /** The session's current bearer. Unused: ctx.buy runs the seller's action for the buying
     *  extension's own GEAI and takes no credential of this session (secaudit2026oct22). */
    _getToken?: () => string | undefined,
): void {
    const agentGaii = getAgentGaii();
    /** The session's caller object; tool bodies below name their own `caller` for the auth view. */
    const sessionCaller = caller;
    /** The apps and cortexes a `used_by` answer may name to this caller, as on GET /v1/extensions. */
    const readerNames = async () => {
        const session = sessionCaller();
        return namesForReader(storage, config.nodeId, { auth: session.auth, operator: await session.operator() });
    };
    /** The dependants of one extension, with the names this caller may see. */
    const usedByFor = async (name: string) => {
        const { visible, cortexes } = await readerNames();
        return usedBySummary(await usersOf(storage, 'extension', name), visible, cortexes);
    };

    /**
     * The caller, in the shape canManageExtensionAs() and the install caps expect.
     *
     * The role stays 'agent' and nothing else. An MCP session is always an agent record
     * (mcp/index.ts:346), and the current connect path — device authorization — issues a token
     * carrying exactly ['agent'] (routes/agents/device-auth.ts:152). The owner's roles are not
     * copied here: the operator's reach is asked of the session (isOperatorCaller, inside
     * canManageExtensionAs), so only an operator's agent holding operator:admin carries it, the same
     * answer REST gives. The session caller's `auth` view, so the call sites cannot drift apart.
     */
    function resolveCaller(): ExtensionCaller {
        return caller().auth;
    }

    /** The active extensions this caller's list shows, as GET /v1/extensions decides it. Lean: no script is read. */
    const activeListed = async () => {
        const auth = resolveCaller();
        return extensionsListedTo(await storage.listExtensions({ status: 'active', lean: true }), { auth, operator: await isOperatorCaller(storage, auth) });
    };

    // ── Resource: extension details ──
    mcp.registerResource(
        'extension-details',
        new ResourceTemplate('aimeat://extensions/{name}', {
            list: async () => {
                // Names and descriptions only: lean, so no script is read (security review portion 27, C5).
                const active = await activeListed();
                return {
                    resources: active.map(ext => ({
                        uri: `aimeat://extensions/${encodeURIComponent(ext.name)}`,
                        name: ext.name,
                        mimeType: 'application/json',
                        description: `Extension: ${ext.name} v${ext.version} — ${ext.description}`,
                    })),
                };
            },
        }),
        { mimeType: 'application/json', description: 'Extension details and available actions' },
        async (uri, variables) => {
            const name = decodeURIComponent(variables.name as string);
            const ext = await extensionKnownTo(storage, await findExtension(storage, name, resolveCaller().owner), resolveCaller());
            if (!ext) return { contents: [{ uri: uri.toString(), text: 'Extension not found' }] };
            return {
                contents: [{
                    uri: uri.toString(),
                    text: JSON.stringify({
                        name: ext.name,
                        version: ext.version,
                        description: ext.description,
                        author: ext.author,
                        status: ext.status,
                        actions: ext.actions.map(a => ({
                            id: a.id,
                            method: a.method,
                            path: a.path,
                            input_schema: a.inputSchema,
                            output_schema: a.outputSchema,
                        })),
                        required_apis: ext.requiredApis,
                        federation: ext.federation,
                        installed_at: ext.installedAt,
                        activated_at: ext.activatedAt,
                    }),
                    mimeType: 'application/json',
                }],
            };
        },
    );

    // ── Tool 1: aimeat_extension_list ──
    mcp.registerTool(
        'aimeat_extension_list',
        {
            description: descriptionFor('aimeat_extension_list'),
            inputSchema: zodShapeFor('aimeat_extension_list'),
            annotations: annotationsFor('aimeat_extension_list'),
        },
        async () => {
            // Lean, as GET /v1/extensions reads it: the answer names no script (security review portion 27, C5).
            const active = await activeListed();
            // Who uses each one, from the dependency map — the same rows GET /v1/extensions carries,
            // so an agent deciding whether to build or reuse reads what the page reads.
            const deps = await dependencyIndex(storage);
            const { visible, cortexes } = await readerNames();
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(active.map(ext => ({
                        name: ext.name,
                        version: ext.version,
                        description: ext.description,
                        author: ext.author,
                        installed_by: ext.installedBy,
                        used_by: usedBySummary(deps.byExtension.get(ext.name), visible, cortexes),
                        actions: ext.actions.map(a => ({
                            id: a.id,
                            method: a.method,
                            path: a.path,
                        })),
                        federation: ext.federation,
                        installed_at: ext.installedAt,
                        activated_at: ext.activatedAt,
                    }))),
                }],
            };
        },
    );

    // ── Tool: aimeat_iam_define (P5 — validate + design an app's IAM level schema + command manifest) ──
    mcp.registerTool(
        'aimeat_iam_define',
        {
            description: descriptionFor('aimeat_iam_define'),
            inputSchema: zodShapeFor('aimeat_iam_define'),
            annotations: annotationsFor('aimeat_iam_define'),
        },
        async ({ app_id, levels, commands, default_role, version, author, ext_name }) => {
            const result = defineAppIam({
                appId: app_id, levels, commands, defaultRole: default_role, version, author, extName: ext_name,
            });
            return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
        },
    );

    // ── Tool 2: aimeat_extension_invoke ──
    // The sequence is services/extension/invoke.ts, the one POST /v1/ext/:extName/:actionId runs:
    // the version pin, the app membership, the paywall, the sandbox context with ctx.buy, the refund,
    // the call duration and count, the accrual and the redacted failure text. This tool renders the
    // answer as text. Cross-owner invocation is intended (an extension is a sellable capability), and
    // the paywall inside the sequence is what makes it safe.
    mcp.registerTool(
        'aimeat_extension_invoke',
        {
            description: descriptionFor('aimeat_extension_invoke'),
            inputSchema: zodShapeFor('aimeat_extension_invoke'),
            annotations: annotationsFor('aimeat_extension_invoke'),
        },
        async ({ extension_name, action_id, input, instance_id }) => {
            const session = caller();
            // A paywall refusal is recorded, not sent, and rendered below in the tool's own words.
            const refusal = createRefusalRecorder();
            const out = await invokeExtensionAction({
                config, storage, enforcePaywall,
                extRef: extension_name,
                instanceId: instance_id || undefined,
                actionId: action_id,
                input: input ?? {},
                // An MCP session is an agent acting for its owner: no pay token, no internal pass, no
                // named app tool and no app grant. Its roles and scopes are the session's.
                caller: {
                    gaii: session.principal, metered: session.principal, owner: session.owner, kind: session.kind,
                    roles: [...session.roles], scopes: [...session.scopes], appGrantId: null,
                },
                paywall: { res: refusal },
            });
            if (out.kind === 'paywall') {
                return { content: [{ type: 'text' as const, text: refusal.refusal ? refusalText(refusal.refusal) : 'The call was refused.' }], isError: true };
            }
            if (out.kind === 'refused') return { ...toolError(out.code, out.message) };
            // The person's own decision: nothing ran, one request waits for the person (services/extension/internal/person-decision.ts).
            if (out.kind === 'awaiting') return { content: [{ type: 'text' as const, text: JSON.stringify(out.body) }] };
            emitResourceUpdated(agentGaii, `aimeat://extensions/${encodeURIComponent(out.extName)}`);
            return { content: [{ type: 'text' as const, text: JSON.stringify(out.result) }] };
        },
    );

    // ── Tool 3: aimeat_extension_install ──
    mcp.registerTool(
        'aimeat_extension_install',
        {
            description: descriptionFor('aimeat_extension_install'),
            inputSchema: zodShapeFor('aimeat_extension_install'),
            annotations: annotationsFor('aimeat_extension_install'),
        },
        async ({ manifest: manifestYaml, scripts, update, activate }) => {
            // A caller who sent scripts plainly meant to install inline. Falling through to upload
            // mode here handed them an upload_url instead, dropped the scripts on the floor and said
            // nothing — so the "workaround" for a broken ZIP path silently became the ZIP path.
            if (!manifestYaml && scripts) {
                return {
                    content: [{
                        type: 'text' as const,
                        text: 'Inline mode needs BOTH manifest and scripts — scripts were provided without a manifest, '
                            + 'so nothing was installed. Send the manifest YAML too, or omit scripts to get an upload URL for a ZIP.',
                    }],
                    isError: true,
                };
            }

            // --- UPLOAD MODE: no manifest provided, return presigned upload URL ---
            if (!manifestYaml) {
                // The upload URL is an install, so the install rule is asked before it is handed out,
                // as the inline mode below asks it: the install role included (installRoleRefusal).
                const minter = resolveCaller();
                if (!(await canManageExtensionAs(storage, config, minter, minter.owner, { action: 'install', subject: '(upload)' }))) {
                    const byRole = await installRoleRefusal(storage, config, minter.owner);
                    return { content: [{ type: 'text' as const, text: byRole ?? 'Installing an extension needs the ext:write permission, which this session does not have.' }], isError: true };
                }
                const off = featureOff(config, 'extensions');
                if (off) return { ...toolError(off.code, off.message) };
                const maxBytes = config.extensionMaxCodeSizeKb * 1024 * 50;
                // The caller's update/activate intent must survive into the token, or the upload
                // silently ignores it: this meta used to be `{}`, so `update: true` was accepted
                // here and the PUT still failed ALREADY_EXISTS. buildUploadMeta picks exactly the
                // keys PRESIGNED_META_KEYS declares for this utype.
                const token = await generateUploadToken({
                    sub: getAgentGaii(),
                    utype: 'extension',
                    meta: buildUploadMeta('extension', { update, activate }),
                    maxBytes,
                    contentType: 'application/zip',
                });

                const uploadUrl = `${config.baseUrl}/v1/upload/${token}`;

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            mode: 'upload',
                            upload_url: uploadUrl,
                            upload_method: 'PUT',
                            content_type: 'application/zip',
                            max_size_bytes: maxBytes,
                            expires_in_seconds: 3600,
                            zip_structure: 'manifest.yaml at root, scripts in scripts/ directory',
                            note: 'Create a ZIP with manifest.yaml and scripts/*.js, then PUT it to upload_url.',
                        }),
                    }],
                };
            }

            // --- INLINE MODE: manifest provided, process immediately ---
            if (!scripts) {
                return { content: [{ type: 'text' as const, text: 'scripts is required when using inline mode (manifest provided)' }], isError: true };
            }

            // Validation + record building is the SHARED builder that REST (POST/PUT /v1/extensions)
            // and the ZIP upload path use. This tool used to carry its own thinner copy, which is how
            // ODPS descriptors, commercial plans, instances validation and manifest field type-checking
            // ended up applying on some install paths and not others.
            const caller = resolveCaller();
            const callerOwner = caller.owner;
            const isOperator = await isOperatorCaller(storage, caller);
            const built = buildExtensionRecordFromManifest(
                manifestYaml, scripts, await limitsFor({ storage, config }, `${callerOwner}@${config.nodeId}`), callerOwner, new Date().toISOString(), isOperator,
            );
            if (!built.ok) {
                return { content: [{ type: 'text' as const, text: `${built.code}: ${built.message}` }], isError: true };
            }
            // The write permission, checked HERE and not only by the registration filter. That filter
            // is warn-only when AIMEAT_MCP_ENFORCE_SCOPES=false, and in that mode this tool installed
            // executable extension code with no permission check at all. routes/extensions/crud.ts
            // checks it in the handler for the same reason.
            if (!(await canManageExtensionAs(storage, config, caller, callerOwner, { action: 'install', subject: built.record.name }))) {
                const byRole = await installRoleRefusal(storage, config, callerOwner);
                return { content: [{ type: 'text' as const, text: byRole ?? 'Installing an extension needs the ext:write permission, which this session does not have.' }], isError: true };
            }

            const record = built.record;
            const scheduler = nodeContext().scheduler;

            // Where it lands (services/component-address/address.ts): the record the caller holds under the name (an
            // operator's update also takes another account's), else a new one, under the plain name while
            // it is free and `<owner>/<name>` otherwise.
            const { existing: existingExt, notice } = await placeExtensionInstall(storage,
                { owner: callerOwner, operator: isOperator, replacesOthers: isOperator && update === true }, record);
            const name = record.name;
            if (existingExt && !update) {
                return { content: [{ type: 'text' as const, text: `Extension "${name}" is already installed — pass update: true to upsert it in place (activation status and its ext: memory are preserved), or delete + reinstall.` }], isError: true };
            }
            if (existingExt && update) {
                // Only the installing owner may update their extension in place. The rule is the
                // shared one, not a local retelling of it: the local version read an EMPTY
                // installedBy as permission, so an imported or legacy record could be overwritten
                // in place by any agent holding ext:write. canManageExtensionAs compares owners
                // directly, which refuses an empty installer to everyone but an operator.
                if (!(await canManageExtensionAs(storage, config, caller, existingExt.installedBy, { action: 'update', subject: name, writesCode: true }))) {
                    return { content: [{ type: 'text' as const, text: `Extension "${name}" was installed by "${existingExt.installedBy || 'an unknown installer'}" — only the installing owner may update it` }], isError: true };
                }
            }

            try {
                // The whole write is services/extension/lifecycle.ts: the node-wide and per-owner
                // install ceilings, the secret encryption (this path once wrote config straight to
                // storage, so a `type: secret` value was persisted in the clear), the no-op shortcut
                // for an identical manifest, the in-place swap with its schedule re-registration, and
                // the EXCHANGE re-projection. Writing any of that out here is how the two doors came
                // to disagree in the first place.
                const written = await writeExtensionRecord({ storage, config, scheduler }, record, {
                    existing: existingExt ?? null,
                    ownerName: callerOwner,
                    actor: agentGaii,
                    isOperator,
                });
                if (!written.ok) {
                    return { content: [{ type: 'text' as const, text: `${written.code}: ${written.message}${written.details ? `\n${JSON.stringify(written.details)}` : ''}` }], isError: true };
                }
                const result = written.record;
                logger.info(`Extension ${written.action} via MCP: ${result.name}`, {
                    version: result.version, by: record.installedBy, reinitialized: written.reinitialized,
                });
                // A manifest asking for emailPolicy 'unrestricted' from a caller that is not an
                // operator caller: the grant was left out, and the operators are asked (services/extension/email-policy-ask.ts).
                const emailAsk: EmailPolicyAsk | null = !isOperator && manifestAsksUnrestrictedEmail(manifestYaml) && !grantsUnrestrictedEmail(result.config)
                    ? await askOperatorsForEmailPolicy({ storage, config }, result, requesterOf({ storage, config }, sessionCaller()),
                        grantsUnrestrictedEmail(existingExt?.config) ? 'code-changed' : 'asked')
                    : null;

                // Optional immediate activation (skips the separate activate call). The shared
                // activation registers the manifest's schedules and runs its @activate jobs, which
                // the status write here never did.
                let status = result.status;
                const refusedSchedules: string[] = [];
                // What a moderator decided against is stored and stays off (services/moderation/install-hold.ts).
                const held = activate && status !== 'active'
                    ? await switchOnHeld({ storage, config }, sessionCaller().auth, { type: 'extension', id: result.name, owner: result.installedBy }) : null;
                if (activate && status !== 'active' && !held) {
                    const activated = await activateExtension({ storage, config, scheduler }, result, agentGaii, { refusedSchedules });
                    status = activated?.status ?? 'active';
                }
                // A manifest schedule left out at schedules.max_per_owner is said beside the manifest's warnings.
                const limited = scheduleLimitWarning(result.name, refusedSchedules, (await limitsFor({ storage, config }, `${result.installedBy}@${config.nodeId}`)).scheduleMaxPerOwner);
                const stored = written.notice ?? notice;
                const warnings = [...(held ? [held] : []), ...(stored ? [stored] : []), ...(built.warnings ?? []), ...(limited ? [limited] : [])];
                // Actions may have changed (or just went live) — refresh aggregated capabilities.
                if (status === 'active') {
                    import('../services/capabilities/aggregator.js')
                        .then(m => m.runCapabilityAggregation(config, storage))
                        .catch(err => logger.error('Capability aggregation after MCP extension install failed', { error: String(err) }));
                }

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            name: result.name,
                            version: result.version,
                            status,
                            action: written.action,
                            // The owner's own config values an update kept, and the ones whose field
                            // the new manifest dropped (services/extension/owner-config.ts).
                            ...carriedConfigAnswer(written),
                            actions: result.actions.map(a => ({ id: a.id, method: a.method, path: a.path })),
                            // What the manifest lost or what the sandbox cannot do. The HTTP door has
                            // always returned these; an author installing through an agent learned
                            // nothing, so a stripped emailPolicy or a Math.random() went unmentioned.
                            ...(warnings.length ? { warnings } : {}),
                            ...(emailAsk && 'approval_request' in emailAsk ? { approval_request: emailAsk.approval_request } : {}),
                            ...(emailAsk && 'warnings' in emailAsk ? { approval_warnings: emailAsk.warnings } : {}),
                        }),
                    }],
                };
            } catch (err) {
                return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to ${update ? 'update' : 'install'} extension: ${(err as Error).message}` }], isError: true }, err);
            }
        },
    );

    // ── Tool 4: aimeat_extension_activate ──
    mcp.registerTool(
        'aimeat_extension_activate',
        {
            description: descriptionFor('aimeat_extension_activate'),
            inputSchema: zodShapeFor('aimeat_extension_activate'),
            annotations: annotationsFor('aimeat_extension_activate'),
        },
        async ({ name: address }) => {
            // `<owner>/<name>`, the alias of a bare record, or a bare name read for this caller (own first).
            const ext = await extensionKnownTo(storage, await findExtension(storage, address, resolveCaller().owner, 'manage'), resolveCaller());
            const name = ext?.name ?? address;
            if (!ext) {
                return { content: [{ type: 'text' as const, text: `Extension "${name}" not found` }], isError: true };
            }

            // Only the installer may activate their extension. This tool had no ownership check at
            // all, so any agent holding ext:write reached every extension on the node — including
            // another owner's. routes/extensions/crud.ts has refused that since it was written, via
            // canManageInstalledExt; that function needed an Express request, so the surface without
            // one never called it. Same rule, same wording: not found rather than not yours.
            if (!(await canManageExtensionAs(storage, config, resolveCaller(), ext.installedBy, { action: 'activate', subject: name }))) {
                return { content: [{ type: 'text' as const, text: `Extension "${name}" not found` }], isError: true };
            }

            // Code a package brought in under install role operator waits for an operator, as on REST
            // (services/extension/code-hold.ts); an operator's activate is that approval.
            const isOperator = await isOperatorCaller(storage, resolveCaller());
            const held = codeHoldRefusal(ext, isOperator);
            if (held) return { content: [{ type: 'text' as const, text: held.message }], isError: true };
            const off = await extensionOff(storage, config, ext);
            if (off) return { ...toolError(off.code, off.message) };
            const gate = await actGate({ storage, config }, caller().auth, { type: 'extension', id: name, owner: ext.installedBy }, 'on');
            if (gate) return toolError(gate.code, gate.message);

            try {
                // Activating is three things: the status, the schedules the manifest declares, and
                // the @activate jobs that do the extension's first run. This tool wrote the status
                // and stopped, so an extension switched on by an agent never started its clock —
                // it looked installed, active and idle. One implementation, in
                // services/extension/lifecycle.ts.
                const refusedSchedules: string[] = [];
                const updated = await activateExtension(
                    { storage, config, scheduler: nodeContext().scheduler }, isOperator ? await takeHoldOff(storage, ext) : ext, getAgentGaii(),
                    { refusedSchedules },
                );
                // A manifest schedule left out at schedules.max_per_owner is said, as POST .../activate says it.
                const limited = scheduleLimitWarning(name, refusedSchedules, (await limitsFor({ storage, config }, `${ext.installedBy}@${config.nodeId}`)).scheduleMaxPerOwner);

                // Trigger capability aggregation so the extension appears immediately
                import('../services/capabilities/aggregator.js')
                    .then(m => m.runCapabilityAggregation(config, storage))
                    .catch(err => logger.error('Capability aggregation after MCP extension activate failed', { error: String(err) }));

                logger.info(`Extension activated via MCP: ${name}`, { by: getAgentGaii() });

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            name,
                            status: updated?.status ?? 'active',
                            activated_at: updated?.activatedAt ?? null,
                            ...(limited ? { warnings: [limited] } : {}),
                        }),
                    }],
                };
            } catch (err) {
                return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to activate extension: ${(err as Error).message}` }], isError: true }, err);
            }
        },
    );

    // ── aimeat_extension_config_set: PATCH /v1/extensions/:name/config, one service ──
    mcp.registerTool(
        'aimeat_extension_config_set',
        {
            description: descriptionFor('aimeat_extension_config_set'),
            inputSchema: zodShapeFor('aimeat_extension_config_set'),
            annotations: annotationsFor('aimeat_extension_config_set'),
        },
        async ({ name: address, config: values, shared_vault_secrets: sharedNames }) => {
            const caller = resolveCaller();
            const ext = await extensionKnownTo(storage, await findExtension(storage, address, caller.owner, 'manage'), caller);
            const name = ext?.name ?? address;
            if (!ext || !(await canManageExtensionAs(storage, config, caller, ext.installedBy, { action: 'update', subject: name }))) {
                return { ...toolError('NOT_FOUND', `Extension "${name}" not found`) };
            }
            // The owner's own vault secrets this extension uses for every caller (PATCH .../config, shared_vault_secrets).
            if (sharedNames !== undefined) {
                if (values !== undefined) return { ...toolError('INVALID_INPUT', 'Send config and shared_vault_secrets in two calls.') };
                const who = sessionCaller();
                const shared = await setSharedVaultSecrets({ storage, config }, ext, sharedNames, {
                    principal: who.principal, accountGhii: who.ownerGhii, mayChooseSecretHosts: mayChooseSecretHost(who.principalView),
                });
                if (!shared.ok) return { ...toolError(shared.code, shared.message) };
                return { content: [{ type: 'text' as const, text: JSON.stringify({ name, shared_vault_secrets: shared.shared }) }] };
            }
            const out = await setExtensionConfig({ storage, config }, ext, values, {
                isOperator: await isOperatorCaller(storage, caller),
                mayChooseSecretHosts: mayChooseSecretHost({ roles: caller.roles, scopes: caller.scopes, principal: agentGaii }),
                asker: requesterOf({ storage, config }, sessionCaller()),
            });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            const hosts = capabilitiesOfRecord(out.record).hosts;
            return { content: [{ type: 'text' as const, text: JSON.stringify({
                name, changed: out.changed,
                config: maskSecretFields(out.record.config, getExtSecretKeys(out.record)),
                ...(hosts ? { network_hosts: hosts } : {}),
                // The emailPolicy grant asked of the operators, pending until one answers (services/extension/email-policy-ask.ts).
                ...(out.approval_request ? { approval_request: out.approval_request } : {}),
                ...(out.warnings ? { warnings: out.warnings } : {}),
            }) }] };
        },
    );

    // ── aimeat_extension_unattended_reader: GET /v1/extensions/:name/unattended-reader ──
    // READ ONLY, and there is no companion set tool on purpose: the write is the person's own
    // decision about their own data and takes requireOwnerPrincipal, which no MCP session holds.
    // The answer carries where they change it, so the agent can hand that to them in chat
    // (routes/extensions/unattended-reader.ts says why read and write take different gates).
    mcp.registerTool(
        'aimeat_extension_unattended_reader',
        {
            description: descriptionFor('aimeat_extension_unattended_reader'),
            inputSchema: zodShapeFor('aimeat_extension_unattended_reader'),
            annotations: annotationsFor('aimeat_extension_unattended_reader'),
        },
        async ({ name }) => {
            // readAuthorityOf, not storage.getExtension: the service owns this question on both
            // surfaces, so neither reads the record for itself (pnpm check:shared-impl).
            const found = await readAuthorityOf({ storage }, name, resolveCaller().owner);
            if (!found || !(await canManageExtensionAs(storage, config, resolveCaller(), found.ext.installedBy, { action: 'read', subject: name }))) {
                return { ...toolError('NOT_FOUND', `Extension "${name}" not found`) };
            }
            const payload = readAuthorityPayload(name, found.view);
            return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }] };
        },
    );

    // ── Tool 5: aimeat_extension_deactivate ──
    mcp.registerTool(
        'aimeat_extension_deactivate',
        {
            description: descriptionFor('aimeat_extension_deactivate'),
            inputSchema: zodShapeFor('aimeat_extension_deactivate'),
            annotations: annotationsFor('aimeat_extension_deactivate'),
        },
        async ({ name: address }) => {
            // `<owner>/<name>`, the alias of a bare record, or a bare name read for this caller (own first).
            const ext = await extensionKnownTo(storage, await findExtension(storage, address, resolveCaller().owner, 'manage'), resolveCaller());
            const name = ext?.name ?? address;
            if (!ext) {
                return { content: [{ type: 'text' as const, text: `Extension "${name}" not found` }], isError: true };
            }

            // Only the installer may deactivate their extension. This tool had no ownership check at
            // all, so any agent holding ext:write reached every extension on the node — including
            // another owner's. routes/extensions/crud.ts has refused that since it was written, via
            // canManageInstalledExt; that function needed an Express request, so the surface without
            // one never called it. Same rule, same wording: not found rather than not yours.
            if (!(await canManageExtensionAs(storage, config, resolveCaller(), ext.installedBy, { action: 'deactivate', subject: name }))) {
                return { content: [{ type: 'text' as const, text: `Extension "${name}" not found` }], isError: true };
            }

            const gate = await actGate({ storage, config }, caller().auth, { type: 'extension', id: name, owner: ext.installedBy }, 'off');
            if (gate) return toolError(gate.code, gate.message);
            try {
                // The status and the scheduled jobs together. This tool wrote only the status, so a
                // deactivated extension kept firing on its cron until somebody deactivated it again
                // over HTTP.
                await deactivateExtension({ storage, config, scheduler: nodeContext().scheduler }, name);

                logger.info(`Extension deactivated via MCP: ${name}`, { by: getAgentGaii() });

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ name, status: 'inactive' }),
                    }],
                };
            } catch (err) {
                return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to deactivate extension: ${(err as Error).message}` }], isError: true }, err);
            }
        },
    );

    // ── Tool 6: aimeat_extension_delete ──
    mcp.registerTool(
        'aimeat_extension_delete',
        {
            description: descriptionFor('aimeat_extension_delete'),
            inputSchema: zodShapeFor('aimeat_extension_delete'),
            annotations: annotationsFor('aimeat_extension_delete'),
        },
        async ({ name: address }) => {
            // `<owner>/<name>`, the alias of a bare record, or a bare name read for this caller (own first).
            const ext = await extensionKnownTo(storage, await findExtension(storage, address, resolveCaller().owner, 'manage'), resolveCaller());
            const name = ext?.name ?? address;
            if (!ext) {
                return { content: [{ type: 'text' as const, text: `Extension "${name}" not found` }], isError: true };
            }

            // Only the installer may delete their extension. This tool had no ownership check at
            // all, so any agent holding ext:write reached every extension on the node — including
            // another owner's. routes/extensions/crud.ts has refused that since it was written, via
            // canManageInstalledExt; that function needed an Express request, so the surface without
            // one never called it. Same rule, same wording: not found rather than not yours.
            if (!(await canManageExtensionAs(storage, config, resolveCaller(), ext.installedBy, { action: 'delete', subject: name }))) {
                return { content: [{ type: 'text' as const, text: `Extension "${name}" not found` }], isError: true };
            }

            const gate = await actGate({ storage, config }, caller().auth, { type: 'extension', id: name, owner: ext.installedBy }, 'delete');
            if (gate) return toolError(gate.code, gate.message);
            try {
                // The row is not the extension. Its scheduled jobs, its `ext:{name}` memory and each
                // instance's `ext:{name}.{id}` memory go with it — which this tool did not do, so an
                // extension uninstalled by an agent left cron jobs firing against a name that no
                // longer resolved and left its data unreachable. DELETE /v1/extensions/:name has
                // cleaned all three since it was written; both doors now call the same function.
                await uninstallExtension({ storage, config, scheduler: nodeContext().scheduler }, name);

                logger.info(`Extension deleted via MCP: ${name}`, { by: getAgentGaii() });

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ name, deleted: true }),
                    }],
                };
            } catch (err) {
                return withCaughtError({ content: [{ type: 'text' as const, text: `Failed to delete extension: ${(err as Error).message}` }], isError: true }, err);
            }
        },
    );

    // ── Tool 7: aimeat_extension_get ──
    mcp.registerTool(
        'aimeat_extension_get',
        {
            description: descriptionFor('aimeat_extension_get'),
            inputSchema: zodShapeFor('aimeat_extension_get'),
            annotations: annotationsFor('aimeat_extension_get'),
        },
        async ({ name: address, include_source, script, offset }) => {
            // One script is source too, so it passes the same check as all of them.
            const wantsSource = include_source || script !== undefined;
            const ext = await extensionKnownTo(storage, await findExtension(storage, address, resolveCaller().owner), resolveCaller());
            const name = ext?.name ?? address;
            if (!ext) {
                return { content: [{ type: 'text' as const, text: `Extension "${name}" not found` }], isError: true };
            }

            // The source is the whole implementation of somebody's extension, and GET
            // /v1/extensions/:name?full=true answers it only past canManageInstalledExt. Same rule
            // here, through the request-free half of it: the installer's own principal holding
            // ext:write, or an operator. Refused outright rather than answered without the scripts,
            // because an answer that lacks what was asked for, and says nothing, reads as "this action has no code".
            if (wantsSource && !(await canManageExtensionAs(storage, config, resolveCaller(), ext.installedBy, { action: 'read-source', subject: name }))) {
                return { content: [{ type: 'text' as const, text: `The source of extension "${name}" is readable only by its installer's own sessions holding ext:write.` }], isError: true };
            }
            if (script !== undefined) {
                const part = extensionScript(ext, script, offset ?? 0, toolAnswerBudgetChars(config));
                if (!part) return { ...toolError('NOT_FOUND', noSuchScript(ext, script)) };
                return { content: [{ type: 'text' as const, text: JSON.stringify(part) }] };
            }

            const files = include_source ? scriptFilesOf(ext) : null;
            const detail = {
                name: ext.name,
                version: ext.version,
                description: ext.description,
                author: ext.author,
                status: ext.status,
                required_apis: ext.requiredApis,
                actions: ext.actions.map(a => ({
                    id: a.id,
                    method: a.method,
                    path: a.path,
                    input_schema: a.inputSchema,
                    output_schema: a.outputSchema,
                    // The file in `scripts` that holds this action's code.
                    ...(files ? { script: files.get(a.id) } : {}),
                })),
                // Secrets masked; what the owner set only to the owner and the operator (config-shown.ts).
                config: await shownConfig(storage, config, ext, resolveCaller()),
                limits: ext.limits,
                federation: ext.federation,
                instances: ext.instances,
                installed_by: ext.installedBy,
                // Which principal wrote the code (the person, or which of their agents): public
                // provenance, as GET /v1/extensions/:name answers it (Jouni, 2026-10-25).
                installed_by_principal: ext.installedByPrincipal ?? null,
                // Which vault secrets the scripts send where, and why (services/extension-record/secret-uses.ts).
                uses_secrets: usesSecretsOf(ext.config),
                // What it keeps about and reads from the person it runs for; null: it declares nothing.
                person_data: personDataOf(ext.config),
                // The installer's own secrets the extension uses for every caller, by name.
                shared_vault_secrets: sharedVaultNames(ext.config),
                installed_at: ext.installedAt,
                activated_at: ext.activatedAt,
                used_by: await usedByFor(name),
            };
            // The manifest and the scripts that install this extension again as it is: pass both to
            // aimeat_extension_install with update: true and a new version to change it. A secret's
            // value is not in it. Each script once, inside the answer limit (source-answer.ts).
            const source = include_source ? extensionSource(ext, toolAnswerBudgetChars(config) - JSON.stringify(detail).length) : {};
            return { content: [{ type: 'text' as const, text: JSON.stringify({ ...detail, ...source }) }] };
        },
    );
}
