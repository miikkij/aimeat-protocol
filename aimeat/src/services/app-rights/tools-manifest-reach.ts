/**
 * @file src/services/app-rights/tools-manifest-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read the public records an app keeps in its owner's namespace when the app is
 *   closed to the reader: its tool manifest, its description for AIs and its config when the operator
 *   hid it or only its owner opens it, and its workspace links then and behind an access code.
 *
 *   THE TOOL MANIFEST. An app's sellable tool manifest is the public memory record
 *   `apps.<filename>.tools` of its owner. The catalogue leaves an operator-hidden app's tools out
 *   (commerce/app-tool-catalog.ts, secaudit2026oct22) and the WebMCP listing answers 404 for it, but
 *   the record itself still went to anybody on GET /v1/memory/:gaii/:key, aimeat_memory_read_public,
 *   aimeat_app_tools_get and the key list of GET /v1/memory/discover (structure programme 2026-11,
 *   unit 2b, B12; developer approval 2026-11-14).
 *
 *   THE WORKSPACE LINKS. An install writes the ids of the workspaces it made for an app under
 *   `apps.<filename>.workspaces`, public so the app finds them for whoever opens it
 *   (services/app/workspaces.ts). The app reads them through GET /v1/apps/:owner/:filename/config,
 *   which gives them for an app behind an access code only to its owner, an operator and a caller with
 *   the code or the unlock token (services/app/config.ts). The record itself went to anybody on the
 *   memory reads above, so the code kept nothing (decision 2026-12-17,
 *   decision-a-coded-app-s-workspace-links-answer-only-its-owner-and-an-o).
 *
 *   THE DESCRIPTION FOR AIS AND THE CONFIG (`.agentface`, `.config`) say what the app is. The app's own
 *   routes answer 404 for a closed app, so the records do too. Its data map is not decided here: the
 *   record becomes private when the app is closed (services/data-map/data-map-store.ts closeMapWithApp).
 *
 *   AN APP ONLY ITS OWNER OPENS (access 'owner') keeps every one of these records the same way.
 *
 *   AN APP THAT OPENS FOR SOME (access 'signed-in' or 'organism:<id>', or an access code) keeps its tool
 *   manifest from the people it does not open for: their names and descriptions say what the app does. It
 *   answers the people its `access` admits, and behind a code the people with a relation to the app
 *   (stranger-gate.ts knowsApp), because no read here carries the code. Anybody else gets the tools the
 *   owner sells and only those (isToolForSale), so a buyer still finds and calls them; with none for
 *   sale the record is absent. The holder of a contract or a grant in force reads the tools it covers,
 *   for sale or not, also when the operator hid the app (Jouni, 2026-12-27).
 *   Only the listing changes: a call of a tool is decided where it is made.
 *   A server that the owner named in a federation consent receives the record under that consent
 *   (services/memory/replication.ts federationConsentCovers), which is the owner's own word.
 *
 *   THE RULE. Each record answers as absent to everyone but the app's own account (the owner and
 *   the owner's agents) and the operator, whose pass writes the operator trail. Any other record, the
 *   records of an app that is not closed and the links of an app without a code are decided by their
 *   own rules.
 * @structure appOfToolsKey(key) · appRecordOfKey(key) · toolsManifestHiddenFrom(storage, config, ownerGaii, key, reader) · appRecordFor(storage, config, record, reader) ·
 *   toolsReadableBy(storage, config, app, tools, reader) · appsKeptFrom(storage, apps, reader) ·
 *   withoutHiddenToolManifests(storage, rows, reader)
 * @usage const shown = await appRecordFor(storage, config, record, { owner, auth }); if (!shown) return notFound();
 * @version-history
 *   2026-12-30 — A record kept under the app's name without `.html` follows the app that name stands for
 *     (services/app-record/app-ref.ts): the closure, the audience and the code were asked of the exact
 *     name, which no app has (security review portion 98).
 *   2026-12-27 — The holder of a contract in force reads the tools it covers, and toolsReadableBy() asks
 *     the same rule for an answer that names a tool's fields.
 *   2026-12-26 — An app for one organism without a code no longer answers a listed person outside it.
 *   2026-12-26 — The tool manifest of an app that opens for signed-in people, for one organism or with a
 *     code answers those people, and anybody else only with the tools for sale. The reads ask appRecordFor,
 *     and the lists take the reader's session. toolsManifestHiddenFrom stays for the calls of a tool.
 *   2026-12-26 — Every record of an app only its owner opens answers as absent to others, and the
 *     description for AIs and the config follow the rule of the tool manifest.
 *   2026-12-16 — The workspace links `apps.<filename>.workspaces` of an app behind an access code answer
 *     as absent to anyone but its owner and an operator, through the same two functions (decision
 *     2026-12-17).
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, B12).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { GatedApp } from '../../storage/types/app-gates.js';
import { isNodeAccount } from '../audience.js';
import { readEntitlementForCall } from '../metered/entitlements.js';
import { appClosedNow, appClosureOf, mayOpenApp } from '../app-access/access.js';
import { accountAppReader } from '../app-access/read-gate.js';
import { knowsApp } from './stranger-gate.js';
import { setToolsReadable } from '../app-record/tools-readable.js';
import { closedAppsNamed, storedAppFilenames } from '../app-record/app-ref.js';
import { KEEP_HOT } from '../account/events.js';
import { appToolsKey, isToolForSale } from '../../models/app-tool-schemas.js';
import { localAccountName } from '../../utils/gaii.js';
import { operatorOverride, type OperatorAuth } from '../operator/override.js';

/** The app filename a key `apps.<filename>.tools` names, or null for any other key. */
export function appOfToolsKey(key: string): string | null {
    const m = /^apps\.(.+)\.tools$/.exec(key);
    return m ? m[1]! : null;
}

