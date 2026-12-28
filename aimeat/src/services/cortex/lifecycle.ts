/**
 * @file src/services/cortex/lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Installing, activating, deactivating and uninstalling a cortex extension. One
 *   implementation of each, for the HTTP door and the MCP tool.
 *
 *   WHY THIS FILE EXISTS. Each of those four operations was written out twice, once in
 *   routes/cortex.ts and once in mcp/cortex.ts, and the two copies had drifted into doing
 *   different things under the same name. What the extraction found:
 *
 *   - ACTIVATE. The route calls activateExtension(), which is what a cortex activation IS: the
 *     schemas, prompts, actions, boards and seed-data are materialised and recorded in
 *     activationArtifacts. The tool set status to 'active' and stopped. A cortex an agent
 *     activated reported itself active with none of its components existing, its
 *     activationArtifacts empty, and nothing anywhere saying so.
 *   - DEACTIVATE. The route tears those artifacts down and clears the record of them. The tool
 *     flipped the status back, so a cortex activated over HTTP and deactivated over MCP left its
 *     schemas locked and its actions callable on a node that listed the cortex as off.
 *   - DELETE. The route deactivates first and removes the seed-data memory the cortex created.
 *     The tool removed the record and the lib files, leaving live schemas and seed-data behind
 *     with nothing left pointing at them, because the record naming them was gone.
 *   - INSTALL. The tool refused to write over a cortex belonging to another owner. The route did
 *     not, and it writes lib bytes BEFORE the record, so a same-named install replaced another
 *     owner's served JavaScript and then answered 409 CONFLICT.
 *
 *   None of those four is visible from either file alone, which is the argument for this one: an
 *   operation that exists twice is two operations that happen to share a name.
 *
 *   Whether the caller counts as an operator is passed in rather than decided here: the operator
 *   in person, or an operator account's agent holding operator:admin. Both doors give the same
 *   answer since 2026-12-16; the MCP tools withheld it on the lifecycle three until then (security
 *   review portion 16, C3).
 * @structure
 *   - CortexRefusal / CortexOutcome — the refusal both doors render in their own format
 *   - installCortex() — validate, parse, gate the namespace and the prior owner, create, write libs
 *   - activateCortex() — materialise the components, record the artifacts
 *   - deactivateCortex() — tear them down, preserving seed-data and lib files
 *   - deleteCortex() — the ownership question, the in-use question (appsLoadingCortex,
 *     inUseRefusal), then removeCortex()
 *   - removeCortex() — deactivate, drop seed-data, drop lib files, drop the record, its edges and
 *     versions; shared with the package registrar
 * @usage
 *   const out = await installCortex({ storage, config }, caller, { manifest, libs });
 *   if (!out.ok) { res.status(out.refusal.status).json(error(nodeId, out.refusal.code, out.refusal.message)); return; }
 * @version-history
 *   2026-12-28 — An activation and a deactivation run when no other change of the cortex does, on the record
 *     read then (one-at-a-time.ts; security review portion 87, C-4).
 *   2026-12-28 — removeCortex notes when the plain address reached the removed `<owner>/<name>`, so the next
 *     account's library asks first (security review portions 85 and 86, F-3).
 *   2026-12-26 — dropUndeclaredLibs(): an install stores only the lib files the manifest declares, and
 *     answers a warning naming the others (security review portion 71, F-77c7bfbc48, decision 13).
 *   2026-12-27 — canSeeCortex: a closed account's public cortex, and one decided against, is seen by nobody else (consumer accounts
 *     phase 5).
 *   2026-12-26 — installCortex takes `restoreAs`, so a cortex in an app backup is restored by the
 *     install itself, with every name rule (security review portion 63).
 *   2026-12-26 — No install and no activation while the operator has cortex turned off, on any path. An
 *     installed one is still served, deactivated and removed (services/feature-switch/switch.ts; U8).
 *   2026-12-26 — An installed cortex carries the mark cortex.private_parts gives (services/cortex/parts.ts).
 *     One whose plain name another install took meanwhile is placed once more (create-placed.ts). An
 *     uninstall takes the untouched seed records an operator's activation stored under the operator.
 *   2026-12-25 — Uninstall leaves a private seed record the person changed, of a cortex with that mark.
 *   2026-12-25 — installCortex answers 429 CORTEX_LIMIT past the account's own limit (quota/install-quotas.ts).
 *   2026-12-25 — installCortex stores a cortex whose plain name another account holds as
 *     `<owner>/<name>`, and says so in `warnings`, where it answered 403.
 *   2026-12-26 — An install whose account is erased before its first version is kept answers 410 too, and a
 *     refused one frees its reserved place at once (security review portion 60).
 *   2026-12-25 — A new cortex, its library files and its first kept version are stored only while the
 *     installing account stands, 410 ACCOUNT_GONE (services/account/late-write.ts; security review
 *     portion 60).
 *   2026-12-25 — activateCortex sets no schema lock for an account erased while it runs: 410 ACCOUNT_GONE
 *     (security review portion 59).
 *   2026-12-25 — activateCortex answers 413 QUOTA_EXCEEDED when another request took the account's last
 *     places for structure locks after the first question (services/schema-lock/limit.ts).
 *   2026-12-25 — Activate, deactivate and uninstall answer another account's private cortex as a missing
 *     name (notYoursRefusal, missingCortex), as the detail read does; a public one stays 403.
 *   2026-12-21 — removeCortex frees the place the install reserved (quota/install-quotas.ts
 *     releaseInstallReservation), so the node's last place is free at once after an uninstall.
 *   2026-12-21 — installCortex asks the node's cortex ceiling again before the insert, with the name
 *     reserved (quota/install-quotas.ts `reserve`), so two installs at once cannot both take the last free
 *     place (security review portion 29, F-5b86eef8f8).
 *   2026-12-20 — deleteCortex refuses 409 CORTEX_IN_USE while the dependency map records a published
 *     app that loads the cortex (stored name, owner alias or a pinned version), naming the apps the
 *     caller may see and counting the rest; `force: true` deletes anyway. The HTTP route and the MCP
 *     tool both pass it here (plan of 2026-12-04, item 2).
 *   2026-12-19 — installCortex refuses `spec.shelf: node` from anyone but an operator before its
 *     first write, and a library on the node's shelf takes a file up to the node's file size; a
 *     binary file is measured by the bytes it serves (services/cortex-record/library.ts).
 *   2026-12-16 — The header says both doors give the same operator answer (comment only).
 *   2026-12-14 — installCortex's publishGate may be the answer a ZIP upload address carried (DoorGate).
 *   2026-11-21 — canSeeCortex lets a shipped cortex through by the `system@` prefix
 *     (utils/node-seed-lock.ts): one stored under an earlier node id went private to every account.
 *   2026-11-13 — The activation functions come from services/cortex/activation.ts, not from a route file
 *     (structure programme 2026-11, unit 4).
 *   2026-10-29 — installCortex under a bare name an account erasure or the held-name settlement freed
 *     asks each owner of an app that loaded the earlier library first (cortex-holder-change.ts;
 *     secaudit2026oct26 round 8c).
 *   2026-10-29 — installCortex refuses a new name that starts with aimeat- to anyone but an operator,
 *     409 NAME_RESERVED (component-name-prefix.ts; secaudit2026oct26 round 8c).
 *   2026-10-26 — The owner is additive: installCortex keeps the bare name and refuses another account's name 403 as before (Jouni, 2026-10-26).
 *   2026-10-25 — Names live in the owner's namespace (services/component-address.ts): installCortex
 *     stores `<owner>/<name>` (or the owner's released bare name), a manifest name with another
 *     account's prefix goes into the installer's own with a warning, and removeCortex writes a bare
 *     name down with its holder (owner namespaces wish, secaudit2026oct22).
 *   2026-10-25 — installCortex keeps the first version with the acting principal (caller.gaii) as its
 *     writer, so the version list names the agent that installed it (secaudit2026oct22 lead 98).
 *   2026-10-25 — installCortex refuses a name the node ships to anyone but an operator while the name
 *     has no record, 409 NAME_RESERVED (reservedNameRefusal; secaudit2026oct22).
 *   2026-10-22 — deleteCortex settles the cortex's waiting publish requests `outdated` after the
 *     uninstall: an install again at the same version with other libraries was published by the old
 *     request (secaudit 2026-10,
 *     apply-cortex.ts:applyCortexPublish:version-not-bound-to-manifest-or-reinstalled-libs).
 *   2026-10-18 — installCortex takes `publishGate`, the door's caller: a manifest asking for `public`
 *     by an agent without publish:public installs the cortex private and the answer carries `asked`,
 *     the request the owner approves (services/cortex-visibility.ts; plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-16 — activateCortex asks activationRefusal first and answers its status and code, so a
 *     schema lock another account holds refuses the activation before any write (QA audit S7-01).
 *   v1.7.0 — 2026-09-26 — removeCortex deletes the seed records under every principal of the installing
 *     account: under the bare account name as before, and under its GHII, agents and ecosystem apps
 *     where the record carries this cortex's seed tags, so a record of the person's own under the
 *     same key stays.
 *   v1.6.0 — 2026-09-26 — removeCortex: the uninstall after its ownership question, shared by
 *     deleteCortex and the package registrar, so a package that goes takes an active cortex down
 *     before its record goes. It removes every lib file the record names, the manifest's and the
 *     artifacts' (secaudit 2026-09, R4 4c).
 *   v1.5.0 — 2026-09-26 — CortexCaller carries `identity`, the caller's resolved identity (a person's
 *     GHII, an agent's GAII). Activation publishes a cortex's actions under it, and deactivation and
 *     uninstall delete them under it and under `gaii`. Install publishes nothing and does not take it
 *     (secaudit 2026-09, R3 7c).
 *   v1.4.0 — 2026-09-13 — installCortex refuses a lib component whose filename has no content in
 *     `libs` (INVALID_MANIFEST naming the file and the key), before anything is written. It used to
 *     answer 201 with the component recorded and no bytes, so the app 404ed on the lib URL.
 *     libsWithoutContent() is exported for the PUT upsert, which decides the same thing inline. A
 *     name this owner already holds answers 409 before that question, as it did before.
 *   v1.3.0 — 2026-09-05 — canSeeCortex / visibleCortexes: the READ counterpart of the ownership
 *     test the three lifecycle writes already made. Five read doors (four detail reads and both
 *     lists, HTTP and MCP) carried requireAuth() alone, so any signed-in principal read any owner's
 *     PRIVATE cortex and the list returned everyone's on `?visibility=private`. The rule has a
 *     third answer a naive owner fence misses: anything installed as `system@<nodeId>` is the
 *     node's own and readable by all — the bundled cortexes default to private and 8 of 14 on the
 *     dev node were, so comparing installedBy to the caller would have hidden every built-in.
 *   v1.2.0 — 2026-09-03 — installCortex refreshes the dependency map and snapshots the version; deleteCortex forgets both.
 *   v1.1.0 — 2026-08-12 — install creates the record before writing lib bytes. The owner check
 *     reads a name that boot seeding may be writing at that same moment, and on that interleaving
 *     the caller's JavaScript was already served under a bundled pack's name by the time the
 *     insert collided and answered 409.
 *   v1.0.0 — 2026-08-11 — Extracted from routes/cortex.ts and mcp/cortex.ts (August 2026 audit
 *     step 8). The four differences above were what the extraction turned up.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CortexExtensionRecord, CortexActivationArtifacts } from '../../storage/interface.js';
import { parseCortexManifest, validateNamespaceOwnership } from '../cortex-record/manifest.js';
import { cortexInstallRefusal, releaseInstallReservation } from '../quota/install-quotas.js';
import { emitChange } from '../event-bus.js';
import { activateExtension, activationRefusal, deactivateExtension, type CortexActor } from './activation.js';
import { refreshCortexDependencies, forgetDependencies, dependentsOf, visibleAppRefs, appRef } from '../dependency-map.js';
import { snapshotCortexVersion, forgetVersions } from '../component-address/versions.js';
import { accountPrincipals } from '../owner-scope/owner-identity.js';
import { logger } from '../../utils/logger.js';
import { cortexPublishAsk, fileCortexAsk } from './visibility.js';
import { keptPartsHolders, seedUntouched } from './parts.js';
import { createPlacedCortex } from './internal/create-placed.js';
import { cortexOneAtATime } from './one-at-a-time.js';
import type { DoorAsk, DoorGate } from '../publish-requests/door.js';
import { accountGhii } from '../publish-requests/ask.js';
import { settleRequestsForRemovedTarget } from '../publish-requests/store.js';
import { bundledCortexNames } from '../component-address/bundled-cortex-names.js';
import { placeCortexInstall, releaseName, settleReclaimed, findCortex, shortNameOf, SYSTEM_NAMESPACE } from '../component-address/address.js';
import { nodePrefixRefusal } from '../component-address/name-prefix.js';
import { noteCortexHolderChange, noteCortexHolderLeft } from './holder-change.js';
import { isNodeSeedLock } from '../../utils/node-seed-lock.js';
import { currentNodeId, localAccountName } from '../../utils/gaii.js';
import { shelfRefusal, shelfAsked, libFileLimitKb, libFileSizeKb } from '../cortex-record/library.js';
import { SchemaLockLimitError } from '../schema-lock/limit.js';
import { accountsNow, AccountGoneError, type AccountsNow } from '../account/late-write.js';
import { featureOff } from '../feature-switch/switch.js';
import { contentWithheld } from '../../storage/withheld.js';

export interface CortexDeps {
    storage: Storage;
    config: AimeatConfig;
}

/** Who is asking. */
export interface CortexCaller {
    /** The bare owner name. `installedBy` holds this, so every ownership check compares against it. */
    ownerName: string;
    /**
     * The acting principal: an owner's bare name, or an agent's GAII. Recorded as the actor on
     * the schema locks, the prompt, ontology and seed-data memory and the boards an activation
     * materialises, and used again to tear the same things down.
     */
    gaii: string;
    /**
     * The caller's resolved identity (utils/gaii.ts resolveIdentity): a person's GHII, an agent's
     * GAII. An activation publishes the cortex's actions under it, as POST /v1/actions publishes
     * one, because every work door finds a provider's actions and work under that identity.
     */
    identity: string;
    /** May claim any namespace and act on another owner's cortex. Each door decides this itself. */
    isOperator: boolean;
}

