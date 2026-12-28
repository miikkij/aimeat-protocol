/**
 * @file ai-image.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP tool that makes a picture.
 *
 *   It returns a storage key and a URL, never the image. Bytes in a tool result travel through the
 *   agent's context for no benefit, and goose's code mode drops images from tool results entirely,
 *   so a picture handed back inline would be silently discarded there. A key is text, it points at
 *   something the node already stores, and it is what every other surface here accepts as a way to
 *   name a file.
 * @structure
 *   - registerAiImageTool() — registers aimeat_image_generate on an McpServer instance
 * @usage
 *   import { registerAiImageTool } from './ai-image.js';
 *   registerAiImageTool(mcp, storage, config, () => agentGaii);
 * @version-history
 *   2026-12-28 — The input pictures are read for the models that will work from them, as on POST /v1/ai/image
 *     (services/ai/call-models.ts; security review portion 89).
 *   2026-12-22 — A picture for a key that holds a public file, by an agent the publish gate asks the owner
 *     about, waits in the owner's queue and the public file stays (services/ai/internal/image-store.ts; security
 *     review portion 33, F-3b733d9785).
 *   2026-12-22 — A call with input pictures is counted before they are read (countCallBeforeFiles;
 *     security review portion 31, F-6e0370d5a2).
 *   2026-11-08 — The input pictures are read with { storage, config }, so a package file asks the labels its version keeps (services/ai-inputs/inputs.ts readAiFile; secaudit2026nov08b round 15b).
 *   2026-11-04 — The asking agent is the session principal's caller facts (`principalCaller(gaii).payer`),
 *     the answer aiPayerOf gave (codebase analysis 2026-11-03, item B1).
 *   2026-10-31 — The result names the generation rules in force (gen_rules), when any.
 *   2026-10-21 — `public: true` asks the node's publish gate with the session's caller, as
 *     aimeat_storage_upload does: an agent without publish:public gets the picture stored private and
 *     a file request for its owner (`publish_request` in the result), whose approval makes it public
 *     (secaudit 2026-10, ai-image public picture past the publish gate).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — `reference_images` and `mask`, read with readImageInputs as on POST /v1/ai/image; the
 *     result says reference_count and mask_mode (Comicland v3 A-1, A-2).
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-08 — The result names the picture's provenance record: provenance_id and record_url.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.4.0 — 2026-09-28 — `role`, the AI role the call runs as, forwarded as on POST /v1/ai/image.
 *   v1.3.0 — 2026-09-28 — `provider` and `fallback`, forwarded as on POST /v1/ai/image (System 2, V3).
 *   v1.2.0 — 2026-09-28 — The asking agent is named to the service, so its own key pays first and its
 *     daily cap applies, as on /v1/ai/complete. The owner still pays and stores.
 *   v1.1.0 — 2026-08-28 — The returned url is the service's fetchUrl (anonymous /v1/pub/ for a
 *     public image), not a hand-built /v1/storage/ path that only the owner could open.
 *   v1.0.0 — 2026-08-16 — Initial.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { resolveAppOwnerScope } from '../services/app/lifecycle.js';
import { modelsOfAiCall } from '../services/ai/call-models.js';
import { generateForOwner, readImagePrompt } from '../services/ai/image.js';
import { countCallBeforeFiles, readImageInputs } from '../services/ai-inputs/call-files.js';
import { readerForAgent } from '../services/classification/reader.js';
import { AiCompletionError } from '../services/ai/completion.js';
import { aiCallerOfPrincipal } from '../services/ai/caller-context.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { recordUrlFor } from '../services/ai/provenance-marks.js';
import { principalCaller, type CallerContext } from '../services/caller-context.js';

export function registerAiImageTool(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    /** The session's caller (services/caller-context.ts), for the publish gate on a picture made public. */
    caller?: () => CallerContext,
): void {
    mcp.registerTool(
        'aimeat_image_generate',
        {
            description: descriptionFor('aimeat_image_generate'),
            inputSchema: zodShapeFor('aimeat_image_generate'),
            annotations: annotationsFor('aimeat_image_generate'),
        },
        async ({ prompt, size, storage_key, public: isPublic, model, app_id, provider, fallback, role, reference_images, mask }) => {
            // The OWNER's identity, not the agent's. The API key, the daily budget and the spend
            // record all live under the owner — an agent has no key of its own and its balance is
            // always zero — so an agent making a picture spends the person's allowance, which is
            // what generateForOwner is named after.
            const scope = await resolveAppOwnerScope(storage, config, getAgentGaii());
            if (!scope) {
                return { content: [{ type: 'text' as const, text: 'Failed to parse agent GAII' }], isError: true };
            }
            const gaii = scope.ownerGhii;
            // Who asked, for the agent's own key and cap; the owner above still pays and stores.
            const { agent } = principalCaller(getAgentGaii()).payer;
            try {
                // The pictures the model works from: the agent's own files, or pictures it made with
                // this tool before (which live in the owner's storage), under the agent's reader.
                // The call is counted before they are read, as on POST /v1/ai/image.
                const hasInputs = reference_images !== undefined || mask !== undefined;
                if (hasInputs) readImagePrompt(prompt);
                const limit = hasInputs ? await countCallBeforeFiles(config, gaii) : undefined;
                const call = {
                    model, appId: app_id, ...(agent ? { agent } : {}), caller: aiCallerOfPrincipal(getAgentGaii()).caller,
                    ...(provider ? { provider } : {}),
                    ...(fallback !== undefined ? { fallback } : {}),
                    ...(role ? { role } : {}),
                };
                // The models that may answer: a rule of an input picture asks about them (services/ai/call-models.ts).
                const models = modelsOfAiCall(storage, config, gaii, { op: 'image', ...call });
                const inputs = hasInputs
                    ? await readImageInputs({ storage, config }, readerForAgent({ storage, config }, getAgentGaii()), getAgentGaii(), { references: reference_images, mask }, gaii, undefined, models)
                    : undefined;
                const r = await generateForOwner(storage, config, gaii, {
                    prompt, size, storageKey: storage_key,
                    publicVisibility: isPublic === true, ...call, models,
                    // Making it public asks the node's publish gate, as aimeat_storage_upload does.
                    ...(caller ? { publishGate: { caller: caller() } } : {}),
                    ...(inputs?.references.length ? { references: inputs.references } : {}),
                    ...(inputs?.mask ? { mask: inputs.mask } : {}),
                    ...(limit ? { limit } : {}),
                });
                const base = config.baseUrl.replace(/\/+$/, '');
                // The service builds the URL that actually loads for the visibility's audience —
                // /v1/pub/ when public, /v1/storage/ when private. This tool used to hand back the
                // owner-authenticated form with a note calling it publicly readable, and the first
                // imagery-pipeline demo shipped it into an app where it answered 401 to visitors.
                const path = r.fetchUrl;
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            storage_key: r.storageKey,
                            mime_type: r.mime,
                            size_bytes: r.sizeBytes,
                            model: r.model,
                            visibility: r.visibility,
                            url: `${base}${path}`,
                            reference_count: r.referenceCount,
                            ...(r.maskMode ? { mask_mode: r.maskMode } : {}),
                            // The generation rules in force: an applied rule's directive went into the prompt.
                            ...(r.genRules.length ? { gen_rules: r.genRules } : {}),
                            cost_usd: r.usage.costUsd,
                            cost_exact: r.usage.costExact,
                            remaining_today_usd: r.budget.remainingUsd,
                            // The record minted for the picture's bytes: the stored file names it, and
                            // a public picture's record resolves for anyone at record_url.
                            ...(r.provenance ? { provenance_id: r.provenance.id, record_url: recordUrlFor(config, r.provenance.id) } : {}),
                            // Asked public by a caller the owner is asked about: stored private, with the request.
                            ...(r.publishRequest ? { publish_request: r.publishRequest } : {}),
                            ...(r.warnings?.length ? { warnings: r.warnings } : {}),
                            note: r.held
                                ? 'The key holds a public file, which stays as it is until your owner approves the new picture. publish_request.next_step says what to tell them.'
                                : r.visibility === 'public'
                                ? 'Stored and publicly readable, so the URL can be passed to a vision model or used in an app.'
                                : r.publishRequest
                                    ? 'Stored privately until your owner approves making it public; the URL loads for anyone once they do. publish_request.next_step says what to tell them.'
                                    : 'Stored privately. Pass public: true if a model or a page has to fetch it by URL.',
                        }),
                    }],
                };
            } catch (e) {
                if (e instanceof AiCompletionError) {
                    return { content: [{ type: 'text' as const, text: `${e.code}: ${e.message}` }], isError: true };
                }
                return withCaughtError({ content: [{ type: 'text' as const, text: `Image generation failed: ${(e as Error).message}` }], isError: true }, e);
            }
        },
    );
}