/** The records of an app this file decides, by the last part of their key. */
type AppRecordKind = 'tools' | 'workspaces' | 'agentface' | 'config';

/** The app record a key names and which one. */
export function appRecordOfKey(key: string): { filename: string; kind: AppRecordKind } | null {
    const m = /^apps\.(.+)\.(tools|workspaces|agentface|config)$/.exec(key);
    return m ? { filename: m[1]!, kind: m[2] as AppRecordKind } : null;
}

/** Who reads: the account the caller acts in (null for nobody signed in) and the session for the operator's pass. */
export interface ManifestReader { owner: string | null | undefined; auth: OperatorAuth | null | undefined }

/** Is the app closed for this record: hidden by the operator, opened by its owner only, or, for its workspace links, behind a code? */
async function appClosedFor(storage: Storage, ownerName: string, named: { filename: string; kind: AppRecordKind }): Promise<boolean> {
    if (await appClosedNow(storage, { ownerName, filename: named.filename })) return true;
    if (named.kind !== 'workspaces') return false;
    const [filename] = await storedAppFilenames(storage, [{ ownerName, filename: named.filename }]);
    return !!(await storage.getAppByOwnerName(ownerName, filename!))?.accessCode;
}

/**
 * True when `key` of `ownerGaii` is a record of an app that is closed for it (appClosedFor), and
 * `reader` is neither that app's account nor the operator. A call of a tool asks this
 * (services/app-tools/hidden-app.ts): an app that opens for some does not refuse a call here.
 */
export async function toolsManifestHiddenFrom(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>,
    ownerGaii: string, key: string, reader: ManifestReader,
): Promise<boolean> {
    const named = appRecordOfKey(key);
    if (!named) return false;
    const ownerName = localAccountName(ownerGaii);
    if (!ownerName || reader.owner === ownerName) return false;
    if (!(await appClosedFor(storage, ownerName, named))) return false;
    const admitted = !!reader.auth && await operatorOverride(storage, config, reader.auth,
        { ownerOf: ownerGaii, area: 'app', action: 'read', subject: `${named.filename} ${named.kind}` });
    return !admitted;
}

