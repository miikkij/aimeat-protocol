/**
 * @file tool-catalog/definitions/packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog entries for the component-package tools (/v1/packages).
 *
 *   These are NOT the single-file web apps. Until 2026-08-16 the aimeat_app_* tools on both
 *   connector doors pointed at /v1/packages while the same names on the node's MCP meant /v1/apps,
 *   so an agent on a fleet daemon could not reach a single real app: told to list apps it got four
 *   ::system example packages, told to publish an app it created a package with no app address.
 *   Measured on production that day: 50 apps, 4 packages.
 * @structure packagesTools[] -- catalog entries, folded into definitions.ts
 * @usage import { packagesTools } from './packages.js';
 * @version-history
 *   2027-01-02 -- aimeat_package_entitlements: updates_until null runs on, and left out keeps the grant's date.
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-27 — aimeat_package_instance_set says that an app's data map goes with a removal.
 *   2026-12-27 — aimeat_package_buy says what it still does while packages are turned off (security review portion U8).
 *   2026-12-26 — aimeat_package_status_set and aimeat_package_withdraw say who puts a withdrawn version back
 *     (security review portion 63, decision U4-3).
 *   2026-12-26 — aimeat_package_config_needs and aimeat_package_pull are `always`: the questions are the
 *     package author's, and a pulled package's author is an account of the other node.
 *   2026-12-25 — aimeat_package_instances drops scopeEnforcedFrom: packages:read applies.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-17 — aimeat_package_install names an AI function among the parts that are code (security review portion 28, F-4e2821abe0).
 *   2026-12-20 — aimeat_package_repository names the languages of each package's own screens.
 *   2026-12-14 — aimeat_package_install names approve_url in its awaiting_owner answer (third walk, 14.12).
 *   2026-12-12 — aimeat_package_buy: catalogue_buy and catalogue_renew take auto_renew; catalogue_auto_renew stops
 *     the automatic renewal of a Get apps package or turns it on again.
 *   2026-12-11 — aimeat_package_buy takes catalogue_buy, catalogue_renew and catalogue_complete (and
 *     `purchase`, `stripe_session`, `test_money`): a Get apps package bought for this AIMEAT at its seller (app catalogue B5).
 *   2026-12-11 — aimeat_package_repository names catalog.guide, the steps to take a package into use,
 *     which the agent walks its owner through after an install.
 *   2026-12-07 — aimeat_package_install says what a plan place with `joins` means.
 *   2026-12-06 — `set_id` of aimeat_package_instance_set says it goes with remove or clear_examples.
 *   2026-12-05 — aimeat_package_instances describes `sets`; aimeat_package_instance_set takes `set_id`,
 *     `remove` and `dry_run` and is marked destructive; aimeat_package_install names what a set that
 *     brings a shared place answers (`places`, `next_step`) and the skill aimeat-package-fill.
 *   2026-12-05 — aimeat_package_install and aimeat_package_update take `dependency_instances`, and
 *     aimeat_package_install takes `new_install_name` for a second, separate install of a set.
 *   2026-12-05 — aimeat_package_install names expects.packages and `dependencies` (install/package-dependencies.ts).
 *   2026-12-05 — aimeat_package_publish, _compose, _compose_set, _withdraw and _status_set ask
 *     packages:publish, which packages:write covers: a release key publishes and installs nothing.
 *   2026-12-04 — aimeat_package_distribution: AIMEAT groups, the lists of AIMEATs a private package is
 *     distributed to (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 *   2026-12-03 — aimeat_package_pull takes `repository`; aimeat_package_repository takes no node_id for
 *     the repository the node's settings name, with group_id and fresh (the app catalogue).
 *   2026-11-28 — aimeat_package_entitlements: action `rebind` takes `node` { public_key, url? } (url is
 *     optional in the schema; a grant still needs it), and group_id is asked only by list, grant and
 *     revoke; the description names the node key a grant is bound to (secaudit2026nov26).
 *   2026-11-25 — Every description ends with COMPONENT_PACKAGE_KIND (./package-kinds.ts): which of the
 *     three packages this is, and where the knowledge and data packages are.
 *   2026-11-20 — `apps` are app names without `.html`; file names work too (services/app-record/app-ref.ts).
 *   2026-11-13 — aimeat_package_list takes category, as GET /v1/packages does (unit 3b).
 *   2026-10-31 — aimeat_package_price_set and aimeat_package_sales (an author sells their own package to
 *     accounts of this node); aimeat_package_buy without `repository` buys such a package and takes
 *     action "purchases"; aimeat_package_list takes `for_sale`.
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-18 — aimeat_package_publish, _compose and _compose_set say what a publish request answers
 *     when the node asks the owner before making a package public (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 — aimeat_package_publish, _compose and _compose_set take the visibilities members and
 *     organism:<id> beside private and public (plan doc-mvcn6c7e4e5q, V3.7).
 *   2026-10-12 — aimeat_package_instances names packages:read, the word GET /v1/instances asks; enforced from 4.0.0.
 *   2026-10-12 — aimeat_package_versions, _delete and _publish declare connectorOnly: they are on both
 *     connector interfaces and not on the node MCP (V2_EXCLUDED), and they declared the node MCP.
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   v1.15.0 -- 2026-10-04 -- aimeat_package_install takes `grant_apps` (GRANT_APPS_PARAM).
 *   v1.14.0 -- 2026-10-02 -- aimeat_package_withdraw (package sale design, phase 5: T6).
 *   v1.13.0 -- 2026-10-02 -- aimeat_package_compose_set; aimeat_package_install installs a set and takes
 *     `organism_names` (package sale design, phase 4).
 *   v1.12.0 -- 2026-10-02 -- aimeat_package_offer and aimeat_package_buy (package sale design, phase 3).
 *   v1.11.0 -- 2026-10-02 -- aimeat_package_install names packages:install-code, and the dry run's
 *     `capabilities` and `source` (package sale design, phase 2).
 *   v1.10.0 -- 2026-09-30 -- aimeat_package_compose: `include_skills`, the composer's own skills bound to the apps.
 *   v1.9.0 -- 2026-09-29 -- aimeat_package_sellers: the nodes that sell your packages with no token.
 *   v1.9.0 -- 2026-10-01 -- aimeat_package_config_needs answers anyone for a public package;
 *     aimeat_package_get returns the "what you get" sheet; compose takes `outcome` and `prompts`.
 *   v1.8.0 -- 2026-09-28 -- aimeat_package_config_needs: the questions a shop asks before payment.
 *   v1.7.0 -- 2026-09-28 -- aimeat_package_entitlements: `node`, the packages-only peer registered with a grant.
 *   v1.6.0 -- 2026-09-28 -- aimeat_package_instance_set, aimeat_package_check_updates,
 *     aimeat_package_repository and aimeat_package_entitlements (the package repository).
 *   v1.5.1 -- 2026-09-28 -- aimeat_package_install takes `config` (PACKAGE_CONFIG_PARAM).
 *   v1.5.0 -- 2026-09-28 -- aimeat_package_install takes `mode` (managed | editable);
 *     aimeat_package_instances lists the installed copies and aimeat_package_fork releases a managed one.
 *   v1.4.0 -- 2026-09-25 -- aimeat_package_install_requests: list, read, approve or decline the
 *     owner's package install requests; install and update say that lacking the memory words makes
 *     a request instead of a refusal.
 *   v1.3.1 -- 2026-09-24 -- aimeat_package_install names the two memory words a package that seeds
 *     memory records costs an agent.
 *   v1.3.0 -- 2026-09-05 -- aimeat_package_status_set, because publishing was reachable on no
 *     surface at all; aimeat_package_list gains the parameters the route actually reads (its `query`
 *     was sent as ?q= and the route reads ?search=, so the filter was dropped in silence).
 *   v1.2.0 -- 2026-08-23 -- aimeat_package_install: taking a package into use was reachable over
 *     HTTP and nowhere else, so a conversation could name a package and not install it.
 *   v1.1.0 -- 2026-08-23 -- aimeat_package_publish declared {name, description, content} while
 *     POST /v1/packages requires a `components` array and never reads `content`, so every call the
 *     catalog described was answered 400 INVALID_INPUT. The entry now says what the route takes.
 *   v1.0.0 -- 2026-08-16 -- Split out when the app tools were pointed back at apps.
 */
