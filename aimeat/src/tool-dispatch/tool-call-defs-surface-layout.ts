/**
 * @file src/tool-dispatch/tool-call-defs-surface-layout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_surface_layout_get and aimeat_surface_layout_set for the shell / local-call
 *   dispatch and the connector MCP, over /v1/site/layout/:surface, /v1/site/blocks and the kept
 *   versions of a layout. The routes decide who may and check the input.
 * @structure surfaceLayoutCliTools[]
 * @usage import { surfaceLayoutCliTools } from './tool-call-defs-surface-layout.js';
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial: moved from tool-call-defs-core.ts (max-file-lines). aimeat_surface_layout_set
 *     answers replaced_version, which its description promises.
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';

export const surfaceLayoutCliTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_surface_layout_get',
        // TWO READS, LIKE BOTH MCP DOORS. The layout on its own is a list of block ids with no way
        // to learn what a block is or what it takes, so the first write an AI attempts against it is
        // always a refusal. This door was the bare GET; the vocabulary is the other half of the
        // answer, and it is what the node MCP inlines and the connector fetches beside it. Item 6.6.
        handler: async ({ client }, input) => {
            const surface = encodeURIComponent(requiredString(input, 'surface'));
            const layout = await client.get(`/v1/site/layout/${surface}`);
            if (layout.ok === false) return layout;
            const blocks = await client.get(`/v1/site/blocks?surface=${surface}`);
            // A REFUSED CATALOGUE IS NOT AN EMPTY ONE. GET /v1/site/blocks is operator-only, so an
            // ordinary agent cannot read it — and answering `available_blocks: []` would tell that
            // agent this node serves no blocks, which is a different and false thing. Say which it
            // is; a layout write it cannot make is better refused with a reason.
            if (blocks.ok === false) {
                return {
                    ...layout,
                    data: {
                        ...(layout.data as object),
                        available_blocks_unavailable: blocks.error?.message
                            ?? 'The block catalogue is operator-only on this node, so this answer has the layout without the vocabulary to change it.',
                    },
                };
            }
            return {
                ...layout,
                data: {
                    ...(layout.data as object),
                    available_blocks: (blocks.data as { blocks?: unknown } | undefined)?.blocks ?? [],
                },
            };
        },
    },
    {
        name: 'aimeat_surface_layout_set',
        handler: async ({ client }, input) => {
            const path = `/v1/site/layout/${encodeURIComponent(requiredString(input, 'surface'))}`;
            const set = await client.put(path, {
                v: 1,
                blocks: input.blocks,
                ...(typeof input.contents_menu === 'boolean' ? { contentsMenu: input.contents_menu } : {}),
                ...(input.note ? { meta: { note: input.note } } : {}),
                ...(input.ai_provenance ? { ai_provenance: input.ai_provenance } : {}),
                ...(input.ai_provenance_id ? { ai_provenance_id: input.ai_provenance_id } : {}),
            });
            if (set.ok === false) return set;
            // The write archived what was there, so the newest kept version is the one it replaced: the
            // number the tool promises, for putting it back.
            const kept = await client.get(`${path}/versions?limit=1`);
            const replaced = (kept.data as { versions?: Array<{ version?: number }> } | undefined)?.versions?.[0]?.version ?? null;
            return { ...set, data: { ...(set.data as object), replaced_version: replaced } };
        },
    },
];
