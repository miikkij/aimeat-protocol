/**
 * @file src/services/app-tools/publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Publish an app's sellable tool manifest (apps.{app_id}.tools): validate it against
 *   AppToolsDocSchema, refuse an old morsel price, store each tool's pacing in its current field,
 *   raise the manifest's version, and write it through the shared memory write, which reconciles the
 *   EXCHANGE listing. One function for the node MCP tool aimeat_app_tools_publish and for
 *   PUT /v1/commerce/app-tools/:app_id, which the CLI and connector tool call.
 * @structure publishAppTools(deps, caller, input) → PublishAppToolsResult
 * @usage
 *   const r = await publishAppTools({ storage, config }, { ...view, owner, ownerGhii }, { appId, tools, pipeline });
 * @version-history
 *   2026-12-14 — Initial. Moved out of mcp/commerce.ts so the CLI and connector tool reach it over
 *     REST. Their handler wrote the record over POST /v1/memory with none of the checks, answered ok
 *     for a manifest the MCP tool refuses, and always stored version 1. The version is written on the
 *     version read, so two publishes at once cannot both store the same number.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { canonicalAppToolsId } from '../app/tools-key.js';
import {
    AppToolsDocSchema, appToolsKey, isToolPriced, legacyToolPriceRefusal, normalizeToolPacing, toolTollMorsels,
} from '../../models/app-tool-schemas.js';
import { writeMemoryRecord } from '../memory/write.js';
import { exchangeOutcome, type ExchangeOutcome } from '../exchange/projection.js';

/** Who publishes: the session's principal view, and the account the manifest belongs to. */
export interface PublishAppToolsCaller {
    principal: string;
    roles: string[];
    scopes: string[];
    /** The bare account name, for the answer's `owner/app` names. */
    owner: string;
    /** The account's GHII, under which the manifest is stored whoever publishes it. */
    ownerGhii: string;
}

export interface PublishAppToolsInput {
    /** The app as the caller named it; the stored filename is looked up (services/app/tools-key.ts). */
    appId: string;
    tools: unknown;
    odps?: unknown;
    provenance?: unknown;
    /** Which surface this came from, for the provenance record. */
    pipeline: string;
}

export interface PublishedTool {
    sku: string;
    name: string;
    fulfillment: 'call' | 'task';
    priced: boolean;
    toll_morsels: number;
}

export type PublishAppToolsResult =
    | { ok: true; data: { app: string; version: number; tools: PublishedTool[]; exchange: ExchangeOutcome } }
    | { ok: false; status: number; code: string; message: string; details?: unknown };

/** How many times a publish reads again when another publish landed between its read and its write. */
const VERSION_RETRIES = 3;

export async function publishAppTools(
    deps: { storage: Storage; config: AimeatConfig },
    caller: PublishAppToolsCaller,
    input: PublishAppToolsInput,
): Promise<PublishAppToolsResult> {
    const { storage, config } = deps;
    const parsed = AppToolsDocSchema.safeParse({
        tools: input.tools,
        ...(input.odps ? { odps: input.odps } : {}),
        ...(input.provenance ? { provenance: input.provenance } : {}),
    });
    if (!parsed.success) return { ok: false, status: 400, code: 'INVALID_TOOL_MANIFEST', message: parsed.error.message };
    // An old morsel `price` is pacing: refused from 4.0.0, and until then stored as `tollMorsels`.
    const legacy = legacyToolPriceRefusal(parsed.data);
    if (legacy) return { ok: false, status: 400, code: legacy.code, message: legacy.message };
    // The app's filename, when the caller named the app without it: the shared write stores it there
    // anyway, and the answer has to name where it went.
    const appId = await canonicalAppToolsId(storage, caller.ownerGhii, input.appId);
    const key = appToolsKey(appId);
    for (let attempt = 0; attempt < VERSION_RETRIES; attempt++) {
        const existing = await storage.getMemory(caller.ownerGhii, key);
        const doc = {
            version: ((existing?.value as { version?: number } | undefined)?.version ?? 0) + 1,
            updatedAt: new Date().toISOString(),
            ...(parsed.data.odps ? { odps: parsed.data.odps } : {}),
            ...(parsed.data.provenance ? { provenance: parsed.data.provenance } : {}),
            tools: parsed.data.tools.map(t => normalizeToolPacing(t)),
        };
        // The shared write: the archive guard, the value-size and key ceilings and the byte quota hold
        // for a manifest of up to 200 tools. The authorising word is commerce:sell and not
        // memory:write, because that is what the owner granted for exactly this.
        const written = await writeMemoryRecord({ storage, config }, {
            principal: caller.principal, roles: caller.roles, scopes: caller.scopes, targetGaii: caller.ownerGhii,
        }, {
            key, value: doc, visibility: 'public', tags: ['commerce', 'app-tools'],
            pipeline: input.pipeline,
            ownerScoped: true,
            authorisingScope: 'commerce:sell',
            expectedVersion: existing?.version ?? 0,
        });
        if (!written.ok && written.code === 'VERSION_CONFLICT') continue;
        if (!written.ok) return { ok: false, status: written.status, code: written.code, message: written.message, details: written.details };
        // TARGET-050: the manifest is the source of truth for the EXCHANGE listing, and the shared write
        // reconciles it. What it did comes back on the write: `priced` alone cannot tell a listed tool
        // from one skipped for a missing schema.
        return {
            ok: true,
            data: {
                app: `${caller.owner}/${appId}`,
                version: doc.version,
                tools: parsed.data.tools.map((t) => ({
                    sku: `app-tool:${caller.owner}/${appId}:${t.name}`,
                    name: t.name,
                    fulfillment: t.action_id ? 'call' : 'task',
                    priced: isToolPriced(t),
                    toll_morsels: toolTollMorsels(t),
                })),
                exchange: exchangeOutcome(written.exchange ?? null,
                    `POST /v1/exchange/reconcile with {"dry_run": true, "app_id": "${appId}"}`),
            },
        };
    }
    return { ok: false, status: 409, code: 'VERSION_CONFLICT', message: `Another publish of ${appId}'s tool manifest landed while this one was written. Read it again and repeat the publish.` };
}