/** A refusal, in the terms the HTTP door speaks. The tool renders the code and message as text. */
/**
 * May this caller SEE this cortex — its component map, prompts, ontology, activation artifacts?
 *
 * The read counterpart of the ownership test the three lifecycle writes make
 * (`ext.installedBy !== caller.ownerName && !caller.isOperator`), and it exists because those
 * writes were fenced and the five reads were not: `requireAuth()` was the whole gate on
 * GET /v1/cortex/:name, /prompts, /prompts/:name, /ontology and on both list doors, so any
 * authenticated principal read the full component map and activation artifacts of any cortex on
 * the node — a PRIVATE one belonging to another owner included — and the list took `?visibility=`
 * from the CALLER as a filter, so asking for `private` returned everyone's. `visibility` was a field
 * the node stored and showed on every one of those doors and enforced on none of them.
 *
 * FOUR ANSWERS, and the third is the one a naive owner fence gets wrong:
 *   - public                      → anyone signed in. That is what the word means.
 *   - operator                    → everything, as on the write side.
 *   - installed by the NODE       → anyone. The bundled cortexes are seeded as `system@<nodeId>`
 *                                   and default to PRIVATE (cortex-manifest.ts: anything not
 *                                   `public` is private) — 8 of 14 on the dev node when this was
 *                                   written. A fence that compared installedBy to the caller's
 *                                   name would have hidden every built-in from every user, green
 *                                   in a test with one fixture and broken on the first real node.
 *   - installed by this owner     → yes. `installedBy` holds the bare owner name for a user
 *                                   install, which is what the write checks compare against too.
 *
 * NOT a scope word. A `cortex:read` permission was proposed for these doors and would not have
 * closed anything: an app holding it would read every owner's private cortex just the same. The
 * question is WHOSE, and only ownership answers that.
 */
