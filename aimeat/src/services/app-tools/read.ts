/**
 * @file src/services/app-tools/read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Read an app's sellable tool manifest (apps.{app}.tools), or one tool of it, as the
 *   caller may see it: the caller's own account always, another owner's only when the record is
 *   served as public and the app is not hidden from the caller. The owner is named the ways the tool
 *   catalog promises: a bare name (`alice`), a GHII (`alice@node`), `user:alice`, or as the owner part
 *   of the app reference (`alice/shop`). One function for the node MCP tool aimeat_app_tools_get and
 *   GET /v1/commerce/app-tools/:app_id, which the CLI and connector tool call.
 * @structure readAppTools(deps, caller, input) → AppToolsReadResult
 * @usage const r = await readAppTools({ storage, config }, { owner, auth }, { appRef, owner, tool });
 * @version-history
 *   2026-12-14 — Initial. Moved out of mcp/commerce.ts. The CLI tool read the memory record itself:
 *     it refused a bare owner name and answered `alice/shop` with the caller's own manifest.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appToolsKey } from '../../models/app-tool-schemas.js';
import { toolsManifestHiddenFrom } from '../app/tools-manifest-reach.js';
import { servedAsPublic } from '../closed-node-level.js';
import { appDisplayName, appOwnerName, splitAppRef } from '../app/app-ref.js';
import { appToolManifestIds, resolveToolManifestId } from './manifest-read.js';
import { pickManifestTool } from './one-tool.js';

/** Who reads: the caller's account name and the session it acts in (for the hidden-app rule). */
export interface AppToolsReader {
    owner: string;
    auth: Parameters<typeof toolsManifestHiddenFrom>[4]['auth'];
}

export interface AppToolsReadInput {
    /** `shop`, `shop.html` or `alice/shop`. */
    appRef: string;
    /** The app's owner, in any of the forms above; default the owner in appRef, else the caller. */
    owner?: string;
    /** One tool's name: the answer holds that tool alone. */
    tool?: string;
}

export type AppToolsReadResult =
    | { ok: true; data: { app: string; visibility: string; manifest?: unknown; tool?: unknown } }
    | { ok: false; status: number; code: 'APP_TOOLS_NOT_FOUND' | 'TOOL_NOT_FOUND'; message: string };

export async function readAppTools(
    deps: { storage: Storage; config: AimeatConfig },
    reader: AppToolsReader,
    input: AppToolsReadInput,
): Promise<AppToolsReadResult> {
    const { storage, config } = deps;
    // `owner/name` in appRef names the owner when no owner is given; `user:alice` (a skill ref's
    // owner part) names `alice` (services/app/app-ref.ts appOwnerName).
    const prefixed = splitAppRef(input.appRef);
    const targetOwner = appOwnerName(input.owner ?? prefixed.owner ?? reader.owner);
    const holder = `${targetOwner}@${config.nodeId}`;
    // `lifecycle-central`, `lifecycle-central.html` and `owner/lifecycle-central` all name the stored
    // app; the manifest key carries the stored filename.
    const appId = await resolveToolManifestId(storage, targetOwner, holder, input.appRef);
    const rec = await storage.getMemory(holder, appToolsKey(appId));
    // Another owner's manifest is read only when it is PUBLIC: a private manifest reads the same as a
    // missing one (the WebMCP listing gate). The manifest of an app the operator hid reads as missing
    // too, for anyone but its account and the operator (services/app/tools-manifest-reach.ts).
    const hidden = rec ? await toolsManifestHiddenFrom(storage, config, rec.ownerGaii, rec.key, { owner: reader.owner, auth: reader.auth }) : false;
    const own = targetOwner === reader.owner;
    if (!rec || hidden || (!own && !servedAsPublic(config, rec.visibility))) {
        // Name the manifests this owner DOES publish, nearest the name asked first, without `.html`:
        // an agent told only "not found" went off to download the app's HTML to work out what it does.
        const near = await appToolManifestIds(storage, holder, own, config, input.appRef);
        const hint = near.length ? ` This owner publishes tool manifests for: ${near.join(', ')}.` : '';
        return {
            ok: false, status: 404, code: 'APP_TOOLS_NOT_FOUND',
            message: `app "${targetOwner}/${appDisplayName(prefixed.name)}" declares no ${own ? '' : 'public '}tool manifest.${hint}`,
        };
    }
    const app = `${targetOwner}/${appId}`;
    if (input.tool) {
        // One tool's entry: what a caller needs before one call, without every other tool of the app.
        const picked = pickManifestTool(rec.value, input.tool);
        if (!picked.ok) {
            return {
                ok: false, status: 404, code: 'TOOL_NOT_FOUND',
                message: `no tool "${input.tool}" on app "${targetOwner}/${appDisplayName(appId)}". Its tools: ${picked.names.join(', ') || 'none'}.`,
            };
        }
        return { ok: true, data: { app, visibility: rec.visibility, tool: picked.tool } };
    }
    return { ok: true, data: { app, visibility: rec.visibility, manifest: rec.value } };
}