import { z } from 'zod';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere, connectorOnly } from './types.js';
import { COMPONENT_PACKAGE_KIND } from './package-kinds.js';
import { INPUT_LIMITS, documentText } from '../../models/input-limits.js';

/** A package's visibility on every interface: the words, or organism:<id> (services/audience.ts parseAudience). */
const PACKAGE_VISIBILITY = z.string().regex(/^(private|members|public|organism:[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/).max(INPUT_LIMITS.id);
const PACKAGE_VISIBILITY_TEXT = 'private (you only), members (every account of this node), organism:<id> (the members of one organism you are in) or public.';

/** What `config` on aimeat_package_install is, on every interface. */
/** The `grant_apps` input of aimeat_package_install, shared by its three surfaces. */
export const GRANT_APPS_PARAM = 'Approve the package\'s apps now, for the permissions each one asks for, so they sign your owner in with no question (true), or let each app ask on its first visit (false). Left out: true for your owner\'s own package, false for someone else\'s. Run dry_run first: `capabilities.apps` lists what each app asks for and `app_approval` says what the install does when you leave this out, so tell your owner what the apps ask for and let them choose. An agent can approve an app only for permissions it holds itself; an app that asks for more asks your owner on its first visit.';

export const DEPENDENCY_INSTANCES_PARAM = 'Which of your owner\'s installed copies of a package this one names to use, { "<package group id>": "<instance id>" }. Needed only when your owner has more than one copy: the call then answers DEPENDENCY_CHOICE_NEEDED and names each copy by its install name and id, so ask your owner which one (for example which company it is for) and call again with it.';
export const PACKAGE_CONFIG_PARAM = 'Each part\'s config, keyed by component id: { "<component id>": { "<field>": value } }. An app part takes the fields its config schema declares; an extension part takes its config fields, and a secret field there is stored encrypted and never shown. Run with dry_run first: the answer lists every part\'s fields and which required ones are still empty, so you can ask your owner for them. A required field left empty refuses the install with CONFIG_REQUIRED naming it.';

export const packagesTools = [
    {
        name: 'aimeat_package_list',
        description: 'List component packages on this node, one entry per package at the version an install takes. These are NOT the single-file web apps — for those use aimeat_app_list.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        // Component packages (/v1/packages). A different thing from an app, and named so since
        // 2026-08-16 — these five were called aimeat_app_* on the connector doors while the node's MCP
        // used the same names for the web apps at /v1/apps.
        annotations: { title: 'List Packages', readOnlyHint: true },
        // On `agent`: Taking a shipped package into use, beside the company tools rather than with the
        // authoring ones on appdev. Installing is not building: it is the person's own agent
        // turning something this node ships into a copy they own, which is this surface's business.
        // Finding and reading one comes with it, because an agent that cannot list cannot name the
        // group id install requires, and publishing because a package is created private.
        // On `appdev`: Component packages — a different backend from the apps above, named so since 2026-08-16.
        // Four of them are registered on this node's /v1/mcp (mcp/packages.ts) and the v2 surface
        // must list exactly what is registered. Authoring by hand (publish) and pruning history
        // (versions, delete) stay on the connector doors; see V2_EXCLUDED for why.
        surfaces: ['appdev', 'agent'],
        input: {
            search: { type: 'string', description: 'Optional search over name, description and tags.' },
            author: { type: 'string', description: 'Only this author\'s packages. Your own name also shows your private ones.' },
            status: { type: 'string', enum: ['draft', 'published', 'archived'], description: 'Defaults to published.' },
            for_sale: { type: 'boolean', description: 'true: only the packages their authors sell to accounts of this node, each with its price and preview. Buy one with aimeat_package_buy.' },
            // As GET /v1/packages reads it (unit 3b).
            category: { type: 'string', description: 'Only the packages of this category.', zod: z.string().max(INPUT_LIMITS.name) },
        },
    },
    {
        name: 'aimeat_package_get',
        description: 'Get one component package by its group id.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Get Package', readOnlyHint: true },
        surfaces: ['appdev', 'agent'],
        input: { group_id: { type: 'string', required: true, description: 'Package group identifier.' } },
    },
    {
        name: 'aimeat_package_versions',
        description: "List one component package's version history." + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'named',
        visibility: connectorOnly,
        annotations: { title: 'List Package Versions', readOnlyHint: true },
        input: { group_id: { type: 'string', required: true, description: 'Package group identifier.' } },
    },
    {
        name: 'aimeat_package_delete',
        description: 'Archive one version of a component package.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: connectorOnly,
        annotations: { title: 'Delete Package Version', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'app:manage',
        input: {
            group_id: { type: 'string', required: true, description: 'Package group identifier.' },
            version: { type: 'string', required: true, description: 'Version to archive.' },
        },
    },
    {
        name: 'aimeat_package_publish',
        description: 'Publish a component package: one or more components (app, extension, cortex, translation) that install together. When the node asks the owner before making something public, a package asked public is created private and the answer contains publish_request, with the address to give the owner.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: connectorOnly,
        annotations: { title: 'Publish Package', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The words POST /v1/packages asks (secaudit 2026-10 follow-up, A4).
        scope: 'packages:publish',
        input: {
            name: { type: 'string', required: true, description: 'Package name. With the author it forms the group id, e.g. "company-brain::alice".' },
            description: { type: 'string', description: 'What the package is for.' },
            category: { type: 'string', description: 'Category for the package gallery.' },
            tags: { type: 'array', description: 'Tags for search.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            visibility: { type: 'string', description: `Who may install it: ${PACKAGE_VISIBILITY_TEXT} Defaults to private.`, zod: PACKAGE_VISIBILITY },
            components: {
                type: 'array', required: true,
                description: 'The components, each { id, type: "app"|"extension"|"cortex"|"translation", label?, content, dependencies? }. At least one.', zod: z.array(z.object({
      id: z.string().max(INPUT_LIMITS.id).describe('Component id, unique within the package'),
      type: z.string().max(INPUT_LIMITS.id).describe('app | extension | cortex | translation'),
      label: z.string().max(INPUT_LIMITS.name).optional().describe('Human-readable name'),
      content: documentText().optional().describe('The component source'),
      dependencies: z.array(z.string().max(INPUT_LIMITS.id)).optional().describe('Ids of components this one needs installed first'),
    })).min(1),
            },
            manifest: { type: 'object', description: 'Package manifest: object types, schedules, the workspace it provisions.' },
        },
    },
    {
        // Authoring a package by hand meant pasting every app's source, naming its cortexes and
        // getting the dependency order right, which is why the only packages on a node were the ones
        // it seeds itself. The node already knows what each app loads, so the caller names apps.
        name: 'aimeat_package_compose',
        description: 'Make a package out of apps you already published, with the cortexes they load and your own skills bound to them. Names what the installing node must supply itself. When the node asks the owner before making something public, a new package asked public is created private and the answer contains publish_request, with the address to give the owner.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Not idempotent: composing twice under one name is refused as a conflict, and composing under
        // another name makes a second package. It reads the owner's apps and writes nothing of theirs.
        annotations: { title: 'Compose Package From Apps', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'packages:publish',
        surfaces: ['appdev', 'agent'],
        input: {
            name: { type: 'string', required: true, description: 'Package name. With your owner name it forms the group id.' },
            apps: { type: 'array', required: true, description: 'Names of your own apps, e.g. ["shop", "admin"] (file names like "shop.html" work too). At least one.', zod: z.array(z.string().max(INPUT_LIMITS.id)).min(1) },
            description: { type: 'string', description: 'What the package is for.' },
            category: { type: 'string', description: 'Category for the package gallery.' },
            tags: { type: 'array', description: 'Tags for search.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            visibility: { type: 'string', description: `Who may install it: ${PACKAGE_VISIBILITY_TEXT} Defaults to private.`, zod: PACKAGE_VISIBILITY },
            status: { type: 'string', enum: ['draft', 'published', 'archived'], description: 'Defaults to published, so you can install it at once.' },
            include_cortex: { type: 'boolean', description: 'Package the cortexes you installed yourself. Default true. Node-shipped cortexes are never packaged.' },
            include_skills: { type: 'boolean', description: 'Package your own skills bound to these apps, so the installer\'s AI has their operating guides. Default true. Installing publishes each in the installer\'s skills, bound to their copy of the app, and never overwrites a skill of theirs.' },
            allow_expectations: { type: 'boolean', description: 'Compose even when an app calls an extension the package cannot include, recording it as a requirement instead.' },
            outcome: { type: 'string', description: 'What the package gives a person, in one sentence: the head of its "what you get" sheet. The description stands in when it is missing.' },
            prompts: { type: 'array', description: 'Up to three things a person can ask their AI once it is installed, in their words.', zod: z.array(z.string().max(INPUT_LIMITS.line)) },
        },
    },
    {
        name: 'aimeat_package_compose_set',
        description: 'Make a set to sell from apps you already published: one package per app (or its next version), and an install bundle that lists them, with the organism and workspaces the apps declare in their aimeat-workspace block (joined on the contract; one organism named after the set), the crews their aimeat-crews blocks contain, and your default config. Run dry_run first: it writes nothing and answers `questions` (what a buyer will be asked), `expects` (what the buyer\'s node must already have), `not_carried` (what stays behind), `capabilities` (what the parts can do), the `bundle`, and every `problem`. Without dry_run a set with any problem is refused and nothing is written. Composing again adds a version to each package and to the set. Then set its terms with aimeat_package_offer. When the node asks the owner before making something public, the new packages of a set asked public are created private and the answer contains publish_request (and publish_requests, one per package). The same as POST /v1/packages/compose-set.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Compose a Set to Sell', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'packages:publish',
        surfaces: ['appdev', 'agent'],
        input: {
            name: { type: 'string', required: true, description: 'The set\'s package name. With your owner name it forms the group id.' },
            apps: { type: 'array', required: true, description: 'Names of your own apps, e.g. ["shop", "backoffice"] (file names like "shop.html" work too).', zod: z.array(z.string().max(INPUT_LIMITS.id)).min(1) },
            title: { type: 'string', description: 'The name a buyer sees. Defaults to name.' },
            organism: { type: 'object', description: '{ key, name }: the organism the declared workspaces go into, its key in the set and its default name.', zod: z.object({ key: z.string().max(INPUT_LIMITS.id).optional(), name: z.string().max(INPUT_LIMITS.name).optional() }) },
            defaults: { type: 'object', description: 'The set\'s default config, { <app filename>: { <field>: value } }. A field given here is not asked of the buyer.', zod: z.record(z.string(), z.record(z.string(), z.unknown())) },
            description: { type: 'string', description: 'What the set is for.' },
            category: { type: 'string', description: 'Category for the package gallery.' },
            tags: { type: 'array', description: 'Tags for search.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            visibility: { type: 'string', description: `Who may install it: ${PACKAGE_VISIBILITY_TEXT} Defaults to private: a set is made to be sold.`, zod: PACKAGE_VISIBILITY },
            include_cortex: { type: 'boolean', description: 'Package the cortexes you installed yourself. Default true.' },
            include_skills: { type: 'boolean', description: 'Package your own skills bound to these apps. Default true.' },
            allow_expectations: { type: 'boolean', description: 'Compose even when an app calls an extension a package cannot include.' },
            outcome: { type: 'string', description: 'What the set gives a person, in one sentence.' },
            prompts: { type: 'array', description: 'Up to three things a person can ask their AI once it is installed.', zod: z.array(z.string().max(INPUT_LIMITS.line)) },
            dry_run: { type: 'boolean', description: 'Write nothing; answer what the set would be and every problem.' },
        },
    },
    {
        // Publishing was unreachable. A package is created private and, until this tool existed, the
        // only way to move it between draft, published and archived was PATCH
        // /v1/packages/{group}/versions/{version} — a door no MCP or CLI surface carried. So an agent
        // could author a package and then neither see it (the list and get doors read published) nor
        // install it (install refuses anything else).
        name: 'aimeat_package_status_set',
        description: 'Move one package version between draft, published, beta and archived. Only the author may. A version an operator withdrew goes back only by an operator, to the status it had. Only the author reads a draft. A beta version is served only to the customer nodes whose entitlement follows the beta channel (aimeat_package_entitlements).' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Not destructive: it changes who may reach a version, never its bytes, and archiving is
        // reversible by setting the status back.
        annotations: { title: 'Set Package Status', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // packages:publish (packages:write covers it). Its REST twins take app:write as well, the word
        // they asked before 2026-12-05; a tool names one set of words, all of which it asks.
        scope: 'packages:publish',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', required: true, description: 'Package group identifier.' },
            version: { type: 'string', description: 'Which version. Defaults to the latest one.' },
            status: { type: 'string', required: true, enum: ['draft', 'published', 'beta', 'archived'], description: 'The status to set.' },
        },
    },
    {
        name: 'aimeat_package_withdraw',
        description: 'Withdraw a bad version of your package, with a reason. Nothing serves it again: not an install, not a pull, not a repository\'s customers. Every installed copy of it is told once and its extensions are switched off; on another node that happens at that node\'s daily check. Apps and records stay as they are. What it did to the installed copies cannot be undone: publish a fixed version, which managed copies receive as an ordinary update. The package\'s author, or an operator, and a version an operator withdrew is put back only by an operator. The same as POST /v1/packages/:groupId/versions/:version/withdraw.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Withdraw a Package Version', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: 'packages:publish',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', required: true, description: 'Package group identifier.' },
            version: { type: 'string', required: true, description: 'The version to withdraw.' },
            reason: { type: 'string', required: true, description: 'Why, in 10 to 1000 characters: every owner who has the version reads it.' },
        },
    },
    {
        // Bringing a package in from another node. Idempotent on purpose, so the same call is both
        // "install that one from over there" and "bring me the newer one": a source that has nothing
        // newer answers applied:false rather than an error.
        name: 'aimeat_package_pull',
        description: 'Bring a package published on another node onto this one, verifying that node\'s signature and every component digest before anything is written.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        // openWorld: it reaches another node over the network, which is the one package tool that does.
        // Idempotent: a source with nothing newer answers applied:false rather than writing again.
        annotations: { title: 'Pull Package From Another Node', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', required: true, description: 'The package on the other node, e.g. "signage::alice".' },
            node_id: { type: 'string', description: 'A peer this node knows. Its address and key are read from the peer record.' },
            source_url: { type: 'string', description: 'A node that is not a peer. Operator only, and only with trust:"tofu".' },
            trust: { type: 'string', enum: ['tofu'], description: 'Accept and pin the key that node publishes. Needed only with source_url.' },
            version: { type: 'string', description: 'A specific version. Defaults to the latest one published there.' },
            repository: { type: 'boolean', description: 'true: pull from the package repository this node\'s settings name, the one aimeat_package_repository lists without node_id. Needs no node_id.' },
        },
    },
    {
        // Updating a whole installed package in one act. The per-component migration road still
        // exists and is what a component the owner EDITED goes through; this one moves everything
        // that can move safely and names the rest.
        name: 'aimeat_package_update',
        description: 'Update a whole installed package to its latest version. Parts you have edited are left untouched and reported, never overwritten. A new version that writes into your owner\'s memory, when you lack memory:write and memory:write-as-owner, becomes a request your owner approves (status awaiting_owner).' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Idempotent: run twice and the second call finds nothing left to update. Not destructive,
        // because a component the owner edited is refused rather than overwritten.
        annotations: { title: 'Update Installed Package', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            instance_id: { type: 'string', required: true, description: 'The installed copy, from the instances list.' },
            dry_run: { type: 'boolean', description: 'Report what would change and change nothing.' },
            dependency_instances: { type: 'object', description: DEPENDENCY_INSTANCES_PARAM, zod: z.record(z.string().max(INPUT_LIMITS.name), z.string().max(INPUT_LIMITS.name)) },
        },
    },
    {
        // Taking a package into use, as opposed to authoring one. It is the step a conversation
        // reaches for by name ("install the company brain"), and until 2026-08-23 it existed on the
        // HTTP route alone, so an agent could list a package and not install it.
        name: 'aimeat_package_install',
        description: 'Install a component package as your own copy. Each component is registered under your identity. With mode "editable" (the default) what you get is yours to edit; with mode "managed" the package owns the code and layout, an update replaces them, and you change only the settings (name, description, access code, listing, search visibility, legal texts) until you fork the install. A package that seeds memory records writes them into your owner\'s memory, which takes the memory:write and memory:write-as-owner permissions; without them the install becomes a request your owner approves (status awaiting_owner, with a request_id and approve_url: give your owner that address, where they approve it with one press), and nothing is installed until then. A package that contains code (an app, an extension, a cortex, a skill, an AI function) takes packages:install-code in the same way. Run dry_run first: it answers `capabilities` (what each part will be able to do) and `source` (who made it and where it came from), which is what you tell your owner before they approve. The package\'s apps: installing your owner\'s own package approves them, so they sign in with no question; for someone else\'s package, tell your owner what each app asks for (`capabilities.apps`) and pass `grant_apps` true to approve them now, or leave it out so each app asks on its first visit (`app_approval` in the dry run says which applies). A set (a package that contains an install bundle) installs all of it for your owner: each package of the set by these same rules, then its organisms and workspaces under your owner\'s names (`organism_names`), each app told where its workspace is; `config` is then { <package group id>: { <component id>: { <field>: value } } }. A set that makes organisms needs organism:write. If a package of the set waits for your owner, the set stops there, and installing it again continues and makes nothing twice. A set that brings a shared place: the dry run lists under `places` each place your owner will own, its workspaces, their spaces and how many example rows each gets, and nobody else is added to a place; a place with `joins` already exists, made by another package of your owner under the same key, and the install adds its workspaces there: tell your owner the name of that place; the install answers the same `places` as made, each with the address that opens it (open_path), and `next_step`. Example rows show what belongs in the workspace: after the install, load the skill aimeat-package-fill (aimeat_skill_get) and replace them with your owner\'s own details. A package that names other packages (its manifest\'s expects.packages) uses your owner\'s installed copy of each, so the packages of one product share one extension: the install installs a missing one first by these same rules, and the answer and the dry run list them in `dependencies`. With more than one copy the call answers DEPENDENCY_CHOICE_NEEDED with each copy\'s install name and id: ask your owner which one (which company it is for) and pass it in `dependency_instances`. A set installs its own copies; to install a set a second time for someone else, pass `new_install_name`. An install another one uses cannot be removed until that one is.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Not idempotent: each install mints a fresh instance with its own component names, so calling
        // it twice leaves two copies rather than one.
        annotations: { title: 'Install Package', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // Installing registers an app, a cortex, an extension and any @activate cron the manifest
        // declares, all under the owner's identity — a write with a long tail, and its own word on the
        // consent screen. Same scope POST /v1/packages/:groupId/install requires.
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', required: true, description: 'Package group identifier, from aimeat_package_list.' },
            label: { type: 'string', description: 'What to call this copy, e.g. the company it is for.' },
            version: { type: 'string', description: 'A specific version. Defaults to the latest published one.' },
            dry_run: { type: 'boolean', description: 'Report what would be registered and register nothing.' },
            mode: { type: 'string', enum: ['managed', 'editable'], description: '"managed": the package owns the code and layout. "editable" (default): you may edit everything.' },
            config: { type: 'object', description: PACKAGE_CONFIG_PARAM, zod: z.record(z.string(), z.record(z.string(), z.unknown())) },
            organism_names: { type: 'object', description: 'For a set: your own names for its organisms, { <organism key>: name }.', zod: z.record(z.string(), z.string().max(INPUT_LIMITS.name)) },
            grant_apps: { type: 'boolean', description: GRANT_APPS_PARAM },
            dependency_instances: { type: 'object', description: DEPENDENCY_INSTANCES_PARAM, zod: z.record(z.string().max(INPUT_LIMITS.name), z.string().max(INPUT_LIMITS.name)) },
            new_install_name: { type: 'string', description: 'For a set: install it a second time, separately, under this name (for example a second company): its apps, organisms and shared parts are its own. Left out, installing a set again continues or updates your owner\'s install of it.' },
        },
    },
    {
        // The installed copies, which update and fork both address by id.
        name: 'aimeat_package_instances',
        description: 'List your owner\'s installed package copies: each one\'s instance_id, package, version, whether it is managed (the package owns the code and layout) or editable, when it was forked, and the names its components were registered under. A package that brought a shared place and a workspace is listed under `sets`: its set_id, each place and workspace it made with the address that opens it (open_path, on this node), how many of its example rows are still examples (examples_left) and how many rows are your owner\'s own, `fill` (examples, partly, filled, empty or none), `next_step` (what to do now: usually the skill aimeat-package-fill, which replaces the examples with your owner\'s own details), and `removal` (what removing it would take away and what would stay).' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'List Installed Packages', readOnlyHint: true },
        // The word GET /v1/instances asks (auth/rest-scope-gate.ts). New on 2026-10-12, and
        // given once to every existing agent (services/scope/rest-scope-gates-migration.ts).
        scope: 'packages:read',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', description: 'Only the copies of this package.' },
            status: { type: 'string', enum: ['installed', 'paused', 'removed'], description: 'Only copies in this state.' },
        },
    },
    {
        name: 'aimeat_package_instance_set',
        description: 'Change your owner\'s choices about one installed package copy, or remove it. Choices: its label, and whether the daily update check updates it by itself (auto_update true) or tells your owner that an update is ready (false). Managed installs start with auto_update on, editable ones with it off. Remove: `remove: true` with instance_id removes one installed package with every part it registered (refused with PACKAGE_NEEDED while another install uses it); an app\'s data map goes with it, and the tool list with your owner\'s prices and the app\'s config stay. `remove: true` with set_id removes a set install, the kind that brought a shared place and a workspace: it takes away the packages of the set, the example rows that are still examples, a workspace that then holds nothing of your owner\'s and a shared place that then holds no workspace and nobody else. A row your owner wrote or changed, a document or record of theirs, a workspace they added and a place with other members stay, and the answer names each (`removal.kept`). `clear_examples: true` with set_id keeps the install and takes away only the example rows that are still examples. Run it with dry_run: true first and tell your owner what goes and what stays (`removal.summary`) before you remove; what stays is theirs alone and they delete it on the Shared places page. Deleting rows, a workspace or a place takes organism:write and memory:purge as well.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Destructive since 2026-12-05: `remove` deletes an install and what it brought.
        annotations: { title: 'Set or Remove an Installed Package', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            instance_id: { type: 'string', description: 'The installed copy, from aimeat_package_instances. Give this or set_id.' },
            set_id: { type: 'string', description: 'A set install, from `sets` in aimeat_package_instances: the kind that brought a shared place and a workspace. With remove or clear_examples.', zod: z.string().max(INPUT_LIMITS.name) },
            remove: { type: 'boolean', description: 'true: remove the install named by instance_id or set_id.' },
            clear_examples: { type: 'boolean', description: 'With set_id: take away every row that is still one of the package\'s example rows, and no other row. The last step after you wrote your owner\'s own rows (skill aimeat-package-fill). A row your owner wrote or changed is never touched. Answers how many went and how many are left.' },
            dry_run: { type: 'boolean', description: 'With set_id and remove: answer what the removal would take away and what would stay, and remove nothing.' },
            label: { type: 'string', description: 'A new name for this copy.' },
            auto_update: { type: 'boolean', description: 'true: the daily check updates this copy by itself. false: it tells your owner an update is ready.' },
        },
    },
    {
        // The daily core job, for this owner's installs and on demand.
        name: 'aimeat_package_check_updates',
        description: 'Check your owner\'s installed packages against the nodes they came from, now. A newer version is pulled; a copy with auto_update on is updated (parts your owner edited are left alone and reported), and the rest are listed as ready to update with aimeat_package_update. A source whose updates ended (the monthly fee ran out) is reported as updates_ended. The node also runs this daily.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        // openWorld: it reaches the nodes the packages came from. Not idempotent: it may pull and update.
        annotations: { title: 'Check Package Updates', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {},
    },
    {
        name: 'aimeat_package_repository',
        description: 'List what your owner can get (the Get apps view) or what a package repository offers. Without node_id: first this node\'s own packages of other accounts (source "here", with author, and account_sale with the price and owned for one sold to accounts here; install it directly with aimeat_package_install, or buy it with aimeat_package_buy), then the catalogue of the repository this node\'s settings name (source "repository"); a repository that is not set or does not answer is repository_error beside this node\'s packages. Each package has its name, summary, who it is for, the languages of its own screens (languages, BCP 47 tags; for a set, the ones all its packages share), what it needs, the packages it uses (uses), its price (null is free) and its state for your owner (installed, update available); give group_id for one package in full, with its presentation, screenshots, demo address and what each app stores, and catalog.guide, the steps to take it into use after the install: when you install for your owner, walk them through those steps. Take a repository one with aimeat_package_pull (group_id and repository: true), then install the local_group_id it answers with aimeat_package_install. With node_id: what that repository peer serves this node, public and the private ones this node is entitled to; take one with aimeat_package_pull (node_id and group_id).' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List Repository Packages', readOnlyHint: true, openWorldHint: true },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            node_id: { type: 'string', description: 'A repository peer of this node. Leave out for the repository this node\'s settings name.' },
            group_id: { type: 'string', description: 'Without node_id: one package of the catalogue, answered in full.' },
            fresh: { type: 'boolean', description: 'Without node_id: read the repository again instead of the copy kept for five minutes.' },
        },
    },
    {
        // The repository side. Phase 5 (purchase) will write these; until then the author grants them.
        name: 'aimeat_package_entitlements',
        description: 'On a package repository: list, grant or revoke which customer nodes a private package of yours is served to. A grant with updates_until serves the node every version published up to that instant and nothing newer (the monthly updates ended); without it the updates run on. The node must be a peer of this one, or be registered with the grant by giving `node` (its address and the public key its /.well-known/aimeat publishes), and this node must be in the repository role (repository_role in the answer) for the grant to take effect. A node given with `node` is registered only when its own card answers with the same node id and key (PEER_ID_MISMATCH or PEER_KEY_MISMATCH otherwise, and nothing is granted). When the node does not answer, the grant is made anyway and `peer_pending` is true: the node is registered on its first signed request to this repository. A grant to an install bundle serves the packages the bundle lists as well. Every grant is bound to the node\'s public key (`nodeKey`): the key `node` names, or the key of the peer under that id; a grant for a node that is not a peer and names no key is refused with NODE_KEY_REQUIRED. A pull is served only when it is signed with the grant\'s key; list shows each grant\'s `keyState` (`bound`, `needs_rebind`, `waiting_for_node`). rebind binds node_id\'s grants to node.public_key: your own grants, or every grant of the node for an operator; with node.url, the node is registered under that key as a grant with `node` registers it. A node that rotates its key through the signed key exchange keeps its grants without a rebind.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Destructive: a revoke stops a customer node's pulls. Idempotent: the same grant twice is one grant.
        annotations: { title: 'Package Entitlements', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', description: 'For list, grant and revoke: your package group identifier.' },
            action: { type: 'string', required: true, enum: ['list', 'grant', 'revoke', 'rebind'], description: 'list the nodes, grant (or change) one, revoke one, or rebind one node\'s grants to its key.' },
            node_id: { type: 'string', description: 'For grant, revoke and rebind: the customer node.' },
            updates_until: { type: 'string', description: 'For grant: versions published after this ISO date-time are not served to the node. null: updates run on. Left out, an existing grant keeps its date and a new one runs on.', zod: z.string().max(INPUT_LIMITS.id).nullable() },
            channel: { type: 'string', enum: ['stable', 'beta'], description: 'For grant: stable serves published versions (the default); beta serves versions set to beta too, whichever is newest.' },
            node: { type: 'object', description: 'For grant: { url, public_key } of a node this repository does not know yet. It is registered with the grant as a packages-only peer (active, contact tier, messages off), which can pull only what it is entitled to. A peer of that id under another key, or switched off, is refused. For rebind: { public_key, url? }, the key to bind the node\'s grants to, and its address when it is to be registered under that key.', zod: z.object({ url: z.string().max(INPUT_LIMITS.url).optional(), public_key: z.string().max(INPUT_LIMITS.text) }) },
            note: { type: 'string', description: 'For grant: why, e.g. the order it came from.' },
        },
    },
    {
        // AIMEAT groups: the repository's way to decide which AIMEATs get a private package.
        name: 'aimeat_package_distribution',
        description: 'On a package repository: your AIMEAT groups, the named lists of AIMEATs (nodes) that your private packages are distributed to. A package is distributed to an AIMEAT, never to a person: every person on that AIMEAT who installs apps sees it in Get apps. list your groups (`all` for every group, operator only; `package` for the groups one package of yours is distributed to); get one with what each AIMEAT last pulled from this repository and until when it gets updates (nothing is read from the AIMEAT itself); create, rename and delete a group; add an AIMEAT (node_id, and url with public_key for an AIMEAT that is not a peer yet: it is registered once its own card answers with the same id and key) and remove one; distribute a package to a group (updates_until, channel) and stop it. Adding an AIMEAT gives it the group\'s packages at once. One AIMEAT in many groups gets each package once, with the latest end of updates. Removing an AIMEAT, stopping a package or deleting a group ends the updates of what only that group gave: the AIMEAT keeps its installs and may still pull the versions made before. A sale and aimeat_package_entitlements grant write one-member groups. The same as /v1/package-distribution/groups.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Destructive: removing an AIMEAT or stopping a package ends its updates. Idempotent: distributing twice is one distribution.
        annotations: { title: 'AIMEAT Groups', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            action: { type: 'string', required: true, enum: ['list', 'get', 'create', 'rename', 'delete', 'add', 'remove', 'distribute', 'stop'], description: 'list groups, get one, create, rename or delete one, add or remove an AIMEAT, distribute a package to a group or stop it.' },
            group: { type: 'string', description: 'For every action but list and create: the group id.' },
            name: { type: 'string', description: 'For create and rename: the group\'s name, 1 to 120 characters.', zod: z.string().max(120) },
            node_id: { type: 'string', description: 'For add and remove: the AIMEAT\'s node id.' },
            url: { type: 'string', description: 'For add: the address of an AIMEAT that is not a peer yet, with public_key.', zod: z.string().max(INPUT_LIMITS.url) },
            public_key: { type: 'string', description: 'For add: the public key its /.well-known/aimeat publishes, with url.', zod: z.string().max(INPUT_LIMITS.text) },
            package: { type: 'string', description: 'For distribute and stop: your package group id. For list: the groups this package is distributed to.' },
            updates_until: { type: 'string', description: 'For distribute: versions published after this ISO date-time are not served through this group. Null for updates that continue; omit to keep what the group had.', zod: z.string().max(INPUT_LIMITS.id).nullable() },
            channel: { type: 'string', enum: ['stable', 'beta'], description: 'For distribute: stable serves published versions (the default); beta serves beta versions too.' },
            all: { type: 'boolean', description: 'For list: every group on this node (an operator only).' },
        },
    },
    {
        // The author's one decision that lets a shop's node sell with no token.
        name: 'aimeat_package_sellers',
        description: 'On a package repository: list, add or remove the nodes that sell your packages. A seller node (a shop\'s own AIMEAT, e.g. store.aimeat.io) then asks for a package\'s questions, grants a customer node, ends its updates and revokes it by requests signed with its own node key, with no token and no copied secret. A seller sells every package of yours and nothing of anyone else\'s. To add a node this repository does not know yet, give `node` ({ url, public_key }; the key is on its /.well-known/aimeat): it is registered as a packages-only peer once its card answers with the same node id and key, and refused with PEER_UNREACHABLE when it does not answer (try again when it is up). Only an author with a package on this repository, on a node in the repository role, names sellers (NOT_AN_AUTHOR, NOT_A_REPOSITORY). Removing a seller leaves the grants it made; revoke those with aimeat_package_entitlements. The same as GET, PUT and DELETE /v1/package-sellers.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Package Sellers', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            action: { type: 'string', required: true, enum: ['list', 'add', 'remove'], description: 'list your sellers, add (or change) one, or remove one.' },
            node_id: { type: 'string', description: 'For add and remove: the seller node, e.g. "aimeat-finland-003-store".' },
            node: { type: 'object', description: 'For add: { url, public_key } of a node this repository does not know yet.', zod: z.object({ url: z.string().max(INPUT_LIMITS.url), public_key: z.string().max(INPUT_LIMITS.text) }) },
            note: { type: 'string', description: 'For add: why, e.g. "the shop".' },
        },
    },
    {
        // What a shop asks before payment, before the customer's node exists.
        name: 'aimeat_package_config_needs',
        description: 'The settings a package of yours, or every package of an install bundle of yours, needs the customer to give before it works: the questions to ask before a sale. Each question names its package, component and field, whether it is required, whether it is secret, and for an app field its JSON Schema (type, title, description, enum). A field the bundle already fills is not asked; its value is in `defaults`. Put the answers in the install set: `config.<package>.<component>.<field>`, and a secret in the secrets file with the same path, never in the set. A listed package this node does not hold is named in `problems`. For the author or an operator, and for anyone on this node when the package is public, so an installer answers the questions before installing. The same as GET /v1/packages/:groupId/config-needs.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Package Config Needs', readOnlyHint: true, openWorldHint: false },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', required: true, description: 'The package or install bundle group id, e.g. "yrittajan-peruspaketti::happyadmin500001".' },
        },
    },
    {
        // Releasing a managed install. It is the one act that lets the owner change code the
        // package owns, and it costs the package's updates, so the description says both.
        name: 'aimeat_package_fork',
        description: 'Fork a managed package install: it becomes your own editable copy in place, keeping every address, every record and every schedule, and it receives no further updates from its package. Use it when your owner wants to change the code or layout of a managed install. It cannot be undone; to get the package\'s updates again, install the package again beside it.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Destructive: the updates it gives up do not come back to this copy. Not idempotent: a second
        // call is refused because the copy is no longer managed.
        annotations: { title: 'Fork Managed Package Install', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            instance_id: { type: 'string', required: true, description: 'The managed copy, from aimeat_package_instances.' },
        },
    },
    {
        // An install, update or migration that needed words its caller lacked became a request; this
        // is how one is read and answered from a chat. The owner in person answers on the
        // notification; an agent of theirs answers here, and only for a request it did not file.
        name: 'aimeat_package_install_requests',
        description: 'List your owner\'s package install requests, read one, or approve or decline one. You may approve a request only when you did not file it yourself and you hold packages:write, memory:write and memory:write-as-owner; otherwise your owner approves it on their Notifications page. You may decline any request you did not file.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        // Lists and reads, and decides: approving installs what was asked, declining closes it. Idempotent:
        // a second decision on a settled request is refused and changes nothing. Not destructive: it
        // installs or updates, and a migration it approves checks every part before replacing any.
        annotations: { title: 'Package Install Requests', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Reading and deciding the install requests. The same word /v1/package-install-requests asks on
        // all three doors: approving an install is taking part in installing. The words the install itself
        // needs are asked of the approving agent inside the service, not here.
        scope: 'packages:write',
        // On `agent`: An install that lacked the words becomes a request; the person's own agent answers it here.
        surfaces: ['appdev', 'agent'],
        input: {
            request_id: { type: 'string', description: 'One request. Omit to list them all.' },
            decision: { type: 'string', enum: ['approve', 'decline'], description: 'Decide the request named by request_id.' },
        },
    },
    {
        name: 'aimeat_package_offer',
        description: 'On a package repository, for a package\'s author: the terms seller nodes sell it on. action "get" reads the offer; "set" appends new terms, changes the state, or both. Terms: `grant` "payment" (with `price` { amount, currency }, EUR or USD in micro-units, 1 EUR = 1000000), "approval" (the seller approves each request, no money) or "automatic" (granted at once, no money); `updates` { included_days, renewal: { amount, currency, period_days } or null }; `channel` stable or beta; `licence` { spdx, terms_url, text_sha256 }; `tax` { prices_include_tax, category }; `support` { email, security_email }, and a paid offer must name security_email. A price change is new terms: a buyer keeps the terms they accepted, so a new price reaches only new sales, and a new package version changes no price. `state` on_sale, paused (no new sales, renewals go on) or ended. Only a private package has an offer. Name your sellers with aimeat_package_sellers. The same as GET and PUT /v1/packages/:groupId/offer.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Package Offer', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'packages:write',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', required: true, description: 'The package group id on this repository.' },
            action: { type: 'string', required: true, enum: ['get', 'set'], description: 'get: the offer as it stands; set: new terms, a new state, or both.' },
            terms: { type: 'object', description: 'For set: { grant, price, updates: { included_days, renewal }, channel, licence, tax, support }. Appended; buyers keep the terms they accepted.' },
            state: { type: 'string', enum: ['on_sale', 'paused', 'ended'], description: 'For set: on_sale, paused (renewals only) or ended.' },
        },
    },
    {
        name: 'aimeat_package_buy',
        description: 'Buy a package for your owner. WITHOUT `repository`: a package its author sells to accounts of this node (aimeat_package_list with for_sale true lists them). action "offer" answers the listing: what it is, its parts, the preview, the price and the author; tell your owner before buying. action "checkout" opens the checkout for `group_id`; pay with aimeat_checkout_complete within your daily purchase limit, and the money goes to the author\'s own payment account. Once paid, your owner\'s account may read and install the package and every later version of it: install it with aimeat_package_install. A refund ends that. action "purchases": what your owner bought this way. WITH `repository`, a package this node sells node to node: this node reads the author\'s terms from the package repository for you; you never need an account there. action "offer": what you would get and at what price (this node\'s price, the renewal price and period, how many days of updates come with it, the licence, how tax is to be read, the support and security contacts, the author and the seller of record). Tell your owner before buying. action "checkout": open the checkout; give `node` ({ node_id, url, public_key } from the receiving AIMEAT\'s /.well-known/aimeat) to have it granted at once, or leave it out to get a claim code the receiving node redeems with aimeat_package_claim; `auto_renew` true keeps the card for automatic renewals. action "renew": open the checkout of the next update period for `node_id`, at the renewal price your owner accepted. Then pay with aimeat_checkout_complete; the sale is carried out when it is paid, and a failure there refunds it. An offer granted on approval waits for the seller instead. action "subscriptions": what your owner holds here, and the requests they made. action "auto_renew": turn automatic renewal on or off for `node_id`. The same as GET /v1/package-sales/offer, POST /v1/commerce/checkout-sessions with a package line, and GET and PUT /v1/package-sales/subscriptions. FROM GET APPS, for this whole AIMEAT: a paid package of the default repository that a selling node sells here (its aimeat_package_repository entry has `place_sale`). action "catalogue_buy" with `group_id` opens the purchase at the seller and answers the seller\'s card page `url`: give it to your owner, who pays there and comes back to the package\'s page, which installs it; the seller finishes it by itself when nobody comes back. Tell your owner the price and the seller (`place_sale.price`, `place_sale.seller`) first. action "catalogue_renew" opens the renewal of the updates the same way. With `auto_renew` true on either, the seller keeps the card the person pays with and charges it before each update period ends, at the renewal price: set it when your owner\'s request or your task covers that cost, otherwise ask first. action "catalogue_auto_renew" with `auto_renew` false stops it (the updates paid for stay until their date), and true turns it on again when a card is kept (`place_sale.held.card_kept`); only the person who paid it, or the operator, may change it. A seller that runs test money answers `test_money` and no page: finish it with action "catalogue_complete" { group_id, purchase, test_money: true }; after a card payment, "catalogue_complete" takes `stripe_session` from the address the person came back to. Once paid, install it with aimeat_package_install as a free one. The same as POST /v1/package-catalogue/buy, /buy/complete and /auto-renew. While the operator has packages turned off, your owner\'s purchases and subscriptions are still listed, a paid purchase is finished and automatic renewal is turned off; a new purchase, catalogue_renew and automatic renewal turned on are refused with FEATURE_DISABLED.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Buy a Package', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'commerce:buy',
        // On `agent`: Buying a package this node sells, for the person: the offer, the checkout, the renewals.
        surfaces: ['agent'],
        input: {
            action: { type: 'string', required: true, enum: ['offer', 'checkout', 'renew', 'subscriptions', 'auto_renew', 'purchases', 'catalogue_buy', 'catalogue_renew', 'catalogue_complete', 'catalogue_auto_renew'], description: 'offer: what you would buy and at what price; checkout: open the checkout; renew: open the checkout of the next update period; subscriptions: what you hold and the requests you made; auto_renew: turn automatic renewal on or off; purchases: the packages your owner bought from their authors on this node; catalogue_buy and catalogue_renew: buy a Get apps package for this AIMEAT at its seller, or renew its updates; catalogue_complete: finish that purchase; catalogue_auto_renew: stop or start the automatic renewal of a Get apps package.' },
            repository: { type: 'string', description: 'The package repository\'s node id, for a package this node sells node to node. Leave out for a package its author sells on this node.' },
            group_id: { type: 'string', description: 'The package group id (on the repository, when one is named).' },
            node: { type: 'object', description: 'For checkout: { node_id, url, public_key } of the AIMEAT that is to receive the package. Leave out to get a claim code instead.', zod: z.object({ node_id: z.string().max(INPUT_LIMITS.id), url: z.string().max(INPUT_LIMITS.url), public_key: z.string().max(INPUT_LIMITS.text) }) },
            node_id: { type: 'string', description: 'For renew and auto_renew: the node the package was bought for.' },
            auto_renew: { type: 'boolean', description: 'For checkout, catalogue_buy and catalogue_renew: keep the card for automatic renewals. For auto_renew and catalogue_auto_renew: on or off.' },
            purchase: { type: 'string', description: 'For catalogue_complete: the purchase id (pp_…) catalogue_buy or catalogue_renew answered.', zod: z.string().max(INPUT_LIMITS.id) },
            stripe_session: { type: 'string', description: 'For catalogue_complete after a card payment: the stripe_session value of the address the person came back to.', zod: z.string().max(INPUT_LIMITS.id) },
            test_money: { type: 'boolean', description: 'For catalogue_complete: pay with the seller\'s test money, when catalogue_buy answered test_money.' },
        },
    },
    {
        name: 'aimeat_package_price_set',
        description: 'Sell your own package to other accounts of this node, for money that goes to your own payment account. Set `price` { amount, currency } (EUR or USD in micro-units, 1 EUR = 1000000); null ends the sale. `state` on_sale (listed and sold), paused (listed, not sold) or ended. `preview`: up to three ids of the package\'s memory parts that anyone may read before buying (screenshots, a description). Every version must be private first (PRICE_NEEDS_PRIVATE), and you need your own Stripe account connected (NO_PAYMENT_ACCOUNT; aimeat_commerce_psp_set). While it is on sale, the package stays private: its listing (name, description, parts without content, the preview, the price, you as author) is public, and only buyers, you and the node operator read or install the content. A buyer\'s purchase covers every later version. A new price reaches only new buyers. The node\'s usual commerce fee applies. The same as PUT /v1/packages/:groupId/price.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set a Package Price', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The seller's word, as the payout settings and the checkout's selling side ask it.
        scope: 'commerce:sell',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', required: true, description: 'Your package group id.' },
            price: { type: 'object', description: '{ amount, currency } in micro-units (1 EUR = 1000000), or null to end the sale. Leave out to keep the price.', zod: z.object({ amount: z.number(), currency: z.string().max(INPUT_LIMITS.id) }).nullable() },
            state: { type: 'string', enum: ['on_sale', 'paused', 'ended'], description: 'on_sale, paused (listed, not sold) or ended. Defaults to on_sale when a price is given.' },
            preview: { type: 'array', description: 'Up to three ids of the package\'s memory parts anyone may read before buying.', zod: z.array(z.string().max(INPUT_LIMITS.id)).max(3) },
        },
    },
    {
        name: 'aimeat_package_sales',
        description: 'Your sales of a package you sell to accounts of this node. action "list": the price, the state, every purchase (buyer, order, amount, state paid, pending or refunded) and the totals. action "refund": give one purchase\'s money back on the payment method that collected it, on your own payment account; the buyer can then no longer read, install or update the package, and is told. Copies the buyer installed stay. The same as GET /v1/packages/:groupId/sales and POST /v1/packages/:groupId/sales/:order/refund.' + COMPONENT_PACKAGE_KIND,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Destructive: a refund ends a buyer's access to the package.
        annotations: { title: 'Package Sales', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: 'commerce:sell',
        surfaces: ['appdev', 'agent'],
        input: {
            group_id: { type: 'string', required: true, description: 'Your package group id.' },
            action: { type: 'string', required: true, enum: ['list', 'refund'], description: 'list the sales, or refund one.' },
            order: { type: 'string', description: 'For refund: the purchase\'s order id (cs_…), from action list.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