export function canSeeCortex(
    caller: Pick<CortexCaller, 'ownerName' | 'isOperator'>,
    ext: Pick<CortexExtensionRecord, 'name' | 'visibility' | 'installedBy'>,
    // Kept for the callers; the node's own installs are known by the `system@` prefix, whatever id.
    _nodeId: string,
): boolean {
    // A public cortex of a closed account, or one decided against, is kept from everybody else (moderation/withheld.ts).
    const withheld = contentWithheld(ext.installedBy, 'cortex', ext.name);
    if (ext.visibility === 'public' && !withheld) return true;
    if (caller.isOperator) return true;
    // The node's own seeder, under this node id or an earlier one (utils/node-seed-lock.ts).
    if (isNodeSeedLock(ext.installedBy) && !withheld) return true;
    return ext.installedBy === caller.ownerName;
}

/** The subset of `exts` this caller may see — one filter for both list doors. */
export function visibleCortexes<T extends Pick<CortexExtensionRecord, 'name' | 'visibility' | 'installedBy'>>(
    caller: Pick<CortexCaller, 'ownerName' | 'isOperator'>,
    exts: T[],
    nodeId: string,
): T[] {
    return exts.filter(e => canSeeCortex(caller, e, nodeId));
}

export interface CortexRefusal {
    status: number;
    code: string;
    message: string;
    /** Manifest parse output, carried on INVALID_MANIFEST so the caller sees what to fix. */
    details?: unknown;
}

