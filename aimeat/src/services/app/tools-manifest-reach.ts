/**
 * @file src/services/app/tools-manifest-reach.ts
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
 *   THE RULE. Each record answers as absent to everyone but the app's own account (the owner and
 *   the owner's agents) and the operator, whose pass writes the operator trail. Any other record, the
 *   records of an app that is not closed and the links of an app without a code are decided by their
 *   own rules.
 * @structure appOfToolsKey(key) · appRecordOfKey(key) · toolsManifestHiddenFrom(storage, config,
 *   ownerGaii, key, reader) · withoutHiddenToolManifests(storage, rows, readerOwner)
 * @usage if (await toolsManifestHiddenFrom(storage, config, record.ownerGaii, record.key, { owner, auth })) return notFound();
 * @version-history
 *   2026-12-26 — Every record of an app only its owner opens answers as absent to others, and the
 *     description for AIs and the config follow the rule of the tool manifest.
 *   2026-12-16 — The workspace links `apps.<filename>.workspaces` of an app behind an access code answer
 *     as absent to anyone but its owner and an operator, through the same two functions (decision
 *     2026-12-17).
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, B12).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appClosedNow } from './access.js';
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
    return named.kind === 'workspaces' && !!(await storage.getAppByOwnerName(ownerName, named.filename))?.accessCode;
}

/**
 * True when `key` of `ownerGaii` is a record of an app that is closed for it (appClosedFor), and
 * `reader` is neither that app's account nor the operator.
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
 * `rows` without the records of closed apps, for a key list that names other accounts' records (one
 * read for the closed apps, one app read per distinct app with workspace links). The reader's own
 * account keeps its own.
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
    const closed = new Set((await storage.findClosedApps(
        named.map(x => ({ ownerName: x.ownerName, filename: x.rec.filename })),
    )).map(a => appKey(a.ownerName, a.filename)));
    const coded = new Set<string>();
    const linked = [...new Set(named.filter(x => x.rec.kind === 'workspaces').map(x => appKey(x.ownerName, x.rec.filename)))];
    await Promise.all(linked.map(async k => {
        const [ownerName, filename] = k.split('\u0000') as [string, string];
        if ((await storage.getAppByOwnerName(ownerName, filename))?.accessCode) coded.add(k);
    }));
    if (closed.size === 0 && coded.size === 0) return rows;
    const drop = new Set(named.filter(x => closed.has(appKey(x.ownerName, x.rec.filename))
        || (x.rec.kind === 'workspaces' && coded.has(appKey(x.ownerName, x.rec.filename)))).map(x => x.row));
    return rows.filter(r => !drop.has(r));
}
