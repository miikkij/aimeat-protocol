/**
 * @file src/services/app-tools-record/manifest-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which tool manifest a name stands for, and the public manifest as an invoke reads it. The
 *   hint an APP_TOOLS_NOT_FOUND answer carries is in manifest-hint.ts.
 * @structure resolveToolManifestId · loadPublicToolManifest
 * @usage const manifest = await loadPublicToolManifest(storage, config, ownerName, filename, reader);
 * @version-history
 *   2026-12-30 — loadPublicToolManifest asks the closure and the custody of the app that a manifest kept
 *     under a name without `.html` belongs to (security review portion 98).
 *   2026-12-26 — appToolManifestIds is in manifest-hint.ts.
 *   2026-12-26 — loadPublicToolManifest takes who reads: an app only its owner opens has no tools for others.
 *   2026-12-16 — The manifest hint hands only the tool manifests to withoutHiddenToolManifests, which now
 *     reads an app for each workspace-links record too; the hint is the same.
 *   v1.5.0 — 2026-12-08 — loadPublicToolManifest answers state `custody` for an app in operator custody.
 *   v1.4.0 — 2026-12-07 — loadPublicToolManifest takes the node config: on a closed node the manifest
 *     at the signed-in level is the public one, and the hint lists those too.
 *   v1.3.0 — 2026-11-20 — resolveToolManifestId: the manifest a name without `.html` stands for, both
 *     MCP tools ask it. appToolManifestIds names the manifests nearest the name asked first, and
 *     without `.html`; the first twelve in the alphabet never named `lifecycle-central` for its owner.
 *   v1.2.0 — 2026-11-14 — loadPublicToolManifest: the invoke read both surfaces ask (unit 2b, B14).
 *   v1.1.0 — 2026-11-14 — Another account's hint leaves out the manifest of an app the operator hid (unit 2b, B12).
 *   v1.0.0 — 2026-11-13 — Initial (structure programme unit 2).
 */
import type { Storage } from '../../storage/interface.js';
import { appInCustody } from '../app-record/custody-gate.js';
import { appClosureOf } from '../app-access/access.js';
import { localAccountOf } from '../../utils/gaii.js';
import type { ContentAccess } from '../../config/visibility.js';
import { servedAsPublic } from '../closed-node-level.js';
import { appToolsKey, AppToolsDocSchema, type AppTool } from '../../models/app-tool-schemas.js';
import { appFilenameCandidates, findAppFilename, storedAppFilenames } from '../app-record/app-ref.js';

/**
 * The app id a tool manifest is read under, for a name a caller sent (`shop`, `shop.html`,
 * `owner/shop`): the owner's app or draft first (services/app-record/app-ref.ts), and when no app matches,
 * the first candidate that has a manifest, because a manifest may be written before its app is
 * published (services/app/tools-key.ts). A name nothing matches comes back as findAppFilename names it.
 */
export async function resolveToolManifestId(
    storage: Pick<Storage, 'appFilenamesAmong' | 'getMemory'>, ownerName: string, ownerGhii: string, ref: string,
): Promise<string> {
    const raw = String(ref ?? '').trim();
    // A manifest stored under the id exactly as given wins, whatever its shape: an id may itself hold
    // a slash (`alice/dup-app`), and the exact name always comes first (services/app-record/app-ref.ts).
    if (raw && await storage.getMemory(ownerGhii, appToolsKey(raw))) return raw;
    const found = await findAppFilename(storage, { ownerName }, raw);
    if (found.filename) return found.filename;
    if (found.foreign) return raw;
    for (const c of appFilenameCandidates(found.name)) {
        if (c !== raw && await storage.getMemory(ownerGhii, appToolsKey(c))) return c;
    }
    return found.name || raw;
}

/** An app's public tool manifest as an invoke reads it: absent (missing or not public), malformed, or its tools. */
export type PublicToolManifest =
    | { state: 'absent' }
    | { state: 'malformed' }
    | { state: 'ok'; tools: AppTool[] }
    /** The app is in operator custody: its tools answer nothing until an operator gives it on. */
    | { state: 'custody' };

/**
 * The public tool manifest of `ownerName`/`filename` for an invoke. POST .../webmcp/tools/:tool and
 * aimeat_app_tool_invoke both ask it, so a manifest that does not parse is INVALID_TOOL_MANIFEST on
 * both, as the checkout resolver and the extension purchase already answer it; the route answered it
 * as absent and the tool as malformed (structure programme 2026-11, unit 2b, B14).
 *
 * `reader` is the principal the manifest is read for (null for nobody signed in). The manifest of an app
 * only its owner opens (access 'owner') is absent to every principal but the owner's own.
 */
export async function loadPublicToolManifest(
    storage: Storage, config: { nodeId: string; contentAccess?: ContentAccess }, ownerName: string, filename: string,
    reader: string | null,
): Promise<PublicToolManifest> {
    if ((reader === null || localAccountOf(reader) !== ownerName)
        && (await appClosureOf(storage, { ownerName, filename }))?.ownerOnly) return { state: 'absent' };
    // The manifest may be kept under the app's name without `.html`; the custody is the app's.
    const [stored] = await storedAppFilenames(storage, [{ ownerName, filename }]);
    if (await appInCustody(storage, config.nodeId, `${ownerName}/${stored}`)) return { state: 'custody' };
    const rec = await storage.getMemory(`${ownerName}@${config.nodeId}`, appToolsKey(filename));
    // On a closed node the manifest a public write stored at the signed-in level is the public one.
    if (!rec || !servedAsPublic(config, rec.visibility)) return { state: 'absent' };
    const parsed = AppToolsDocSchema.safeParse(rec.value);
    return parsed.success ? { state: 'ok', tools: parsed.data.tools } : { state: 'malformed' };
}