export type CortexOutcome<T> =
    | { ok: true; value: T }
    | { ok: false; refusal: CortexRefusal };

function refuse(status: number, code: string, message: string, details?: unknown): { ok: false; refusal: CortexRefusal } {
    return { ok: false, refusal: { status, code, message, details } };
}

/**
 * The 410 of a write whose installing account was erased meanwhile; any other error is thrown on. The
 * place a new cortex `name` reserved is freed, so it does not count for the next holder of the account name.
 */
export async function accountGoneRefusal(err: unknown, storage: Storage, name: string): Promise<{ ok: false; refusal: CortexRefusal }> {
    if (!(err instanceof AccountGoneError)) throw err;
    await releaseInstallReservation(storage, 'cortex', name)
        .catch(e => logger.warn('cortex install: the install reservation could not be freed', { name, error: String(e) }));
    return refuse(err.status, err.code, err.message);
}

/** The answer for a name that reaches no cortex. `name` is the address the caller sent. */
export const missingCortex = (name: string): CortexRefusal & { status: 404; code: 'NOT_FOUND' } =>
    ({ status: 404, code: 'NOT_FOUND', message: `Cortex extension not found: ${name}` });

/**
 * Null when this caller manages the cortex: its installing account, or an operator. Otherwise the
 * refusal every managing call gives (activate, deactivate, uninstall, export, visibility): 403 for a
 * cortex the caller may read, and missingCortex() for one they may not, as the detail read answers.
 */
export function notYoursRefusal(
    caller: Pick<CortexCaller, 'ownerName' | 'isOperator'>,
    ext: Pick<CortexExtensionRecord, 'name' | 'visibility' | 'installedBy'>,
    name: string,
    nodeId: string,
): (CortexRefusal & { status: 403 | 404; code: 'FORBIDDEN' | 'NOT_FOUND' }) | null {
    if (ext.installedBy === caller.ownerName || caller.isOperator) return null;
    if (!canSeeCortex(caller, ext, nodeId)) return missingCortex(name);
    return { status: 403, code: 'FORBIDDEN', message: 'Not your extension' };
}

/**
 * The lib filenames a manifest declares that have no bytes to serve: not in the `libs` sent with
 * this call and, on an update, not already stored either. Pure, so the PUT upsert in
 * routes/cortex.ts can ask the same question with the filenames it read back from storage.
 */
export function libsWithoutContent(
    components: CortexExtensionRecord['components'],
    libs: Record<string, string>,
    alreadyStored: ReadonlySet<string> = new Set(),
): string[] {
    return components
        .filter((c): c is Extract<typeof c, { type: 'lib' }> => c.type === 'lib')
        .map(c => c.filename)
        .filter(f => typeof libs[f] !== 'string' && !alreadyStored.has(f));
}

/**
 * Take out of `libs` every file the manifest does not declare as a lib component, and answer a warning
 * that names them, or null. Such a file was stored and served, and no redeploy, uninstall or erasure on
 * PostgreSQL looked for it, since each removes the files a manifest declares: a redeploy with new file
 * names grew the shared database without a bound (security review portion 71, F-77c7bfbc48). Dropped
 * with a warning, never refused, so an install call that succeeded before still succeeds (decision 13,
 * 2026-12-26). A file a library needs beside its entry script is declared as a lib component with
 * `asset: true`.
 */
export function dropUndeclaredLibs(components: CortexExtensionRecord['components'], libs: Record<string, string>): string | null {
    const declared = new Set(components
        .filter((c): c is Extract<typeof c, { type: 'lib' }> => c.type === 'lib')
        .map(c => c.filename));
    const extra = Object.keys(libs).filter(f => !declared.has(f));
    for (const f of extra) delete libs[f];
    if (extra.length === 0) return null;
    return `libs ${extra.map(f => `"${f}"`).join(', ')} ${extra.length === 1 ? 'is' : 'are'} not a lib component of the manifest, so ${extra.length === 1 ? 'it was' : 'they were'} not stored. `
        + 'Declare each file the library serves as a lib component; a file beside the entry script takes `asset: true`.';
}

/**
 * The refusal for a new cortex under a name the node ships (cortex-seeder.ts bundledCortexNames),
 * asked by installCortex and the PUT create branch once the name has no record. Apps load a shipped
 * library from its bare address, so the name stays the node's own; an operator may still use it.
 */
export function reservedNameRefusal(name: string, caller: Pick<CortexCaller, 'ownerName' | 'isOperator'>): CortexRefusal | null {
    if (caller.isOperator || !bundledCortexNames().has(name)) return null;
    return {
        status: 409, code: 'NAME_RESERVED',
        message: `The name "${name}" belongs to a library this node ships. Give your add-on another name, for example "${caller.ownerName}-${name}".`,
    };
}

/** The refusal text for libsWithoutContent, naming the files and the key they belong under. */
export function missingLibsMessage(missing: string[]): string {
    const list = missing.map(f => `"${f}"`).join(', ');
    return `The manifest declares lib ${list} but no content arrived for ${missing.length === 1 ? 'it' : 'them'}. `
        + `Send each file's source under "libs", keyed by its filename: { "manifest": "...", "libs": { ${JSON.stringify(missing[0])}: "<source>" } }. `
        + 'A key spelled "lib", or a ZIP with the file outside libs/, contains no bytes, and the app would 404 on the script.';
}

export interface CortexInstallResult {
    record: CortexExtensionRecord;
    /** Manifest warnings: unsafe lib patterns, undiscoverable exports. Not a refusal. */
    warnings?: string[];
    /** The publish request filed when the manifest asked for `public` and the owner decides (V4). */
    asked?: DoorAsk;
}

