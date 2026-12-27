/**
 * @file src/services/cortex/upload-offer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The presigned upload offer for a cortex ZIP: one upload URL the caller PUTs the ZIP
 *   to, and what the ZIP must hold. POST /v1/cortex answers it for `mode: 'presigned'`, and
 *   aimeat_cortex_install answers it when called without a manifest, on the node MCP directly and on
 *   the connector and the CLI dispatch through that route (secaudit 2026-10, M3). Before this only
 *   the node MCP tool could mint it, inline, so the connector's cortex install could not take the ZIP
 *   path its own schema described.
 *
 *   The ZIP takes no options: its upload handler installs a new name and replaces a cortex of the
 *   uploader's own by name whatever a flag says. The token carries one thing, set by the node: the
 *   publish gate's answer for the session that asked (`publish_ask`), because an app grant's address
 *   names the owner and the PUT alone would read it as the owner in person (publish-requests/door.ts).
 * @structure cortexUploadOffer(config, principal, publishAsk?, operator?)
 * @usage const offer = await cortexUploadOffer(config, resolveIdentity(req.auth!, config.nodeId), ask);
 * @version-history
 *   2026-12-19 — An operator's address takes a larger ZIP: a library for the node's shelf is bounded
 *     by the node's file size (services/cortex-record/library.ts).
 *   2026-12-14 — The token carries the publish gate's answer (`publish_ask`) when the door passes one.
 *   v1.0.0 — 2026-10-05 — Moved out of src/mcp/cortex.ts (secaudit 2026-10, M3).
 */
import type { AimeatConfig } from '../../config.js';
import { generateUploadToken } from '../upload/token.js';
import type { PublishAsk } from '../publish-requests/ask.js';
import { libraryZipLimitBytes } from '../cortex-record/library.js';

export interface CortexUploadOffer {
    mode: 'upload';
    upload_url: string;
    upload_method: 'PUT';
    content_type: 'application/zip';
    max_size_bytes: number;
    expires_in_seconds: number;
    zip_structure: string;
    note: string;
}

/** Mint the upload URL for a cortex ZIP, for the principal that will install it. */
export async function cortexUploadOffer(
    config: AimeatConfig, principal: string, publishAsk?: PublishAsk,
    /** The asker is an operator: the address takes a library for the node's shelf (services/cortex-record/library.ts). */
    operator: boolean = false,
): Promise<CortexUploadOffer> {
    const usualBytes = config.cortexMaxLibSizeKb * 1024 * 50;
    const maxBytes = operator ? libraryZipLimitBytes(config, usualBytes) : usualBytes;
    const token = await generateUploadToken({
        sub: principal,
        utype: 'cortex',
        meta: publishAsk ? { publish_ask: publishAsk } : {},
        maxBytes,
        contentType: 'application/zip',
    });
    return {
        mode: 'upload',
        upload_url: `${config.baseUrl}/v1/upload/${token}`,
        upload_method: 'PUT',
        content_type: 'application/zip',
        max_size_bytes: maxBytes,
        expires_in_seconds: 3600,
        zip_structure: 'manifest.yaml at root, lib files in libs/ directory',
        note: 'Create a ZIP with manifest.yaml and the lib files under libs/ (scripts, and for a library its stylesheets and .wasm files as they are), then PUT it to upload_url. '
            + 'A ZIP that has the name of a cortex you installed replaces it in place; an active one is activated again from the new manifest.',
    };
}