/** Does this app, which not everybody may open, keep its tools from the reader? Its owner's account is the caller's to pass. */
async function gatedFrom(storage: Storage, app: GatedApp, reader: ManifestReader | null): Promise<boolean> {
    const auth = reader?.auth;
    // The app's own setting alone: what the node's content access adds is decided where the record is read.
    if (!app.coded) return !(await mayOpenApp(storage, {}, { ...app, access: app.access ?? undefined }, auth));
    return !auth || !(await knowsApp(storage, app, app, accountAppReader(auth, reader.owner ?? '')));
}

/** An app as one string: neither an account name nor a filename holds a NUL. */
export const appPairKey = (ownerName: string, filename: string): string => `${ownerName}\u0000${filename}`;

/**
 * Which of `apps` keep their tools from the reader because they open for some people only (appPairKey of
 * the name asked by); the reader's own apps never. `reader` null is nobody: a list anyone reads.
 */
export async function appsKeptFrom(
    storage: Storage, apps: Array<{ ownerName: string; filename: string }>, reader: ManifestReader | null,
): Promise<Set<string>> {
    const asked = apps.filter(a => !reader?.owner || a.ownerName !== reader.owner);
    if (asked.length === 0) return new Set();
    const stored = await storedAppFilenames(storage, asked);
    const gated = await storage.findGatedApps(asked.map((a, i) => ({ ownerName: a.ownerName, filename: stored[i]! })));
    const kept = new Set((await Promise.all(gated.map(async a => (await gatedFrom(storage, a, reader) ? [appPairKey(a.ownerName, a.filename)] : [])))).flat());
    return new Set(asked.flatMap((a, i) => (kept.has(appPairKey(a.ownerName, stored[i]!)) ? [appPairKey(a.ownerName, a.filename)] : [])));
}

/** Does the reader's account hold a contract or a grant for this tool that has not ended? A paused or used-up one still stands. */
async function holdsContract(
    storage: Storage, nodeId: string, app: { ownerName: string; filename: string }, tool: unknown, reader: ManifestReader,
): Promise<boolean> {
    const name = (tool as { name?: unknown }).name;
    if (typeof name !== 'string' || !reader.owner || !isNodeAccount(reader.auth)) return false;
    const held = await readEntitlementForCall(storage, `${reader.owner}@${nodeId}`, `apptool:${app.ownerName}/${app.filename}`, name, app.ownerName);
    return !!held && held.state !== 'revoked';
}

/**
 * A tool manifest with only the tools a person the app is closed to may read, or null when there is
 * none: the ones they hold a contract for, and the ones the owner sells unless `heldOnly`.
 */
async function withToolsToRead(
    storage: Storage, nodeId: string, app: { ownerName: string; filename: string }, value: unknown, reader: ManifestReader, heldOnly: boolean,
): Promise<Record<string, unknown> | null> {
    const doc = value as { tools?: unknown } | null;
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.tools)) return null;
    const listed = doc.tools.filter(t => !!t && typeof t === 'object');
    const shown = await Promise.all(listed.map(async t => (!heldOnly && isToolForSale(t)) || await holdsContract(storage, nodeId, app, t, reader)));
    const tools = listed.filter((_, i) => shown[i]);
    return tools.length ? { ...doc, tools } : null;
}

/**
 * The tools of an app's manifest that `reader` may read the description of, for an answer that names
 * their fields and is not the record itself: a refused call and a skill's field check. appRecordFor's rule.
 */
export async function toolsReadableBy<T extends { name?: unknown }>(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>,
    app: { ownerName: string; filename: string }, tools: T[], reader: ManifestReader,
): Promise<T[]> {
    const shown = await appRecordFor(storage, config,
        { key: appToolsKey(app.filename), ownerGaii: `${app.ownerName}@${config.nodeId}`, value: { tools } }, reader);
    return shown ? (shown.value as { tools: T[] }).tools : [];
}