export interface CortexActivationResult {
    /** The record as it stood before the call. */
    extension: CortexExtensionRecord;
    /** When it went active. On an already-active call this is the timestamp it has held since. */
    activatedAt?: string;
    /** What the activation materialised. Absent when nothing ran because it was already active. */
    artifacts?: CortexActivationArtifacts;
    alreadyActive: boolean;
}

export interface CortexDeactivationResult {
    extension: CortexExtensionRecord;
    alreadyInactive: boolean;
}

/**
 * Install a cortex extension from a YAML manifest and its lib sources.
 *
 * Refuses before any write when the manifest is oversized, the node is at its cortex ceiling, a lib
 * is oversized, the manifest does not validate, the namespace belongs to someone else, or the name
 * is already taken by another owner. That last one is a gate about bytes, not about tidiness: lib
 * files are written before the record and are served back as JavaScript from the apex origin, so
 * installing over another owner's name replaces the code their users are running.
 */
export async function installCortex(
    deps: CortexDeps,
    // Install publishes nothing, so it does not take the resolved identity.
    caller: Omit<CortexCaller, 'identity'>,
    /** `publishGate`: the door's caller. A manifest asking for `public` by one the node asks the owner
     *  about installs the cortex private (services/cortex/visibility.ts). `accounts`: the installing
     *  account, read by a caller that did other work first (an upload reads its body).
     *  `restoreAs`: an app backup's restore (services/apps-backup/import.ts). The cortex is installed
     *  under `name`, and a namespace that is the backup's own owner becomes the caller's; every rule
     *  below then reads that name and that namespace. Whether its parts take its visibility is the
     *  backup's answer, not this node's setting for a new cortex. */
    input: {
        manifest: unknown; libs?: unknown; publishGate?: DoorGate; accounts?: AccountsNow;
        restoreAs?: { name: string; sourceOwner: string; partsFollowVisibility: boolean };
    },
): Promise<CortexOutcome<CortexInstallResult>> {
    const { storage, config } = deps;
    const { manifest } = input;
    const off = featureOff(config, 'cortex');
    if (off) return refuse(off.status, off.code, off.message, off.details);
    const accounts = input.accounts ?? await accountsNow(storage, caller.ownerName);

    if (!manifest || typeof manifest !== 'string') {
        return refuse(400, 'INVALID_INPUT', 'manifest is required and must be a YAML string');
    }

    // Manifest size limit (the lib size config doubles as a reasonable upper bound).
    const manifestSizeKb = Buffer.byteLength(manifest, 'utf-8') / 1024;
    if (manifestSizeKb > config.cortexMaxLibSizeKb) {
        return refuse(413, 'MANIFEST_TOO_LARGE',
            `Manifest size ${Math.round(manifestSizeKb)}KB exceeds limit of ${config.cortexMaxLibSizeKb}KB`);
    }

    // The node's own shelf of libraries is the operator's to fill (services/cortex-record/library.ts).
    const shelf = shelfRefusal(manifest, caller.isOperator);
    if (shelf) return refuse(shelf.status, shelf.code, shelf.message);

    // The node's and the account's cortex ceilings, from services/quota/install-quotas.ts.
    const who = { owner: caller.ownerName, isOperator: caller.isOperator };
    const overQuota = await cortexInstallRefusal({ storage, config }, true, who);
    if (overQuota) return refuse(overQuota.status, overQuota.code, overQuota.message);

    // One file's ceiling: the cortex setting, or the node's file size for a library on the node's shelf.
    const fileLimitKb = libFileLimitKb(config, shelfAsked(manifest) === 'node');
    const libs: Record<string, string> = {};
    let hasLibs = false;
    if (input.libs && typeof input.libs === 'object') {
        for (const [filename, content] of Object.entries(input.libs as Record<string, unknown>)) {
            if (typeof content !== 'string') {
                return refuse(400, 'INVALID_INPUT', `libs["${filename}"] must be a string`);
            }
            const sizeKb = libFileSizeKb(filename, content);
            if (sizeKb > fileLimitKb) {
                return refuse(413, 'QUOTA_EXCEEDED',
                    `Lib "${filename}" is ${sizeKb.toFixed(1)}KB, max is ${fileLimitKb}KB`);
            }
            libs[filename] = content;
            hasLibs = true;
        }
    }

    const result = parseCortexManifest(manifest, caller.ownerName, hasLibs ? libs : undefined);
    if (!result.ok || !result.extension) {
        return refuse(400, 'INVALID_MANIFEST', 'Manifest validation failed', {
            errors: result.errors,
            warnings: result.warnings,
        });
    }
    const ext = result.extension;
    // Only the files the manifest declares are stored (dropUndeclaredLibs says why).
    const undeclared = dropUndeclaredLibs(ext.components, libs);
    if (undeclared) (result.warnings ??= []).push(undeclared);
    if (input.restoreAs) {
        ext.name = input.restoreAs.name;
        if (ext.namespace === input.restoreAs.sourceOwner) ext.namespace = caller.ownerName;
    }

    // The namespace comes out of the uploaded manifest, and lib files are served as JavaScript from
    // the apex origin, so claiming a namespace you do not own is squatting on someone else's front
    // door. Operators may use any namespace.
    if (!caller.isOperator && !validateNamespaceOwnership(ext.namespace, caller.ownerName)) {
        return refuse(403, 'NAMESPACE_DENIED',
            `You cannot install extensions in namespace "${ext.namespace}". `
            + `Use your own namespace "${caller.ownerName}" or "community".`);
    }

    // Where it lands (services/component-address/address.ts): the manifest's plain name while it is free, else
    // `<owner>/<name>`, and `notice` says so. A manifest name carrying another account's prefix is
    // installed under the installer's own, with a warning.
    const placed = await placeCortexInstall(storage, { owner: caller.ownerName, operator: caller.isOperator }, ext);
    if (placed.warning) (result.warnings ??= []).push(placed.warning);
    if (placed.notice) (result.warnings ??= []).push(placed.notice);
    // A name the node ships is refused BEFORE the lib write below. Install never
    // replaces a record (createCortexExtension throws on a collision), but it does replace lib
    // bytes, so without this the refusal arrives after the damage. No operator bypass: an operator
    // gains nothing here except the ability to overwrite those bytes.
    if (placed.takenByOther) {
        return refuse(403, 'FORBIDDEN', 'Not your extension');
    }
    // The same answer the insert below gives for a name this owner already holds, decided here so it
    // comes before the lib-content question: install never replaces, so for a duplicate the missing
    // bytes are not the thing to fix. The insert stays the race-proof check for the name.
    if (placed.existing) {
        return refuse(409, 'CONFLICT', `Extension "${ext.name}" is already installed`);
    }
    // A name the node ships is the node's own even while it has no record (secaudit2026oct22).
    const reserved = reservedNameRefusal(ext.name, caller);
    if (reserved) return { ok: false, refusal: reserved };
    // A name with the node's prefix is kept for what the node ships next (component-name-prefix.ts).
    const prefixed = await nodePrefixRefusal(storage, 'cortex', ext.name, caller);
    if (prefixed) return { ok: false, refusal: prefixed };

    // Every lib component must arrive WITH its bytes. This read only `libs`, so a request that spelled
    // it `lib`, or a ZIP with the file outside libs/, answered 201 and recorded a component with
    // nothing behind it: the node called the cortex installed and the app 404ed on the script tag.
    // Refused here, before the record is claimed, so a refusal leaves nothing written.
    const missing = libsWithoutContent(ext.components, libs);
    if (missing.length) {
        return refuse(400, 'INVALID_MANIFEST', missingLibsMessage(missing), {
            errors: missing.map(f => `lib "${f}" has no content in libs`),
            warnings: result.warnings,
        });
    }

    // The publish gate (plan doc-mvcn6c7e4e5q, V4), the last question before the first write.
    const ask = cortexPublishAsk(deps, input.publishGate, undefined, ext.visibility);
    if (ask?.kind === 'refused') return refuse(ask.status, ask.code, ask.message);
    if (ask) ext.visibility = 'private';
    // The ceiling once more, now with the name reserved with the count: two installs at the same
    // moment both passed the count above at the last free place (quota/install-quotas.ts; F-5b86eef8f8).
    const lastPlace = await cortexInstallRefusal({ storage, config }, true, who, { reserve: ext.name });
    if (lastPlace) return refuse(lastPlace.status, lastPlace.code, lastPlace.message);

    // Claim the name FIRST, then write the bytes. The read above cannot settle who holds a name that
    // is being written at the same moment, and the node writes several itself: seedBundledCortexes
    // installs the thirteen bundled packs at boot without awaiting, so for a few hundred
    // milliseconds after the port opens a pack has no record yet. An install aimed at that pack in
    // that window read "free", wrote its own JavaScript under the pack's name, and only then
    // collided on the insert and answered 409 CONFLICT, leaving the node serving the caller's bytes
    // for a name it did not win. The insert is the only check that cannot be raced, so it goes
    // first: a collision now refuses with nothing written.
    let record: CortexExtensionRecord;
    try {
        const made = await createPlacedCortex(deps, { owner: caller.ownerName, operator: caller.isOperator }, ext, accounts,
            input.restoreAs && { partsFollowVisibility: input.restoreAs.partsFollowVisibility });
        if (!made.ok) return refuse(made.status, made.code, made.message);
        record = made.record;
        if (made.notice) (result.warnings ??= []).push(made.notice);
    } catch (e: unknown) {
        return accountGoneRefusal(e, storage, ext.name);
    }

    // A name an erasure or a settlement freed: the apps that loaded the earlier holder's library ask
    // their owner first (cortex-holder-change.ts), then the released row is settled.
    await noteCortexHolderChange(deps, record, caller.gaii);
    await settleReclaimed(storage, 'cortex', record.name);
    try {
        await accounts.write(async () => {
            for (const [filename, content] of Object.entries(libs)) {
                await storage.setCortexLibFile(ext.name, filename, content);
            }
        });
        // Every version is kept, this first one too, so `name@<version>` keeps serving it after an update.
        await accounts.write(() => snapshotCortexVersion(storage, record, libs, caller.gaii)).catch(err => {
            if (err instanceof AccountGoneError) throw err;
            logger.warn('installCortex: version not kept', { name: ext.name, version: ext.version, error: String(err) });
        });
    } catch (e) {
        return accountGoneRefusal(e, storage, ext.name);
    }

    // What the libraries call (extensions) goes into the dependency map from the bytes just stored.
    await refreshCortexDependencies(storage, ext.name, ext.version, libs)
        .catch(err => logger.warn('installCortex: dependency map not refreshed', { name: ext.name, error: String(err) }));

    emitChange('cortex');
    const asked = await fileCortexAsk(deps, input.publishGate, ask, record);
    return { ok: true, value: { record, warnings: result.warnings, asked } };
}

