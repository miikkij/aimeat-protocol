/**
 * @file src/services/app/tools-manifest-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read two public records an app keeps in its owner's namespace when the app is
 *   closed to the reader: the tool manifest of an app the operator hid, and the workspace links of an
 *   app behind an access code.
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
 *   AN APP ONLY ITS OWNER OPENS (access 'owner') keeps both records the same way.
 *
 *   THE RULE. Either record answers as absent to everyone but the app's own account (the owner and
 *   the owner's agents) and the operator, whose pass writes the operator trail. Any other record, the
 *   manifest of an app that is not hidden and the links of an app without a code are decided by their
 *   own rules.
 * @structure appOfToolsKey(key) · appRecordOfKey(key) · toolsManifestHiddenFrom(storage, config,
 *   ownerGaii, key, reader) · withoutHiddenToolManifests(storage, rows, readerOwner)
 * @usage if (await toolsManifestHiddenFrom(storage, config, record.ownerGaii, record.key, { owner, auth })) return notFound();
 * @version-history
 *   2026-12-26 — Both records of an app only its owner opens answer as absent to others.
 *   2026-12-16 — The workspace links `apps.<filename>.workspaces` of an app behind an access code answer
 *     as absent to anyone but its owner and an operator, through the same two functions (decision
 *     2026-12-17).
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, B12).
 */
import type { AimeatConfig } from '../../config.js';
import type { AppRecord, Storage } from '../../storage/interface.js';
import { appClosedNow, appIsOwnerOnly } from './access.js';
import { localAccountName } from '../../utils/gaii.js';
import { operatorOverride, type OperatorAuth } from '../operator/override.js';

/** The app filename a key `apps.<filename>.tools` names, or null for any other key. */
export function appOfToolsKey(key: string): string | null {
    const m = /^apps\.(.+)\.tools$/.exec(key);
    return m ? m[1]! : null;
}

/** The app record a key names and which one: the tool manifest or the workspace links. */
export function appRecordOfKey(key: string): { filename: string; kind: 'tools' | 'workspaces' } | null {
    const m = /^apps\.(.+)\.(tools|workspaces)$/.exec(key);
    return m ? { filename: m[1]!, kind: m[2] as 'tools' | 'workspaces' } : null;
}

/** Who reads: the account the caller acts in (null for nobody signed in) and the session for the operator's pass. */
export interface ManifestReader { owner: string | null | undefined; auth: OperatorAuth | null | undefined }

/** Is the app closed for this record: hidden by the operator (tool manifest), behind a code (workspace
 *  links), or opened by its owner only (either)? */
async function appClosedFor(storage: Storage, ownerName: string, named: { filename: string; kind: 'tools' | 'workspaces' }): Promise<boolean> {
    if (named.kind === 'tools') return appClosedNow(storage, { ownerName, filename: named.filename });
    return linksClosed(await storage.getAppByOwnerName(ownerName, named.filename));
}

/** Are this app's workspace links for its owner and an operator only? */
const linksClosed = (app: AppRecord | null): boolean => !!app?.accessCode || appIsOwnerOnly(app);

/**
 * True when the record `key` of `ownerGaii` is the tool manifest of an app the operator hid, or the
 * workspace links of an app behind an access code, and `reader` is neither that app's account nor
 * the operator.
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

/**
 * `rows` without the tool manifests of apps the operator hid and the workspace links of apps behind
 * an access code, for a key list that names other accounts' records (one read for the hidden apps,
 * one app read per distinct app with workspace links). The reader's own account keeps its own.
 */
export async function withoutHiddenToolManifests<T extends { ownerGaii: string; key: string }>(
    storage: Storage, rows: T[], readerOwner: string | null | undefined,
): Promise<T[]> {
    const named = rows
        .map(r => ({ row: r, rec: appRecordOfKey(r.key), ownerName: localAccountName(r.ownerGaii) }))
        .filter((x): x is { row: T; rec: NonNullable<ReturnType<typeof appRecordOfKey>>; ownerName: string } =>
            !!x.rec && !!x.ownerName && x.ownerName !== readerOwner);
    if (named.length === 0) return rows;
    const appKey = (ownerName: string, filename: string) => `${ownerName}\u0000${filename}`;
    const closed = new Set<string>();
    const tools = named.filter(x => x.rec.kind === 'tools');
    if (tools.length > 0) {
        for (const a of await storage.findClosedApps(tools.map(x => ({ ownerName: x.ownerName, filename: x.rec.filename })))) {
            closed.add(`tools\u0000${appKey(a.ownerName, a.filename)}`);
        }
    }
    const coded = [...new Set(named.filter(x => x.rec.kind === 'workspaces').map(x => appKey(x.ownerName, x.rec.filename)))];
    await Promise.all(coded.map(async k => {
        const [ownerName, filename] = k.split('\u0000') as [string, string];
        if (linksClosed(await storage.getAppByOwnerName(ownerName, filename))) closed.add(`workspaces\u0000${k}`);
    }));
    if (closed.size === 0) return rows;
    const drop = new Set(named.filter(x => closed.has(`${x.rec.kind}\u0000${appKey(x.ownerName, x.rec.filename)}`)).map(x => x.row));
    return rows.filter(r => !drop.has(r));
}
