/**
 * @file extensions-cortex.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tool definitions for the sandboxed server extensions, the per-app IAM design door,
 *   and the browser-side cortex packs.
 *
 *   Extracted from organisms-workspaces-apps.ts unchanged when that file passed the 800-line
 *   ceiling. A pure move: same entries, same descriptions, same visibility, concatenated back into
 *   the same exported list. That file is named for organisms, workspaces and apps, and extensions
 *   were never any of the three.
 * @structure extensionsCortexTools[] — concatenated into organismsWorkspacesAppsTools
 * @usage import { extensionsCortexTools } from './extensions-cortex.js';
 * @version-history
 *   2026-12-26 — aimeat_extension_get takes script and offset, for a source longer than one answer.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-26 — aimeat_cortex_activate says who sees what the activation makes, by cortex.private_parts.
 *   2026-12-25 — Both install tools say that a name another account holds is stored as `<account>/<name>`.
 *   2026-12-20 — aimeat_cortex_delete takes `force`; without it a cortex published apps load is refused
 *     CORTEX_IN_USE.
 *   2026-12-19 — aimeat_cortex_install says how an operator adds a third-party library to the node's
 *     shelf (services/cortex-record/library.ts). No parameter changed.
 *   2026-12-10 — aimeat_extension_config_set takes shared_vault_secrets: the owner's own vault secrets the extension uses for every caller.
 *   2026-11-21 — aimeat_extension_get with include_source names `manifest` and `scripts`, which install it again.
 *   2026-11-21 — aimeat_extension_invoke says an action marked `decision: person` answers an approval request.
 *   2026-11-20 — aimeat_iam_define's `app_id` is "owner/name" without `.html` (services/app-record/app-ref.ts).
 *   2026-11-13 — aimeat_cortex_list takes namespace and visibility, as GET /v1/cortex does (unit 3b).
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-25 — aimeat_extension_config_set says emailPolicy "unrestricted" is asked of the operators (secaudit2026oct22).
 *   2026-10-25 — aimeat_extension_invoke says a full run pool answers EXTENSION_RUNS_BUSY with the seconds to wait (secaudit2026oct22, lead 817).
 *   v1.8.0 — 2026-10-20 — aimeat_extension_unattended_reader: what an extension may read when it runs with nobody present, and that only the person can change it (Jouni, 2026-10-20).
 *   v1.7.2 — 2026-10-18 — aimeat_cortex_install says it answers publish_request when the node asks the owner (plan doc-mvcn6c7e4e5q, V4).
 *   v1.7.1 — 2026-10-09 — aimeat_extension_install says which config values an update keeps.
 *   v1.7.0 — 2026-10-09 — aimeat_extension_config_set: change an installed extension's config values
 *     in place, which is how an owner points a host field (manifest network.host_fields) at a new address.
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   v1.6.0 — 2026-10-01 — aimeat_iam_define says what it returns (matrix, extension, apply) and how to
 *     use the generated gate: install it with aimeat_extension_install, then AIMEAT.iam.init({ app, ext }).
 *     It had sent the caller to an `admin` action the generated gate does not have. New inputs
 *     default_role, version, author and ext_name reach the generator. Audit 2026-10-01, defect B.
 *   v1.5.0 — 2026-09-26 — aimeat_cortex_delete says what an uninstall removes.
 *   v1.4.0 — 2026-09-26 — aimeat_cortex_install says that a ZIP upload under the name of a cortex the
 *     caller installed replaces it the way update:true does, and what the redeploy of an active one
 *     takes down.
 *   v1.3.0 — 2026-09-26 — aimeat_cortex_deactivate says what a deactivation removes, whoever activated
 *     the cortex, and what stays.
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.2.0 — 2026-09-27 — aimeat_cortex_list takes name and include_source: one cortex in full, and its source.
 *   v1.1.0 — 2026-09-13 — aimeat_extension_get takes include_source (each action's script, for the
 *     installer's own sessions holding ext:write), and aimeat_cortex_install takes update (redeploy in
 *     place) and names lib_urls. Over MCP an installed extension's code could not be read back and a
 *     cortex could not be updated at all; the description sent an MCP-only agent to a REST route.
 *   v1.0.0 — 2026-08-25 — Extracted from organisms-workspaces-apps.ts (max-file-lines)
 */