/**
 * Activate a cortex: materialise its components and record what was created.
 *
 * The artifacts list is the only record of what activation put on the node, and deactivation and
 * uninstall both read it to know what to remove. Flipping the status without it produces a cortex
 * that claims to be active with nothing behind it, and a later teardown with nothing to find.
 */
export async function activateCortex(
    deps: CortexDeps,
    caller: CortexCaller,
    name: string,
): Promise<CortexOutcome<CortexActivationResult>> {
    // `<owner>/<name>`, the alias of a bare record, or a bare name read for the caller, own first.
    const found = await findCortex(deps.storage, name, caller.ownerName, 'manage');
    if (!found) return { ok: false, refusal: missingCortex(name) };
    // One change of a cortex at a time, on the record read inside (one-at-a-time.ts).
    return cortexOneAtATime(deps, found.name, () => activateFound(deps, caller, name, found.name));
}

async function activateFound(
    deps: CortexDeps, caller: CortexCaller, name: string, stored: string,
): Promise<CortexOutcome<CortexActivationResult>> {
    const { storage, config } = deps;
    const ext = await storage.getCortexExtension(stored);
    if (!ext) return { ok: false, refusal: missingCortex(name) };
    const notYours = notYoursRefusal(caller, ext, name, config.nodeId);
    if (notYours) return { ok: false, refusal: notYours };
    const accounts = await accountsNow(storage, caller.gaii, [ext.installedBy]);

    if (ext.status === 'active') {
        emitChange('cortex');
        return { ok: true, value: { extension: ext, activatedAt: ext.activatedAt, alreadyActive: true } };
    }

    const off = featureOff(config, 'cortex');
    if (off) return refuse(off.status, off.code, off.message, off.details);

    // Refused here with its status and code, before anything is written: activateExtension asks the
    // same question again and can only throw (QA audit S7-01, the schema lock rule).
    const refused = await activationRefusal(ext, config, storage, caller.gaii, caller.isOperator);
    if (refused) return refuse(refused.status, refused.code, refused.message);

    let artifacts: CortexActivationArtifacts;
    try {
        artifacts = await activateExtension(ext, config, storage, { ...caller, accounts }, caller.isOperator);
    } catch (err) {
        // Another request took the account's last places for locks since the question above; nothing was written.
        if (err instanceof SchemaLockLimitError) return refuse(err.refusal.status, err.refusal.code, err.refusal.message);
        throw err;
    }
    const activatedAt = new Date().toISOString();
    await storage.updateCortexExtension(ext.name, {
        status: 'active',
        activatedAt,
        activationArtifacts: artifacts,
    });

    emitChange('cortex');
    return { ok: true, value: { extension: ext, activatedAt, artifacts, alreadyActive: false } };
}

