/**
 * @file src/tool-dispatch/tool-call-defs-packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The component-package tools for the shell / local-call dispatch: /v1/packages, its
 *   group ids and its version history.
 *
 *   WHY THIS IS A SEPARATE FILE AND A SEPARATE NAME. These handlers used to be called aimeat_app_*,
 *   on this door only, while the same names on the node's MCP meant the single-file web apps at
 *   /v1/apps. Measured on production the day it was found: 50 apps, 4 packages, three of the four
 *   being ::system examples. So an agent on this door could not reach one real app — told to list
 *   apps it got four system examples, told to publish an app it created a package with no app
 *   address. The split even ran through a single flow: aimeat_app_get read a package while
 *   aimeat_app_draft_write wrote an app.
 *
 *   Packages are a real capability and they keep it, under the name that describes them.
 * @structure packageTools[] -- the shell handler table, registered by tool-call.ts
 * @usage import { packageTools } from './tool-call-defs-packages.js';
 * @version-history
 *   2027-01-02 -- aimeat_package_entitlements forwards updates_until null, updates that run on.
 *   2026-12-26 -- aimeat_package_status_set says who puts a withdrawn version back (security review portion 63, U4-3).
 *   2026-12-12 -- aimeat_package_buy catalogue_buy and catalogue_renew forward auto_renew; catalogue_auto_renew over
 *     POST /v1/package-catalogue/auto-renew.
 *   2026-12-11 -- aimeat_package_buy catalogue_buy, catalogue_renew and catalogue_complete over POST
 *     /v1/package-catalogue/buy and /buy/complete (app catalogue B5).
 *   2026-12-06 -- `set_id` says it goes with remove or clear_examples, as the handler reads it.
 *   2026-12-05 -- aimeat_package_instance_set forwards `set_id`, `remove` and `dry_run`: DELETE /v1/set-installs/:setId or DELETE /v1/instances/:id.
 *   2026-12-05 -- aimeat_package_install forwards `dependency_instances` and `new_install_name`, aimeat_package_update `dependency_instances`.
 *   2026-12-04 -- aimeat_package_distribution: AIMEAT groups over /v1/package-distribution/groups.
 *   2026-12-03 — aimeat_package_pull forwards `repository`; aimeat_package_repository without node_id reads
 *     GET /v1/package-catalogue, one package with group_id (the app catalogue).
 *   2026-11-28 -- aimeat_package_entitlements: action rebind posts node.public_key and node.url to
 *     /v1/package-entitlements/:nodeId/rebind; group_id is asked by the other actions only (secaudit2026nov26).
 *   2026-11-13 -- aimeat_package_list forwards category (unit 3b).
 *   v1.16.0 -- 2026-10-31 -- aimeat_package_price_set (PUT /v1/packages/:groupId/price) and
 *     aimeat_package_sales (GET .../sales, POST .../sales/:order/refund); aimeat_package_buy without
 *     `repository` reads GET /v1/packages/:groupId and opens a `package-account` checkout, and action
 *     purchases reads GET /v1/package-purchases; aimeat_package_list forwards `for_sale`.
 *   v1.15.0 -- 2026-10-17 -- aimeat_package_publish and _compose take visibility members and organism:<id>;
 *     the route validates it (plan doc-mvcn6c7e4e5q, V3.7).
 *   v1.14.0 -- 2026-10-04 -- aimeat_package_install forwards `grant_apps`.
 *   v1.13.0 -- 2026-10-02 -- aimeat_package_withdraw (POST /v1/packages/:groupId/versions/:version/withdraw).
 *   v1.12.0 -- 2026-10-02 -- aimeat_package_compose_set (POST /v1/packages/compose-set); aimeat_package_install
 *     forwards `organism_names` (package sale design, phase 4).
 *   v1.11.0 -- 2026-10-02 -- aimeat_package_offer (GET, PUT /v1/packages/:groupId/offer) and aimeat_package_buy
 *     (/v1/package-sales/offer, POST /v1/commerce/checkout-sessions, /v1/package-sales/subscriptions).
 *   v1.10.0 -- 2026-10-01 -- aimeat_package_compose forwards `outcome` and `prompts`.
 *   v1.9.0 -- 2026-09-30 -- aimeat_package_compose forwards `include_skills`.
 *   v1.8.0 -- 2026-09-29 -- aimeat_package_sellers (GET, PUT, DELETE /v1/package-sellers).
 *   v1.7.0 -- 2026-09-28 -- aimeat_package_config_needs (GET /v1/packages/:groupId/config-needs).
 *   v1.6.0 -- 2026-09-28 -- aimeat_package_entitlements forwards `node` (packages-only peer registered with a grant).
 *   v1.5.0 -- 2026-09-28 -- aimeat_package_instance_set, aimeat_package_check_updates,
 *     aimeat_package_repository and aimeat_package_entitlements (the package repository).
 *   v1.4.1 -- 2026-09-28 -- aimeat_package_install sends `config`.
 *   v1.4.0 -- 2026-09-28 -- aimeat_package_install sends `mode`; aimeat_package_instances and
 *     aimeat_package_fork over GET /v1/instances and POST /v1/instances/:id/fork.
 *   v1.3.0 -- 2026-09-25 -- aimeat_package_install_requests: list, read, approve or decline the
 *     owner's package install requests.
 *   v1.2.0 -- 2026-09-05 -- aimeat_package_status_set, the act that makes a package installable at
 *     all; and aimeat_package_list sending the parameter names the route reads (it sent ?q= against
 *     a route that reads ?search=, so every filtered list came back unfiltered and said nothing).
 *   v1.1.0 -- 2026-08-23 -- aimeat_package_install, and aimeat_package_publish sending what the
 *     route reads. Publish posted {name, description, content}; POST /v1/packages requires a
 *     `components` array and never reads `content`, so it was answered 400 every time.
 *   v1.0.0 -- 2026-08-16 -- Split out of tool-call-defs-apps.ts when the app tools were pointed back
 *     at apps. Pure extraction: the handlers are unchanged, only their names and their home.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { PACKAGE_CONFIG_PARAM, GRANT_APPS_PARAM, DEPENDENCY_INSTANCES_PARAM } from '../tool-catalog/definitions/packages.js';
import {
    inputError, query, requiredString, optionalString, editedTexts, optionalBoolean, optionalArray, optionalRecord, requiredArray,
} from './tool-call-helpers.js';

export const packageTools: ConnectCliToolDefinition[] = [
    {
        // The search parameter was named `query` here and sent as `?q=`, while GET /v1/packages reads
        // `?search=`. So a filtered list returned the unfiltered one, with no error: the tool
        // succeeded having done less than it was asked. Both halves are the route's own names now.
        name: 'aimeat_package_list',
        description: 'List component packages on this node. NOT apps — see aimeat_app_list for the single-file web apps.',
        input: {
            search: { type: 'string', description: 'Search over name, description and tags.' },
            author: { type: 'string', description: 'Only this author\'s packages. Your own name also shows your private ones.' },
            status: { type: 'string', enum: ['draft', 'published', 'archived'], description: 'Defaults to published.' },
            for_sale: { type: 'boolean', description: 'true: only the packages their authors sell to accounts of this node, each with its price.' },
        },
        handler: ({ client }, input) => client.get(`/v1/packages${query({
            search: optionalString(input, 'search'),
            author: optionalString(input, 'author'),
            status: optionalString(input, 'status'),
            for_sale: optionalBoolean(input, 'for_sale') === true ? 'true' : undefined,
            category: optionalString(input, 'category'),
        })}`),
    },
    {
        name: 'aimeat_package_get',
        description: 'Get one component package by its group id.',
        input: { group_id: { type: 'string', required: true, description: 'Package group identifier.' } },
        handler: ({ client }, input) => client.get(`/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}`),
    },
    {
        name: 'aimeat_package_versions',
        description: 'List one component package\'s version history.',
        input: { group_id: { type: 'string', required: true, description: 'Package group identifier.' } },
        handler: ({ client }, input) => client.get(`/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}/versions`),
    },
    {
        name: 'aimeat_package_delete',
        description: 'Archive one version of a component package.',
        input: {
            group_id: { type: 'string', required: true, description: 'Package group identifier.' },
            version: { type: 'string', required: true, description: 'Version to archive.' },
        },
        handler: ({ client }, input) => client.delete(`/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}/versions/${encodeURIComponent(requiredString(input, 'version'))}`),
    },
    {
        // POST /v1/packages takes a `components` ARRAY and reads no `content` field. This handler
        // sent {name, description, content} from the day it was extracted, so every call it
        // published was answered 400 INVALID_INPUT and the tool could not succeed once.
        name: 'aimeat_package_publish',
        description: 'Publish a component package: one or more components (app, extension, cortex, translation) that install together.',
        input: {
            name: { type: 'string', required: true, description: 'Package name. With your owner name it forms the group id.' },
            description: { type: 'string', description: 'What the package is for.' },
            category: { type: 'string', description: 'Category for the package gallery.' },
            tags: { type: 'array', description: 'Tags for search.' },
            visibility: { type: 'string', description: 'Who may install it: private, members (every account of this node), organism:<id> (the members of one organism you are in) or public. Defaults to private.' },
            components: {
                type: 'array', required: true,
                description: 'The components, each { id, type: "app"|"extension"|"cortex"|"translation", label?, content, dependencies? }. At least one.',
            },
            manifest: { type: 'object', description: 'Package manifest: object types, schedules, the workspace it provisions.' },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = {
                name: requiredString(input, 'name'),
                components: requiredArray(input, 'components'),
            };
            const description = optionalString(input, 'description');
            if (description !== undefined) body.description = description;
            const category = optionalString(input, 'category');
            if (category !== undefined) body.category = category;
            const tags = optionalArray(input, 'tags');
            if (tags !== undefined) body.tags = tags;
            const visibility = optionalString(input, 'visibility');
            if (visibility !== undefined) body.visibility = visibility;
            const manifest = optionalRecord(input, 'manifest');
            if (manifest !== undefined) body.manifest = manifest;
            return client.post('/v1/packages', body);
        },
    },
    {
        // Composing reads the dependency map the node already keeps, so a caller names apps rather
        // than pasting every component's source and getting the dependency order right by hand.
        name: 'aimeat_package_compose',
        description: 'Make a package out of apps you already published, with the cortexes they load. Names what the installing node must supply itself.',
        input: {
            name: { type: 'string', required: true, description: 'Package name. With your owner name it forms the group id.' },
            apps: { type: 'array', required: true, description: 'Filenames of your own apps. At least one.' },
            description: { type: 'string', description: 'What the package is for.' },
            category: { type: 'string', description: 'Category for the package gallery.' },
            tags: { type: 'array', description: 'Tags for search.' },
            visibility: { type: 'string', description: 'Who may install it: private, members (every account of this node), organism:<id> (the members of one organism you are in) or public. Defaults to private.' },
            status: { type: 'string', enum: ['draft', 'published', 'archived'], description: 'Defaults to published.' },
            include_cortex: { type: 'boolean', description: 'Package the cortexes you installed yourself. Default true.' },
            include_skills: { type: 'boolean', description: 'Package your own skills bound to these apps. Default true.' },
            allow_expectations: { type: 'boolean', description: 'Compose even when an app calls an extension the package cannot contain.' },
            outcome: { type: 'string', description: 'What the package gives a person, in one sentence (the head of its sheet).' },
            prompts: { type: 'array', description: 'Up to three things a person can ask their AI once it is installed.' },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = {
                name: requiredString(input, 'name'),
                apps: requiredArray(input, 'apps'),
            };
            const description = optionalString(input, 'description');
            if (description !== undefined) body.description = description;
            const category = optionalString(input, 'category');
            if (category !== undefined) body.category = category;
            const tags = optionalArray(input, 'tags');
            if (tags !== undefined) body.tags = tags;
            const visibility = optionalString(input, 'visibility');
            if (visibility !== undefined) body.visibility = visibility;
            const status = optionalString(input, 'status');
            if (status !== undefined) body.status = status;
            const includeCortex = optionalBoolean(input, 'include_cortex');
            if (includeCortex !== undefined) body.include_cortex = includeCortex;
            const includeSkills = optionalBoolean(input, 'include_skills');
            if (includeSkills !== undefined) body.include_skills = includeSkills;
            const allowExpectations = optionalBoolean(input, 'allow_expectations');
            if (allowExpectations !== undefined) body.allow_expectations = allowExpectations;
            const outcome = optionalString(input, 'outcome');
            if (outcome !== undefined) body.outcome = outcome;
            const prompts = optionalArray(input, 'prompts');
            if (prompts !== undefined) body.prompts = prompts;
            return client.post('/v1/packages/compose', body);
        },
    },
    {
        // Taking a bad version back, with the reason every owner of it reads.
        name: 'aimeat_package_withdraw',
        handler: ({ client }, input) => client.post(
            `/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}/versions/${encodeURIComponent(requiredString(input, 'version'))}/withdraw`,
            { reason: requiredString(input, 'reason') }),
    },
    {
        // A set to sell: every field forwarded under its REST name (POST /v1/packages/compose-set).
        name: 'aimeat_package_compose_set',
        handler: ({ client }, input) => {
            const body: JsonObject = { name: requiredString(input, 'name'), apps: requiredArray(input, 'apps') };
            for (const k of ['title', 'organism', 'defaults', 'description', 'category', 'tags', 'visibility', 'include_cortex', 'include_skills', 'allow_expectations', 'outcome', 'prompts', 'dry_run']) {
                if (input[k] !== undefined) body[k] = input[k] as JsonObject[string];
            }
            return client.post('/v1/packages/compose-set', body);
        },
    },
    {
        // A package is created private, and until this handler existed the only way to make one
        // installable was a PATCH that no MCP or CLI surface carried. So publish could succeed and
        // leave a package its own author could neither see nor install.
        name: 'aimeat_package_status_set',
        description: 'Move one package version between draft, published, beta and archived. Only the author may; a version an operator withdrew goes back only by an operator, to the status it had. A beta version goes only to beta-channel customer nodes.',
        input: {
            group_id: { type: 'string', required: true, description: 'Package group identifier.' },
            version: { type: 'string', description: 'Which version. Defaults to the newest one.' },
            status: { type: 'string', required: true, enum: ['draft', 'published', 'beta', 'archived'], description: 'The status to set.' },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = { status: requiredString(input, 'status') };
            const version = optionalString(input, 'version');
            if (version !== undefined) body.version = version;
            return client.patch(`/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}/status`, body);
        },
    },
    {
        // Bringing a package in from another node. All five parameters have to reach this door or
        // withDeclaredInputOnly drops them and the call succeeds having done less than it was asked.
        name: 'aimeat_package_pull',
        description: 'Bring a package published on another node onto this one, verifying that node\'s signature and every component digest before anything is written.',
        input: {
            group_id: { type: 'string', required: true, description: 'The package on the other node, e.g. "signage::alice".' },
            node_id: { type: 'string', description: 'A peer this node knows. Its address and key are read from the peer record.' },
            source_url: { type: 'string', description: 'A node that is not a peer. Operator only, and only with trust:"tofu".' },
            trust: { type: 'string', enum: ['tofu'], description: 'Accept and pin the key that node publishes. Needed only with source_url.' },
            version: { type: 'string', description: 'A specific version. Defaults to the latest one published there.' },
            repository: { type: 'boolean', description: 'true: pull from the package repository this node\'s settings name. Needs no node_id.' },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = { group_id: requiredString(input, 'group_id') };
            for (const key of ['node_id', 'source_url', 'trust', 'version']) {
                const value = optionalString(input, key);
                if (value !== undefined) body[key] = value;
            }
            if (input.repository !== undefined) body.repository = input.repository === true;
            return client.post('/v1/federation/packages/pull', body);
        },
    },
    {
        // Updating a whole installed package in one act, without touching what the owner edited.
        name: 'aimeat_package_update',
        description: 'Update a whole installed package to its latest version. Parts you have edited are left untouched and reported, never overwritten.',
        input: {
            instance_id: { type: 'string', required: true, description: 'The installed copy, from the instances list.' },
            dry_run: { type: 'boolean', description: 'Report what would change and change nothing.' },
            dependency_instances: { type: 'object', description: DEPENDENCY_INSTANCES_PARAM },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const dryRun = optionalBoolean(input, 'dry_run');
            if (dryRun !== undefined) body.dry_run = dryRun;
            const chosen = optionalRecord(input, 'dependency_instances');
            if (chosen !== undefined) body.dependency_instances = chosen;
            return client.post(`/v1/instances/${encodeURIComponent(requiredString(input, 'instance_id'))}/update`, body);
        },
    },
    {
        // Taking a package into use, as opposed to authoring one. A fleet daemon reaches the node
        // through this table, so without an entry here the tool exists on the other two doors and
        // not on the one an agent actually calls.
        name: 'aimeat_package_install',
        description: 'Install a component package as your own copy. Each component is registered under your identity. With mode "editable" (the default) it is yours to edit; with mode "managed" the package owns the code and layout and you change only the settings. A package that writes into your owner\'s memory, when you lack memory:write and memory:write-as-owner, becomes a request your owner approves.',
        input: {
            group_id: { type: 'string', required: true, description: 'Package group identifier, from aimeat_package_list.' },
            label: { type: 'string', description: 'What to call this copy, e.g. the company it is for.' },
            version: { type: 'string', description: 'A specific version. Defaults to the latest published one.' },
            dry_run: { type: 'boolean', description: 'Report what would be registered and register nothing.' },
            mode: { type: 'string', enum: ['managed', 'editable'], description: '"managed": the package owns the code and layout. "editable" (default): you may edit everything.' },
            config: { type: 'object', description: PACKAGE_CONFIG_PARAM },
            organism_names: { type: 'object', description: 'For a set: your own names for its organisms, { <organism key>: name }.' },
            grant_apps: { type: 'boolean', description: GRANT_APPS_PARAM },
            dependency_instances: { type: 'object', description: DEPENDENCY_INSTANCES_PARAM },
            new_install_name: { type: 'string', description: 'For a set: install it a second time, separately, under this name.' },
        },
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            const chosen = optionalRecord(input, 'dependency_instances');
            if (chosen !== undefined) body.dependency_instances = chosen;
            const newInstallName = optionalString(input, 'new_install_name');
            if (newInstallName !== undefined) body.new_install_name = newInstallName;
            const organismNames = optionalRecord(input, 'organism_names');
            if (organismNames !== undefined) body.organism_names = organismNames;
            if (typeof input.grant_apps === 'boolean') body.grant_apps = input.grant_apps;
            const label = optionalString(input, 'label');
            if (label !== undefined) body.label = label;
            const version = optionalString(input, 'version');
            if (version !== undefined) body.version = version;
            const dryRun = optionalBoolean(input, 'dry_run');
            if (dryRun !== undefined) body.dry_run = dryRun;
            const mode = optionalString(input, 'mode');
            if (mode !== undefined) body.mode = mode;
            const installConfig = optionalRecord(input, 'config');
            if (installConfig !== undefined) body.config = installConfig;
            return client.post(`/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}/install`, body);
        },
    },
    {
        // The installed copies, which update and fork both address by id.
        name: 'aimeat_package_instances',
        description: 'List your owner\'s installed package copies, with each one\'s instance_id, version and whether it is managed or editable.',
        input: {
            group_id: { type: 'string', description: 'Only the copies of this package.' },
            status: { type: 'string', enum: ['installed', 'paused', 'removed'], description: 'Only copies in this state.' },
        },
        handler: ({ client }, input) => client.get(`/v1/instances${query({
            packageGroupId: optionalString(input, 'group_id'),
            status: optionalString(input, 'status'),
        })}`),
    },
    {
        name: 'aimeat_package_instance_set',
        description: 'Change one installed package copy (its label, and whether the daily update check updates it by itself), or remove it: remove: true with instance_id removes one installed package, with set_id a set install that brought a shared place and a workspace (dry_run: true answers what would go and what would stay).',
        input: {
            instance_id: { type: 'string', description: 'The installed copy, from aimeat_package_instances. Give this or set_id.' },
            set_id: { type: 'string', description: 'A set install, from `sets` in aimeat_package_instances. With remove or clear_examples.' },
            remove: { type: 'boolean', description: 'true: remove the install named by instance_id or set_id.' },
            clear_examples: { type: 'boolean', description: 'With set_id: take away every row that is still one of the package\'s example rows, and no other row.' },
            dry_run: { type: 'boolean', description: 'With set_id and remove: answer what the removal would take away and what would stay, and remove nothing.' },
            label: { type: 'string', description: 'A new name for this copy.' },
            auto_update: { type: 'boolean', description: 'true: the daily check updates this copy by itself. false: it tells your owner an update is ready.' },
        },
        handler: ({ client }, input) => {
            // Removal: the routes DELETE /v1/set-installs/:setId and DELETE /v1/instances/:id decide everything.
            const setId = optionalString(input, 'set_id');
            const remove = optionalBoolean(input, 'remove');
            const dryRun = optionalBoolean(input, 'dry_run');
            if (setId !== undefined) {
                if (optionalBoolean(input, 'clear_examples') === true && remove !== true) return client.post(`/v1/set-installs/${encodeURIComponent(setId)}/clear-examples`, {});
                if (remove !== true) throw inputError('With set_id, pass clear_examples: true or remove: true (run a removal with dry_run: true first).');
                return client.delete(`/v1/set-installs/${encodeURIComponent(setId)}${query({ dry_run: dryRun === true ? 'true' : undefined })}`);
            }
            if (remove === true) {
                if (dryRun === true) throw inputError('dry_run is for a set install (set_id).');
                return client.delete(`/v1/instances/${encodeURIComponent(requiredString(input, 'instance_id'))}?removeComponents=true`);
            }
            const body: JsonObject = {};
            const label = optionalString(input, 'label');
            if (label !== undefined) body.label = label;
            const auto = optionalBoolean(input, 'auto_update');
            if (auto !== undefined) body.auto_update = auto;
            return client.patch(`/v1/instances/${encodeURIComponent(requiredString(input, 'instance_id'))}`, body);
        },
    },
    {
        name: 'aimeat_package_check_updates',
        description: 'Check your owner\'s installed packages against the nodes they came from, now: pull newer versions, update the copies with auto_update on, and list the rest.',
        input: {},
        handler: ({ client }) => client.post('/v1/instances/check-updates', {}),
    },
    {
        name: 'aimeat_package_repository',
        description: 'List what a package repository offers: without node_id the catalogue of the repository this node\'s settings name, with node_id what that repository peer serves this node.',
        input: {
            node_id: { type: 'string', description: 'A repository peer of this node. Leave out for the repository this node\'s settings name.' },
            group_id: { type: 'string', description: 'Without node_id: one package of the catalogue, answered in full.' },
            fresh: { type: 'boolean', description: 'Without node_id: read the repository again instead of the copy kept for five minutes.' },
        },
        handler: ({ client }, input) => {
            const nodeId = optionalString(input, 'node_id');
            if (nodeId) return client.get(`/v1/federation/peers/${encodeURIComponent(nodeId)}/packages`);
            const q = new URLSearchParams();
            const groupId = optionalString(input, 'group_id');
            if (groupId) q.set('group_id', groupId);
            if (input.fresh === true) q.set('fresh', 'true');
            return client.get(`/v1/package-catalogue${q.size ? `?${q}` : ''}`);
        },
    },
    {
        name: 'aimeat_package_entitlements',
        description: 'On a package repository: list, grant or revoke which customer nodes a private package of yours is served to, and up to when; rebind binds a node\'s grants to its key.',
        input: {
            group_id: { type: 'string', description: 'For list, grant and revoke: your package group identifier.' },
            action: { type: 'string', required: true, enum: ['list', 'grant', 'revoke', 'rebind'], description: 'list the nodes, grant (or change) one, revoke one, or rebind one node\'s grants to its key.' },
            node_id: { type: 'string', description: 'For grant, revoke and rebind: the customer node.' },
            updates_until: { type: 'string', description: 'For grant: versions published after this ISO date-time are not served to the node. Null for updates that run on; left out, a grant that exists keeps its date.' },
            channel: { type: 'string', enum: ['stable', 'beta'], description: 'For grant: stable (published versions, the default) or beta (beta versions too).' },
            note: { type: 'string', description: 'For grant: why.' },
            node: { type: 'object', description: 'For grant: { url, public_key } of a node registered with the grant as a packages-only peer. For rebind: { public_key, url? }, the key to bind the node\'s grants to.' },
        },
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            if (action === 'rebind') {
                // node { public_key, url? } is the route's body { public_key, url? }.
                const node = (input.node ?? {}) as JsonObject;
                const rebind: JsonObject = { public_key: node.public_key ?? null };
                if (node.url !== undefined) rebind.url = node.url;
                return client.post(`/v1/package-entitlements/${encodeURIComponent(requiredString(input, 'node_id'))}/rebind`, rebind);
            }
            const base = `/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}/entitlements`;
            if (action === 'list') return client.get(base);
            const node = `${base}/${encodeURIComponent(requiredString(input, 'node_id'))}`;
            if (action === 'revoke') return client.delete(node);
            // null is a value here: updates that run on. Left out, the grant keeps its date.
            const body: JsonObject = editedTexts(input, ['updates_until']);
            const channel = optionalString(input, 'channel');
            if (channel !== undefined) body.channel = channel;
            if (input.node !== undefined) body.node = input.node as JsonObject;
            const note = optionalString(input, 'note');
            if (note !== undefined) body.note = note;
            return client.put(node, body);
        },
    },
    {
        name: 'aimeat_package_distribution',
        description: 'On a package repository: your AIMEAT groups, the lists of AIMEATs your private packages are distributed to: list, get, create, rename, delete; add or remove an AIMEAT; distribute a package to a group or stop it.',
        input: {
            action: { type: 'string', required: true, enum: ['list', 'get', 'create', 'rename', 'delete', 'add', 'remove', 'distribute', 'stop'], description: 'list groups, get one, create, rename or delete one, add or remove an AIMEAT, distribute a package to a group or stop it.' },
            group: { type: 'string', description: 'For every action but list and create: the group id.' },
            name: { type: 'string', description: 'For create and rename: the group\'s name.' },
            node_id: { type: 'string', description: 'For add and remove: the AIMEAT\'s node id.' },
            url: { type: 'string', description: 'For add: the address of an AIMEAT that is not a peer yet, with public_key.' },
            public_key: { type: 'string', description: 'For add: the public key its /.well-known/aimeat publishes, with url.' },
            package: { type: 'string', description: 'For distribute and stop: your package group id. For list: the groups this package is distributed to.' },
            updates_until: { type: 'string', description: 'For distribute: the end of updates (ISO date-time), or null for updates that continue.' },
            channel: { type: 'string', enum: ['stable', 'beta'], description: 'For distribute: stable (the default) or beta.' },
            all: { type: 'boolean', description: 'For list: every group on this node (an operator only).' },
        },
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            const base = '/v1/package-distribution/groups';
            if (action === 'list') {
                const q = new URLSearchParams();
                if (input.all === true) q.set('all', 'true');
                const pkg = optionalString(input, 'package');
                if (pkg) q.set('package', pkg);
                return client.get(`${base}${q.size ? `?${q}` : ''}`);
            }
            if (action === 'create') return client.post(base, { name: optionalString(input, 'name') ?? null });
            const one = `${base}/${encodeURIComponent(requiredString(input, 'group'))}`;
            if (action === 'get') return client.get(one);
            if (action === 'rename') return client.patch(one, { name: optionalString(input, 'name') ?? null });
            if (action === 'delete') return client.delete(one);
            if (action === 'add') {
                const body: JsonObject = { node_id: requiredString(input, 'node_id') };
                const url = optionalString(input, 'url');
                if (url !== undefined) body.url = url;
                const key = optionalString(input, 'public_key');
                if (key !== undefined) body.public_key = key;
                return client.post(`${one}/members`, body);
            }
            if (action === 'remove') return client.delete(`${one}/members/${encodeURIComponent(requiredString(input, 'node_id'))}`);
            const pkg = `${one}/packages/${encodeURIComponent(requiredString(input, 'package'))}`;
            if (action === 'stop') return client.delete(pkg);
            const body: JsonObject = {};
            if (input.updates_until !== undefined) body.updates_until = input.updates_until === null ? null : String(input.updates_until);
            const channel = optionalString(input, 'channel');
            if (channel !== undefined) body.channel = channel;
            return client.put(pkg, body);
        },
    },
    {
        name: 'aimeat_package_sellers',
        description: 'On a package repository: list, add or remove the nodes that sell your packages with signed requests, no token.',
        input: {
            action: { type: 'string', required: true, enum: ['list', 'add', 'remove'], description: 'list your sellers, add (or change) one, or remove one.' },
            node_id: { type: 'string', description: 'For add and remove: the seller node.' },
            node: { type: 'object', description: 'For add: { url, public_key } of a node this repository does not know yet.' },
            note: { type: 'string', description: 'For add: why.' },
        },
        handler: ({ client }, input) => {
            const action = requiredString(input, 'action');
            if (action === 'list') return client.get('/v1/package-sellers');
            const path = `/v1/package-sellers/${encodeURIComponent(requiredString(input, 'node_id'))}`;
            if (action === 'remove') return client.delete(path);
            const body: JsonObject = {};
            if (input.node !== undefined) body.node = input.node as JsonObject;
            const note = optionalString(input, 'note');
            if (note !== undefined) body.note = note;
            return client.put(path, body);
        },
    },
    {
        // The author's terms on a repository (GET, PUT /v1/packages/:groupId/offer).
        name: 'aimeat_package_offer',
        handler: ({ client }, input) => {
            const groupId = encodeURIComponent(requiredString(input, 'group_id'));
            if (requiredString(input, 'action') === 'get') return client.get(`/v1/packages/${groupId}/offer`);
            const body: JsonObject = {};
            if (input.terms !== undefined) body.terms = input.terms as JsonObject;
            const state = optionalString(input, 'state');
            if (state !== undefined) body.state = state;
            return client.put(`/v1/packages/${groupId}/offer`, body);
        },
    },
    {
        // A purchase on the node that sells: the offer read gives the currency the checkout is opened in.
        name: 'aimeat_package_buy',
        handler: async ({ client }, input) => {
            const action = requiredString(input, 'action');
            const repository = optionalString(input, 'repository') ?? '';
            const groupId = optionalString(input, 'group_id') ?? '';
            const nodeId = optionalString(input, 'node_id');
            if (action === 'subscriptions') return client.get('/v1/package-sales/subscriptions');
            // A Get apps package bought for this AIMEAT at its seller (routes/packages/catalogue.ts).
            if (action === 'catalogue_buy' || action === 'catalogue_renew') {
                const body: JsonObject = { group_id: groupId, act: action === 'catalogue_renew' ? 'renew' : 'buy' };
                if (optionalBoolean(input, 'auto_renew')) body.auto_renew = true;
                return client.post('/v1/package-catalogue/buy', body);
            }
            if (action === 'catalogue_auto_renew') {
                // The route refuses a missing auto_renew (400); nothing is decided here.
                const on = optionalBoolean(input, 'auto_renew');
                return client.post('/v1/package-catalogue/auto-renew', { group_id: groupId, ...(on !== undefined ? { auto_renew: on } : {}) });
            }
            if (action === 'catalogue_complete') {
                const body: JsonObject = { group_id: groupId, purchase: optionalString(input, 'purchase') ?? '' };
                const session = optionalString(input, 'stripe_session');
                if (session) body.stripe_session = session;
                if (optionalBoolean(input, 'test_money')) body.test_money = true;
                return client.post('/v1/package-catalogue/buy/complete', body);
            }
            // No repository: a package its author sells on this node (routes/package-account-sales.ts).
            if (action === 'purchases') return client.get('/v1/package-purchases');
            if (!repository && (action === 'offer' || action === 'checkout')) {
                // The node answers a missing or unknown group id (404); nothing is decided here.
                const listing = await client.get(`/v1/packages/${encodeURIComponent(groupId || '-')}`);
                if (action === 'offer' || listing.ok === false) return listing;
                const sale = ((listing.data ?? {}) as { sale?: { price?: { currency?: string } } }).sale;
                return client.post('/v1/commerce/checkout-sessions', {
                    ...(sale?.price?.currency ? { currency: sale.price.currency } : {}),
                    items: [{ kind: 'package-account', app: groupId }],
                });
            }
            if (action === 'auto_renew') {
                return client.put('/v1/package-sales/subscriptions/auto-renew', {
                    repository, group_id: groupId, node_id: nodeId ?? '', auto_renew: optionalBoolean(input, 'auto_renew') ?? false,
                });
            }
            const view = await client.get(`/v1/package-sales/offer?${new URLSearchParams({ repository, group_id: groupId }).toString()}`);
            if (action === 'offer' || view.ok === false) return view;
            const currency = ((view.data ?? {}) as { buy?: { currency?: string } }).buy?.currency;
            const lineInput: JsonObject = {};
            if (input.node !== undefined) lineInput.node = input.node as JsonObject;
            if (optionalBoolean(input, 'auto_renew')) lineInput.auto_renew = true;
            return client.post('/v1/commerce/checkout-sessions', {
                ...(currency ? { currency } : {}),
                items: [{ kind: 'package', agent: repository, app: groupId, offer_id: action === 'renew' ? `renew:${nodeId ?? ''}` : 'buy', input: lineInput }],
            });
        },
    },
    {
        // The author's price on their own package, sold to accounts of this node.
        name: 'aimeat_package_price_set',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            if (input.price !== undefined) body.price = input.price as JsonObject | null;
            const state = optionalString(input, 'state');
            if (state !== undefined) body.state = state;
            const preview = optionalArray(input, 'preview');
            if (preview !== undefined) body.preview = preview;
            return client.put(`/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}/price`, body);
        },
    },
    {
        // The author's sales of it, and a refund of one.
        name: 'aimeat_package_sales',
        handler: ({ client }, input) => {
            const groupId = encodeURIComponent(requiredString(input, 'group_id'));
            if (requiredString(input, 'action') === 'refund') {
                return client.post(`/v1/packages/${groupId}/sales/${encodeURIComponent(requiredString(input, 'order'))}/refund`, {});
            }
            return client.get(`/v1/packages/${groupId}/sales`);
        },
    },
    {
        name: 'aimeat_package_config_needs',
        description: 'The settings a package or install bundle of yours needs the customer to give: the questions a shop asks before payment.',
        input: {
            group_id: { type: 'string', required: true, description: 'The package or install bundle group id.' },
        },
        handler: ({ client }, input) =>
            client.get(`/v1/packages/${encodeURIComponent(requiredString(input, 'group_id'))}/config-needs`),
    },
    {
        // Releasing a managed install: it becomes editable in place and its updates stop.
        name: 'aimeat_package_fork',
        description: 'Fork a managed package install: it becomes your own editable copy in place, keeping every address and record, and receives no further updates from its package.',
        input: {
            instance_id: { type: 'string', required: true, description: 'The managed copy, from aimeat_package_instances.' },
        },
        handler: ({ client }, input) =>
            client.post(`/v1/instances/${encodeURIComponent(requiredString(input, 'instance_id'))}/fork`, {}),
    },
    {
        // An install that needed words its caller lacked became a request. A fleet daemon's agent
        // reads and answers one here, on the node's own rule: never its own, and only with the words.
        name: 'aimeat_package_install_requests',
        description: 'List your owner\'s package install requests, read one, or approve or decline one you did not file yourself.',
        input: {
            request_id: { type: 'string', description: 'One request. Omit to list them all.' },
            decision: { type: 'string', enum: ['approve', 'decline'], description: 'Decide the request named by request_id.' },
        },
        handler: ({ client }, input) => {
            const decision = optionalString(input, 'decision');
            const requestId = optionalString(input, 'request_id');
            if (decision !== undefined) {
                // The node checks the word; the one thing checked here is that there is a request to send it to.
                return client.post(`/v1/package-install-requests/${encodeURIComponent(requiredString(input, 'request_id'))}/decision`, { decision });
            }
            if (requestId !== undefined) return client.get(`/v1/package-install-requests/${encodeURIComponent(requestId)}`);
            return client.get('/v1/package-install-requests');
        },
    },
];