import { z } from 'zod';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';
import { INPUT_LIMITS, documentText } from '../../models/input-limits.js';

export const extensionsCortexTools = [
    {
        name: 'aimeat_extension_list',
        description: 'List the node\'s ACTIVE server-side extensions with their version, description, author, available actions (id/method/path), and federation flags. Use to discover what you can call via aimeat_extension_invoke; for one extension\'s full config use aimeat_extension_get. Inactive/installed-but-not-activated extensions are not shown here.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List Extensions', readOnlyHint: true },
        surfaces: ['appdev'],
        input: {},
    },
    {
        name: 'aimeat_extension_invoke',
        description: 'Run one action of an installed, active extension by extension name + action id, passing input params (optionally scoped to a specific extension instance). Executes server-side in the sandbox and returns the action\'s result. The extension and action must exist and be active. Discover actions with aimeat_extension_list / aimeat_extension_get. When the node already runs as many extension actions as its operator allows, at once or for your account, it answers EXTENSION_RUNS_BUSY with the seconds to wait; call again after them. An action the extension marks as the person\'s own decision (decision: person, such as approving a post or accepting a sale) does not run for you: the answer is an approval request (status awaiting_owner, approve_url). Tell your owner in one sentence what you prepared and give them that address; when they allow it, the node runs it as their decision with your input, so do not call it again.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        // openWorldHint: extension actions run user-provided WASM with ctx.fetch -- effects unbounded
        annotations: { title: 'Invoke Extension Action', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        // RUN an installed extension's action. Separate from ext:write, which is about which
        // extensions exist — using a capability is not the same as installing one.
        scope: 'ext:invoke',
        surfaces: ['appdev'],
        input: {
            extension_name: { type: 'string', required: true, description: 'Name of the extension to invoke.' },
            action_id: { type: 'string', required: true, description: 'Action identifier.' },
            input: { type: 'object', description: 'Input parameters for the extension action.' },
            instance_id: { type: 'string', description: 'Instance ID for instance-scoped action execution.' },
        },
    },
    {
        name: 'aimeat_extension_install',
        description: 'Install or update a server-side extension (sandboxed WASM that can store ext: memory and call external APIs via ctx.fetch). BEFORE you build one to fetch something on a person\'s behalf on a schedule: check whether one of their agents should do it instead: load `node:aimeat-recurring-work`. An extension you write is a fourth parallel implementation if they already have an agent doing it, and it will not show up in any of their agent screens. Two modes: UPLOAD MODE (recommended) — call with no manifest to get an upload_url, then PUT a ZIP containing manifest.yaml at root and scripts in scripts/. INLINE MODE — provide the manifest YAML string plus a scripts map directly. Updating an installed extension: pass update:true to upsert it in place (activation status, lifecycle fields and its ext: memory are preserved; owner-gated). An update keeps the config the owner set: a field set with aimeat_extension_config_set, a stored secret the manifest gives no value and a host field (network.host_fields) keep the installed copy\'s value, and a field nobody set takes the new manifest\'s. The answer names them in config_kept, and in config_dropped the fields the owner had set that the new manifest no longer declares. A name another account holds is no obstacle: yours is stored as <account>/<name>, and warnings in the answer says how it is reached. Pass activate:true to activate in the same call; otherwise activate with aimeat_extension_activate.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Install Extension', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // Install, activate, deactivate or delete an extension.
        scope: 'ext:write',
        surfaces: ['appdev'],
        input: {
            manifest: { type: 'string', description: 'Extension manifest in YAML format. Omit to get an upload_url for a ZIP bundle. Use @file:path with the CLI fallback.' },
            scripts: { type: 'object', description: 'Map of script filename to JavaScript source code. Omit for upload mode.', zod: z.record(z.string(), documentText()) },
            update: { type: 'boolean', description: 'Upsert an already-installed extension in place (lifecycle + ext: memory preserved). Without this, an existing name is an error.' },
            activate: { type: 'boolean', description: 'Activate immediately after install/update.' },
        },
    },
    {
        name: 'aimeat_extension_activate',
        description: 'Activate an installed extension by name so its actions become invokable and its capabilities are aggregated. Extensions install in an inactive state — call this after aimeat_extension_install. Reverse with aimeat_extension_deactivate.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Activate Extension', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Extension lifecycle (POST /v1/extensions/:name/activate etc. → ext:write)
        // Install is NOT gated (mirrors REST: POST /v1/extensions is just requireAuth — agents
        // can push code, but it stays inert until ext:write activates it).
        scope: 'ext:write',
        surfaces: ['appdev'],
        input: { name: { type: 'string', required: true, description: 'Extension name.' } },
    },
    {
        name: 'aimeat_extension_deactivate',
        description: 'Deactivate an active extension by name, setting it inactive so its actions can no longer be invoked (it stays installed). Re-enable with aimeat_extension_activate, or remove entirely with aimeat_extension_delete.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Deactivate Extension', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'ext:write',
        surfaces: ['appdev'],
        input: { name: { type: 'string', required: true, description: 'Extension name.' } },
    },
    {
        name: 'aimeat_extension_delete',
        description: 'Uninstall an extension by name, removing it from the node (it is deactivated first if active). Irreversible — its aggregated capabilities go away too. To merely pause it, use aimeat_extension_deactivate instead.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Extension', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'ext:write',
        surfaces: ['appdev'],
        input: { name: { type: 'string', required: true, description: 'Extension name.' } },
    },
    {
        name: 'aimeat_extension_config_set',
        description: 'Change config values of an installed extension in place: no new version, no reinstall, its memory and status untouched. Give only the fields to change; the answer lists what changed and the extension\'s config, secrets masked. A field the manifest does not declare is refused, and a secret field is stored encrypted. A HOST FIELD (one the manifest names in network.host_fields, e.g. WAZUH_HOST) takes one hostname or IPv4 address with an optional :port, never a scheme, path, wildcard or list; its value is a host the extension may reach from its next run on, and the answer\'s network_hosts lists every host it reaches now. Use it when your owner\'s service moved to a new address. Only the installing owner (or an operator) may change it. emailPolicy "unrestricted" (the extension may email any address) is the operator\'s to give: unless you hold operator:admin, setting it asks this node\'s operators instead, the answer has approval_request (awaiting_operator), and you hear their answer as a message with that request id. ONE KEY FOR EVERY CALLER: pass shared_vault_secrets instead of config, a list of secret names from your owner\'s own vault (each stored with the host it is for, on the Access page or with aimeat_secret_set), and the extension fills {{secret:NAME}} with your owner\'s value for every caller who has no value of that name in their own vault, to that host only. The value never passes through you. Only the account that installed the extension can do it, in person or through an agent that holds secrets:manage; an empty list stops sharing. Every caller then spends your owner\'s key, so the extension should check who calls (ctx.caller.member for the app it serves).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set Extension Config', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'ext:write',
        surfaces: ['appdev'],
        input: {
            name: { type: 'string', required: true, description: 'Extension name.' },
            config: { type: 'object', required: false, description: 'The fields to change: { "<field>": value }, e.g. { "WAZUH_HOST": "wazuh.example.com:9200" }. A value is a string, a number or a boolean; an empty string clears a host field. Give this or shared_vault_secrets, not both.', zod: z.record(z.string(), z.union([z.string().max(INPUT_LIMITS.text), z.number(), z.boolean()])) },
            shared_vault_secrets: { type: 'array', required: false, description: 'Secret names from your owner\'s own vault that this extension uses for every caller, e.g. ["MOUSER_KEY"]. Replaces the list; [] stops sharing. Each must already be stored with a host.', zod: z.array(z.string().max(64)).max(20) },
        },
    },
    {
        name: 'aimeat_extension_unattended_reader',
        description: 'What one installed extension may read when it runs with NOBODY PRESENT: on a schedule, on an @activate job, or as a workflow step. Answers which principal wrote its code (installed_by_kind: self, agent, ecosystem, or unknown for one installed before the node recorded it) and whose reach its file reads are judged against (authority: "owner" = your person\'s own reach, private files included, which is the default on every node; "installer" = only what the principal that wrote the code can read). Read it when your person asks what an extension can see, or before you put an extension action on a schedule for them. YOU CANNOT CHANGE IT: it is their decision about their own data, and only they can make it, signed in in person. Tell them what this answers and send them to the Extensions section of their profile page; the answer has that address in changed_at_url.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Extension Unattended Reader', readOnlyHint: true },
        // The same word the rest of this group takes: it is a question about an extension this
        // person installed, and the ownership check in the route is what fences it to theirs.
        scope: 'ext:write',
        surfaces: ['appdev'],
        input: {
            name: { type: 'string', required: true, description: 'Extension name.' },
        },
    },
    {
        name: 'aimeat_extension_get',
        description: 'Get one extension\'s full detail by name: status, version, author, required APIs, every action with input/output schemas, config, resource limits, federation, and instance support. Works for inactive extensions too (unlike aimeat_extension_list). Read this to learn an action\'s input shape before aimeat_extension_invoke. Pass include_source:true to get `manifest` (YAML) and `scripts` (file name to code, each action naming its file in `script`), which install the extension again as it is: change what you need, raise metadata.version, and pass both to aimeat_extension_install with update:true. When the scripts are longer than one answer, `source_complete` is false and `scripts_left_out` names the rest: read each with `script`, and go on from `next_offset` with `offset` until none is given. A secret is written as type: secret with no value, and the update keeps the stored one. Only the installing owner\'s own sessions holding ext:write may read the source, and anyone else is refused.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Get Extension', readOnlyHint: true },
        surfaces: ['appdev'],
        input: {
            name: { type: 'string', required: true, description: 'Extension name.' },
            include_source: { type: 'boolean', description: 'Also return the manifest and the installed scripts. Refused unless this extension was installed by your own owner and the session holds ext:write.' },
            script: { type: 'string', description: 'Return this one script in place of the detail, by its file name in `scripts` or `scripts_left_out`. Refused like include_source.', zod: z.string().min(1).max(INPUT_LIMITS.id) },
            offset: { type: 'number', description: 'With `script`: the character to start from, the `next_offset` of the part before (default 0).', zod: z.number().int().min(0) },
        },
    },
    {
        name: 'aimeat_iam_define',
        description: 'Design an app\'s in-app permission model and get the gate that enforces it. Validates a level schema (ordinal levels, lower = more power, each with app capability strings; a level 0 holding "*" is required) and a command manifest (each command names the capability it needs and a mutation tier read|write|irreversible). A level also holds every weaker level\'s capabilities. It changes no live state; it returns: `matrix`, per level the commands it may run and the ones a human should confirm; `extension`, only when app_id names an app as owner/name, an installable gate { name, manifest, scripts } with the actions check, commands and roles, which reads each caller\'s role from the app\'s member list on this node; and `apply`, setRoles/setLevels/setCommands payloads for the "admin" action of an aimeat-iam package install (aimeat_extension_invoke), which the generated gate does not need. To use the generated gate: install it with aimeat_extension_install { manifest: extension.manifest, scripts: extension.scripts, activate: true } (add update: true and the next version when regenerating over an installed gate), then in the app call AIMEAT.iam.init({ app: "<owner/file.html>", ext: extension.name }) from the aimeat-iam browser library. One model for both user kinds (a person and their agents).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Design App IAM', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        surfaces: ['appdev'],
        input: {
            app_id: { type: 'string', description: 'owner/name of the app the gate protects, e.g. alice/club (alice/club.html works too); with it the result includes the installable `extension`. A name without a slash only labels the schema and generates no extension.' },
            levels: { type: 'array', required: true, description: 'Level schema: array of { level (int, 0 = most power), key, label, capabilities: string[] }.', zod: z.array(z.object({
                level: z.number(), key: z.string().max(INPUT_LIMITS.id), label: z.string().max(INPUT_LIMITS.name), capabilities: z.array(z.string().max(INPUT_LIMITS.id)),
            })) },
            commands: { type: 'array', required: true, description: 'Command manifest: array of { id, description, capability, tier: read|write|irreversible }.', zod: z.array(z.object({
                id: z.string().max(INPUT_LIMITS.id), description: z.string().max(INPUT_LIMITS.description), capability: z.string().max(INPUT_LIMITS.id),
                tier: z.enum(['read', 'write', 'irreversible']),
            })) },
            default_role: { type: 'string', description: 'Level key that a signed-in caller who is not on the member list holds in the generated gate. Omit for a members-only app. A level holding "*" is refused.' },
            version: { type: 'string', description: 'Manifest version of the generated gate, x.y.z. Default 1.0.0; pass the next version when you regenerate an installed gate.' },
            author: { type: 'string', description: 'Manifest author of the generated gate. Default "generated".' },
            ext_name: { type: 'string', description: 'Extension name of the generated gate (lowercase letters, digits, hyphens). Default: a slug of app_id plus -iam.' },
        },
    },
    {
        name: 'aimeat_cortex_list',
        description: 'List installed cortex extensions (browser-side UI/IIFE bundles) with name, version, status, visibility, namespace, tags, and author. Cortex code runs in the browser (not server-side like a regular extension), so it cannot be invoked here — manage its lifecycle with aimeat_cortex_activate / _deactivate / _delete. Install with aimeat_cortex_install. Give `name` to read one cortex in full (its components, versions and what its activation created), and add include_source: true to get its manifest and lib files, which is what you edit before replacing it with aimeat_cortex_install update: true; the source belongs to the owner who installed it, and reading it needs the cortex:write permission.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List Cortex Extensions', readOnlyHint: true },
        // The words GET /v1/cortex asks (secaudit 2026-10 follow-up, A4).
        scope: 'catalogue:read',
        surfaces: ['appdev'],
        input: {
            name: { type: 'string', description: 'One cortex, in full, instead of the list.' },
            include_source: { type: 'boolean', description: 'With name: also its manifest and lib files, for editing. Your own cortex only; needs cortex:write.' },
            // As GET /v1/cortex reads them on catalogue:read (unit 3b). Filters over what the caller
            // may see; neither widens it.
            namespace: { type: 'string', description: 'List only the cortexes of this namespace.', zod: z.string().max(INPUT_LIMITS.name) },
            visibility: { type: 'string', description: 'List only the cortexes at this visibility (public, private, ...), among those you may see.', zod: z.string().max(INPUT_LIMITS.name) },
        },
    },
    {
        name: 'aimeat_cortex_install',
        description: 'Install a cortex extension (browser-side IIFE that reads ext data and user data and renders rich UI), or redeploy one you installed. Two modes. UPLOAD MODE: call with no manifest to get an upload_url, then PUT a ZIP containing manifest.yaml at root and lib files in libs/. INLINE MODE: provide the manifest YAML string plus a libs map directly. Activate a new one afterwards with aimeat_cortex_activate. A THIRD-PARTY LIBRARY FOR THE NODE (operator only): a manifest with spec.shelf: node, and spec.license, spec.copyright and spec.source for its licence, puts the cortex among the libraries of the node itself (GET /v1/library-packs, scope node, added true); a lib component with asset: true is a file beside the entry script (.js, .mjs, .css, .json or .wasm), and a .wasm is base64 text in libs, or the file as it is in the ZIP. REDEPLOYING: pass update:true with the inline manifest and libs to replace your installed cortex of that metadata.name in place, with no delete: it stays served for the whole call, an active one is taken down and activated again from the new manifest (its old actions, boards, schema locks and prompts go, its seed data stays), and identical bytes answer "unchanged". Without update:true an inline install of a name you already have is refused; a name another account holds is stored as <account>/<name>, and the answer says so. A ZIP upload that has the name of a cortex you installed replaces it the same way, without update:true. Do not delete a live cortex to reinstall it, because every app loading its lib breaks until the new one is active. The answer names each lib\'s address in lib_urls; that is the exact script src an app loads. When the node asks the owner before making something public, a new cortex whose manifest sets metadata.visibility public is installed private and the answer has publish_request: tell the owner what waits and give them its approve_url.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Install Cortex', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // Cortex management (POST/PUT/DELETE /v1/cortex* → cortex:write; PUT is the idempotent upsert)
        // List/get are NOT gated (mirrors REST: GET /v1/cortex is just requireAuth).
        scope: 'cortex:write',
        surfaces: ['appdev'],
        input: {
            manifest: { type: 'string', description: 'Cortex manifest in YAML format. Omit to get an upload_url for a ZIP bundle. Use @file:path with the CLI fallback.' },
            libs: { type: 'object', description: 'Map of filename to JavaScript source code for lib files. Omit for upload mode.', zod: z.record(z.string(), documentText()) },
            update: { type: 'boolean', description: 'Replace your installed cortex of the manifest\'s metadata.name in place (inline mode). Without it an inline install of an existing name is refused; a ZIP upload replaces a cortex you installed either way.' },
        },
    },
    {
        name: 'aimeat_cortex_activate',
        description: 'Activate an installed cortex extension by name so its components become available to browser apps and its capabilities are aggregated. Idempotent — returns success if already active. Cortex installs inactive; call this after aimeat_cortex_install. Its seed data, prompts and ontologies are public records and its actions are listed to everybody, also when the cortex itself is private (the default), so put nothing personal in them. The operator can turn on cortex.private_parts: a private cortex then keeps them for your owner\'s account alone, and one whose seed data the visitors of an app read needs metadata.visibility: public in its manifest. Reverse with aimeat_cortex_deactivate.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Activate Cortex', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'cortex:write',
        surfaces: ['appdev'],
        input: { name: { type: 'string', required: true, description: 'Cortex name.' } },
    },
    {
        name: 'aimeat_cortex_deactivate',
        description: 'Deactivate an active cortex extension by name, setting it inactive so its components are no longer served to apps (it stays installed). Its actions leave the catalogue and its schema locks, boards, prompts and ontologies are removed, also when another principal of the person (the person, an agent or an app of theirs) activated it. Its seed data and lib files stay. Idempotent — returns success if already inactive. Re-enable with aimeat_cortex_activate, or remove with aimeat_cortex_delete.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Deactivate Cortex', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'cortex:write',
        surfaces: ['appdev'],
        input: { name: { type: 'string', required: true, description: 'Cortex name.' } },
    },
    {
        name: 'aimeat_cortex_delete',
        description: 'Uninstall a cortex extension by name. An active one is deactivated first, so its actions, boards, schema locks, prompts and ontologies go; then its seed data, stored lib files and kept versions go with it. Irreversible. While published apps load the cortex (by name or pinned to a version) the call is refused with CORTEX_IN_USE, naming the apps you may see and counting the rest; pass force: true to delete anyway. To merely pause it, use aimeat_cortex_deactivate instead.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Cortex', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'cortex:write',
        surfaces: ['appdev'],
        input: {
            name: { type: 'string', required: true, description: 'Cortex name.' },
            force: { type: 'boolean', description: 'Delete even while published apps load the cortex. Those apps stop loading it.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