/**
 * Deactivate a cortex: remove the schemas, prompts, ontologies, actions and boards it materialised,
 * and clear the record of them. Seed-data and lib files survive a deactivation, so their entries
 * are carried forward; uninstall is what removes those.
 */
export async function deactivateCortex(
    deps: CortexDeps,
    caller: CortexCaller,
    name: string,
): Promise<CortexOutcome<CortexDeactivationResult>> {
    // `<owner>/<name>`, the alias of a bare record, or a bare name read for the caller, own first.
    const found = await findCortex(deps.storage, name, caller.ownerName, 'manage');
    if (!found) return { ok: false, refusal: missingCortex(name) };
    return cortexOneAtATime(deps, found.name, () => deactivateFound(deps, caller, name, found.name));
}

async function deactivateFound(
    deps: CortexDeps, caller: CortexCaller, name: string, stored: string,
): Promise<CortexOutcome<CortexDeactivationResult>> {
    const { storage } = deps;
    const ext = await storage.getCortexExtension(stored);
    if (!ext) return { ok: false, refusal: missingCortex(name) };
    const notYours = notYoursRefusal(caller, ext, name, deps.config.nodeId);
    if (notYours) return { ok: false, refusal: notYours };

    if (ext.status === 'inactive') {
        emitChange('cortex');
        return { ok: true, value: { extension: ext, alreadyInactive: true } };
    }

    await deactivateExtension(ext, storage, caller);

    await storage.updateCortexExtension(ext.name, {
        status: 'inactive',
        activatedAt: undefined,
        activationArtifacts: {
            schemaKeys: [],
            promptKeys: [],
            actionIds: [],
            boardIds: [],
            seedDataKeys: ext.activationArtifacts.seedDataKeys,  // preserve
            ...keptPartsHolders(ext),
            ontologyKeys: [],
            libFiles: ext.activationArtifacts.libFiles,  // preserve
        },
    });

    emitChange('cortex');
    return { ok: true, value: { extension: ext, alreadyInactive: false } };
}

/**
 * The app refs the dependency map records as loading this cortex, under every address that reaches
 * the record: its stored name, the `<holder>/<name>` alias of a bare record (`system/<name>` for a
 * shipped one), and the bare short name of a namespaced record when a bare address reaches it
 * (services/component-address/address.ts). A pinned edge (`<name>@1.2.0`) is recorded under the name, so it
 * is counted too: removeCortex drops the kept versions with the record.
 */
async function appsLoadingCortex(storage: Storage, ext: CortexExtensionRecord): Promise<string[]> {
    const short = shortNameOf(ext.name);
    const holder = isNodeSeedLock(ext.installedBy) || ext.installedBy === SYSTEM_NAMESPACE ? SYSTEM_NAMESPACE : ext.installedBy;
    const aliases = short === ext.name ? [`${holder}/${short}`] : [short];
    const names = [ext.name];
    for (const alias of aliases) {
        // Only an address that the lib route would serve from this record counts as this record's.
        if ((await findCortex(storage, alias))?.name === ext.name) names.push(alias);
    }
    const refs = new Set<string>();
    for (const n of names) {
        for (const app of (await dependentsOf(storage, 'cortex', n)).apps) refs.add(appRef(app.owner, app.filename));
    }
    return [...refs];
}

/**
 * The refusal of an uninstall while apps load the cortex: the count over everyone, the names only of
 * the apps the caller's own app listing shows (visibleAppRefs, as the cortex list's `used_by`).
 */
async function inUseRefusal(deps: CortexDeps, caller: CortexCaller, ext: CortexExtensionRecord, refs: string[]): Promise<{ ok: false; refusal: CortexRefusal }> {
    const { visible } = await visibleAppRefs(deps.storage, `${caller.ownerName}@${deps.config.nodeId}`);
    const named = refs.filter(r => visible.has(r)).sort();
    const hidden = refs.length - named.length;
    const shown = named.slice(0, 8);
    const list = [
        ...shown,
        ...(named.length > shown.length ? [`${named.length - shown.length} more`] : []),
        ...(hidden ? [`${hidden} you cannot see`] : []),
    ].join(', ');
    return refuse(409, 'CORTEX_IN_USE',
        `The cortex "${ext.name}" is loaded by ${refs.length} published app${refs.length === 1 ? '' : 's'} (${list}), and deleting it stops ${refs.length === 1 ? 'that app' : 'those apps'} from loading it. Move them to another library first, or delete with force: true.`,
        { apps: refs.length, app_names: shown });
}

