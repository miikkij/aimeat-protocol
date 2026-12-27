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
 *   2026-12-26 — The tools of an app that opens for some answer those people; anybody else gets the tools
 *     its owner sells, or the 404 (services/app-rights/tools-manifest-reach.ts appRecordFor).
 *   2026-12-26 — An app only its owner opens answers a stranger the same way.
 *   2026-12-25 — An unlisted app behind a code with no manifest answers a stranger as an unknown app
 *     (consumer accounts phase 1, row 7).
 *   2026-12-14 — A published app the reader may open that has no manifest answers ok with
 *     `publishes_tools: false`, an empty `tools` and a sentence, not 404 APP_TOOLS_NOT_FOUND, which read
 *     to a chat as a broken app. An unknown app, or a manifest private or hidden from the reader, keeps
 *     the 404.
 *   2026-12-14 — Initial. Moved out of mcp/commerce.ts. The CLI tool read the memory record itself:
 *     it refused a bare owner name and answered `alice/shop` with the caller's own manifest.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import type { AudienceAuth } from '../audience.js';
import { mayOpenApp } from '../app-access/access.js';
import { accountAppReader } from '../app-access/read-gate.js';
import { keptFromStranger } from '../app-rights/stranger-gate.js';
import { appToolsKey } from '../../models/app-tool-schemas.js';
import { appRecordFor, type ManifestReader } from '../app-rights/tools-manifest-reach.js';
import { servedAsPublic } from '../closed-node-level.js';
import { appDisplayName, appOwnerName, splitAppRef } from '../app-record/app-ref.js';
import { appToolManifestIds } from './manifest-hint.js';
import { resolveToolManifestId } from '../app-tools-record/manifest-read.js';
import { pickManifestTool } from './internal/one-tool.js';

/** Who reads: the caller's account name and the session it acts in (for the hidden-app rule). */
export interface AppToolsReader {
    owner: string;
    auth: ManifestReader['auth'];
}

export interface AppToolsReadInput {
    /** `shop`, `shop.html` or `alice/shop`. */
    appRef: string;
    /** The app's owner, in any of the forms above; default the owner in appRef, else the caller. */
    owner?: string;
    /** One tool's name: the answer holds that tool alone. */
    tool?: string;
}

/** What an app with no tool manifest answers: it works, and a chat has nothing to call in it. */
export interface NoAppTools {
    app: string;
    publishes_tools: false;
    tools: [];
    manifest: null;
    message: string;
}

export type AppToolsReadResult =
    | { ok: true; data: { app: string; visibility: string; manifest?: unknown; tool?: unknown } | NoAppTools }
    | { ok: false; status: number; code: 'APP_TOOLS_NOT_FOUND' | 'TOOL_NOT_FOUND'; message: string };

/**
 * The published app `appId` of `owner`, when the reader may open it: the owner always, anyone else
 * when the operator has not hidden it and its sign-in gate lets them in. Null otherwise, so the
 * answer for an app the reader may not see stays the 404 a missing app gets.
 */
async function openableApp(
    storage: Storage, config: AimeatConfig, owner: string, appId: string, reader: AppToolsReader, own: boolean,
): Promise<AppRecord | null> {
    const app = await storage.getAppByOwnerName(owner, appId);
    if (!app) return null;
    if (own) return app;
    if (app.operatorHidden) return null;
    const auth = reader.auth as AudienceAuth | null | undefined;
    if (await keptFromStranger(storage, app, app, accountAppReader(auth, reader.owner))) return null;
    return await mayOpenApp(storage, config, app, auth) ? app : null;
}

export async function readAppTools(
    deps: { storage: Storage; config: AimeatConfig },
    reader: AppToolsReader,
    input: AppToolsReadInput,
): Promise<AppToolsReadResult> {
    const { storage, config } = deps;
    // `owner/name` in appRef names the owner when no owner is given; `user:alice` (a skill ref's
    // owner part) names `alice` (services/app-record/app-ref.ts appOwnerName).
    const prefixed = splitAppRef(input.appRef);
    const targetOwner = appOwnerName(input.owner ?? prefixed.owner ?? reader.owner);
    const holder = `${targetOwner}@${config.nodeId}`;
    // `lifecycle-central`, `lifecycle-central.html` and `owner/lifecycle-central` all name the stored
    // app; the manifest key carries the stored filename.
    const appId = await resolveToolManifestId(storage, targetOwner, holder, input.appRef);
    const found = await storage.getMemory(holder, appToolsKey(appId));
    // Another owner's manifest is read only when it is PUBLIC: a private manifest reads the same as a
    // missing one (the WebMCP listing gate). The manifest of an app that is closed for the reader reads
    // as missing too, or holds the tools for sale (services/app-rights/tools-manifest-reach.ts).
    const rec = found && await appRecordFor(storage, config, found, { owner: reader.owner, auth: reader.auth });
    const own = targetOwner === reader.owner;
    // A published app with no manifest at all publishes no tools by design: that is an answer, not a
    // fault. APP_TOOLS_NOT_FOUND read to a chat as a broken app (an app that only shows a screen).
    // A manifest that exists but is private or hidden from the reader keeps the 404 below, so the
    // answer never says "no tools" about an app that has some.
    if (!found) {
        const app = await openableApp(storage, config, targetOwner, appId, reader, own);
        if (app && input.tool) {
            return {
                ok: false, status: 404, code: 'TOOL_NOT_FOUND',
                message: `no tool "${input.tool}" on app "${targetOwner}/${appDisplayName(appId)}": the app publishes no tools.`,
            };
        }
        if (app) {
            const name = app.manifest?.name?.trim() || appDisplayName(appId);
            return {
                ok: true,
                data: {
                    app: `${targetOwner}/${appId}`, publishes_tools: false, tools: [], manifest: null,
                    message: `The app "${name}" works and publishes no tools: there is nothing in it for an AI to call. A person uses it on its own page.`,
                },
            };
        }
    }
    if (!rec || (!own && !servedAsPublic(config, rec.visibility))) {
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