// The skill check asks the same rule through tools-readable.ts, which says why it does not import this file.
setToolsReadable((storage, config, app, tools, account) => toolsReadableBy(storage, { accountEventWindow: KEEP_HOT, ...config }, app, tools,
    { owner: account, auth: account ? { sub: account, owner: account, roles: ['owner'] } : null }));

/**
 * The record as `reader` may read it: null when it is a record of an app that is closed for it
 * (appClosedFor), the tools for sale when it is the tool manifest of an app that does not open for the
 * reader, and otherwise the record itself. The app's account and the operator read it whole. The holder
 * of a contract in force also reads the tools it covers, except in an app only its owner opens, whose
 * tools answer no call from anybody else (services/app-tools-record/manifest-read.ts).
 */
export async function appRecordFor<T extends Pick<MemoryRecord, 'key' | 'ownerGaii' | 'value'>>(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>,
    record: T, reader: ManifestReader,
): Promise<T | null> {
    const named = appRecordOfKey(record.key);
    const ownerName = named ? localAccountName(record.ownerGaii) : '';
    if (!named || !ownerName || reader.owner === ownerName) return record;
    const closed = await appClosedFor(storage, ownerName, named);
    if (!closed && !(named.kind === 'tools' && (await appsKeptFrom(storage, [{ ownerName, filename: named.filename }], reader)).size)) return record;
    if (reader.auth && await operatorOverride(storage, config, reader.auth,
        { ownerOf: record.ownerGaii, area: 'app', action: 'read', subject: `${named.filename} ${named.kind}` })) return record;
    if (named.kind !== 'tools') return null;
    const app = { ownerName, filename: named.filename };
    if (closed && (await appClosureOf(storage, app))?.ownerOnly) return null;
    const value = await withToolsToRead(storage, config.nodeId, app, record.value, reader, closed);
    return value ? { ...record, value } as T : null;
}

/**
 * `rows` without the records of closed apps and without the tool manifests of apps that do not open for
 * the reader, for a key list that names other accounts' records (one read for the closed apps, one for
 * those that open for some, one app read per distinct app with workspace links). The reader's own
 * account keeps its own.
 */
export async function withoutHiddenToolManifests<T extends { ownerGaii: string; key: string }>(
    storage: Storage, rows: T[], reader: ManifestReader | null,
): Promise<T[]> {
    const named = rows
        .map(r => ({ row: r, rec: appRecordOfKey(r.key), ownerName: localAccountName(r.ownerGaii) }))
        .filter((x): x is { row: T; rec: NonNullable<ReturnType<typeof appRecordOfKey>>; ownerName: string } =>
            !!x.rec && !!x.ownerName && x.ownerName !== reader?.owner);
    if (named.length === 0) return rows;
    const closed = new Set((await closedAppsNamed(storage,
        named.map(x => ({ ownerName: x.ownerName, filename: x.rec.filename })),
    )).map(a => appPairKey(a.ownerName, a.filename)));
    const kept = await appsKeptFrom(storage, named.filter(x => x.rec.kind === 'tools').map(x => ({ ownerName: x.ownerName, filename: x.rec.filename })), reader);
    const coded = new Set<string>();
    const linked = [...new Map(named.filter(x => x.rec.kind === 'workspaces')
        .map(x => [appPairKey(x.ownerName, x.rec.filename), { ownerName: x.ownerName, filename: x.rec.filename }])).values()];
    const linkedFiles = await storedAppFilenames(storage, linked);
    await Promise.all(linked.map(async (a, i) => {
        if ((await storage.getAppByOwnerName(a.ownerName, linkedFiles[i]!))?.accessCode) coded.add(appPairKey(a.ownerName, a.filename));
    }));
    if (closed.size === 0 && coded.size === 0 && kept.size === 0) return rows;
    const drop = new Set(named.filter(x => {
        const app = appPairKey(x.ownerName, x.rec.filename);
        return closed.has(app) || (x.rec.kind === 'workspaces' && coded.has(app)) || (x.rec.kind === 'tools' && kept.has(app));
    }).map(x => x.row));
    return rows.filter(r => !drop.has(r));
}