/**
 * Uninstall a cortex: the ownership question, then whether published apps still load it (refused
 * 409 CORTEX_IN_USE unless `force`), then removeCortex, which removes the seed data under whichever
 * principal of the installing account activated the cortex.
 */
export async function deleteCortex(
    deps: CortexDeps,
    caller: CortexCaller,
    name: string,
    opts: { force?: boolean } = {},
): Promise<CortexOutcome<{ name: string }>> {
    const { storage } = deps;

    // `<owner>/<name>`, the alias of a bare record, or a bare name read for the caller, own first.
    const ext = await findCortex(storage, name, caller.ownerName, 'manage');
    if (!ext) return { ok: false, refusal: missingCortex(name) };
    const notYours = notYoursRefusal(caller, ext, name, deps.config.nodeId);
    if (notYours) return { ok: false, refusal: notYours };
    // Asked before anything is removed: an app that loads the library answers 404 on its lib address
    // once the record is gone, and the kept versions a pinned app loads go with it.
    if (!opts.force) {
        const refs = await appsLoadingCortex(storage, ext);
        if (refs.length) return inUseRefusal(deps, caller, ext, refs);
    }

    await removeCortex(storage, ext, caller);
    // A request waiting to make it public names content that is gone, and an install again may take
    // the same version: settle it, so its approval publishes nothing written after it.
    await settleRequestsForRemovedTarget(deps, accountGhii(ext.installedBy, deps.config.nodeId), 'cortex', { name: ext.name }, `the cortex library ${ext.name}`);
    return { ok: true, value: { name: ext.name } };
}

/**
 * Take one cortex off the node, the one way it is done: an active cortex is taken down first
 * (deactivateExtension, so the actions, boards, schema locks, prompts and ontologies its activation
 * made go), then the seed-data memory it wrote, every lib file the record names (the manifest's lib
 * components and the files its artifacts list), the record, its dependency edges and its kept
 * versions. Returns whether a record was deleted.
 *
 * It asks no ownership question: each caller has answered it. deleteCortex answers it for the HTTP
 * and MCP uninstall; the package registrar (services/component/registrar.ts deleteComponent) removes
 * a cortex it installed, when the package goes or an install that failed later is rolled back.
 */
export async function removeCortex(
    storage: Storage,
    ext: CortexExtensionRecord,
    actor: CortexActor,
): Promise<boolean> {
    const { name } = ext;
    if (ext.status === 'active') {
        await deactivateExtension(ext, storage, actor);
    }

    // Uninstall removes seed-data; deactivation deliberately does not. An activation wrote each seed
    // record under the principal that activated the cortex, which is any principal of the installing
    // account (services/owner-scope/owner-identity.ts accountPrincipals). A seed key is an ordinary key
    // (`recipes.welcome`), so under the principals other than the bare account name only a record
    // this cortex seeded goes: the activation tags it `seed-data` and the cortex's name. Of a cortex whose
    // parts take its visibility, a private seed the person changed since is their own record and stays
    // (parts.ts seedUntouched), and so does one an operator who activated the cortex changed.
    const { seedDataKeys: seedKeys, partsHolders = [] } = ext.activationArtifacts;
    const others = seedKeys.length > 0
        ? new Set([...partsHolders, ...await accountPrincipals(storage, ext.installedBy)].filter(p => p !== ext.installedBy)) : [];
    const installer = localAccountName(ext.installedBy);
    for (const key of seedKeys) {
        await storage.deleteMemory(ext.installedBy, key);
        for (const owner of others) {
            const seeded = await storage.getMemory(owner, key);
            if (!seeded?.tags?.includes('seed-data') || !seeded.tags.includes(name)) continue;
            const ofAccount = localAccountName(owner) === installer && (!ext.partsFollowVisibility || seeded.visibility === 'public');
            if (ofAccount || seedUntouched(seeded, name, ext)) await storage.deleteMemory(owner, key);
        }
    }

    const libFiles = new Set(ext.activationArtifacts.libFiles);
    for (const comp of ext.components) {
        if (comp.type === 'lib') libFiles.add(comp.filename);
    }
    for (const file of libFiles) {
        await storage.deleteCortexLibFile(name, file);
    }

    // A plain address that reaches this `<owner>/<name>` moves to the next account's library: the apps that
    // loaded this one are written down while the record is there, and their owners are asked (holder-change.ts).
    const short = shortNameOf(name);
    const nodeId = currentNodeId();
    if (nodeId && short !== name && (await findCortex(storage, short))?.name === name) {
        await noteCortexHolderLeft(storage, nodeId, short, ext.installedBy);
    }
    const removed = await storage.deleteCortexExtension(name);
    // A bare name stays its holder's: written down so only they install under it again
    // (services/component-address/address.ts).
    if (removed) await releaseName(storage, 'cortex', name, ext.installedBy, ext.nameSince);
    // The place its install reserved is free at once (quota/install-quotas.ts).
    await releaseInstallReservation(storage, 'cortex', name)
        .catch(err => logger.warn('removeCortex: install reservation not freed', { name, error: String(err) }));
    await forgetDependencies(storage, 'cortex', name)
        .catch(err => logger.warn('removeCortex: dependency map not cleared', { name, error: String(err) }));
    await forgetVersions(storage, 'cortex', name)
        .catch(err => logger.warn('removeCortex: kept versions not dropped', { name, error: String(err) }));

    emitChange('cortex');
    return removed;
}
