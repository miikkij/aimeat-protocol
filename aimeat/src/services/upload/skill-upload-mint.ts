/**
 * @file src/services/upload/skill-upload-mint.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The upload address for a skill directory ZIP: a signed, single-purpose token that
 *   routes/upload-skill.ts reads when the ZIP is PUT to it. aimeat_skill_publish without skill_md and
 *   POST /v1/skills with mode "presigned" both mint it here, so the CLI dispatch and the connector,
 *   which call the route, get the same answer the node MCP tool gives. Until 2026-12-14 only the MCP
 *   tool minted one, and the CLI refused a call without inline content.
 *   The caller checks the scope first (node scope is the operator's, workspace scope names its
 *   organism and workspace); the upload applies the publish gate and the workspace access.
 * @structure SKILL_ZIP_MAX_BYTES, mintSkillUpload(config, input) → the answer both surfaces return
 * @usage
 *   return ok(await mintSkillUpload(config, { sub: agentGaii, scope: 'user', visibility }));
 * @version-history
 *   2026-12-14 — Moved out of mcp/skills.ts so POST /v1/skills mints the same address. The token
 *     carries the publish gate's answer for the session that asked (`publish_ask`).
 */
import type { AimeatConfig } from '../../config.js';
import type { SkillScope } from '../skills.js';
import { generateUploadToken } from './token.js';
import type { PublishAsk } from '../publish-requests/ask.js';

export const SKILL_ZIP_MAX_BYTES = 20 * 1024 * 1024;

export interface SkillUploadInput {
    /** The principal that publishes: the agent's GAII, or the owner's GHII for a person. */
    sub: string;
    scope: SkillScope;
    visibility?: string;
    organism?: string;
    ws?: string;
    ai_provenance?: unknown;
    ai_provenance_id?: string;
    /**
     * The publish gate's answer for the session that asked, carried to the PUT. An address minted for
     * an app grant names the owner, so the PUT alone would read it as the owner in person and skip the
     * gate (routes/upload-skill.ts reads it back; services/skill/publish-gate.ts CarriedSkillGate).
     */
    publishAsk?: PublishAsk;
}

/** Mint the token and say how to use it. */
export async function mintSkillUpload(config: Pick<AimeatConfig, 'baseUrl'>, input: SkillUploadInput): Promise<Record<string, unknown>> {
    const token = await generateUploadToken({
        sub: input.sub,
        utype: 'skill',
        meta: {
            scope: input.scope,
            ...(input.visibility ? { visibility: input.visibility } : {}),
            ...(input.scope === 'workspace' ? { organism: input.organism, ws: input.ws } : {}),
            // How SKILL.md in the ZIP was written; routes/upload-skill.ts records it (aiprov E12).
            ...(input.ai_provenance ? { ai_provenance: input.ai_provenance } : {}),
            ...(input.ai_provenance_id ? { ai_provenance_id: input.ai_provenance_id } : {}),
            // Set by the node, never by a client.
            ...(input.publishAsk ? { publish_ask: input.publishAsk } : {}),
        },
        maxBytes: SKILL_ZIP_MAX_BYTES,
        contentType: 'application/zip',
    });
    return {
        mode: 'upload',
        upload_url: `${config.baseUrl}/v1/upload/${token}`,
        method: 'PUT',
        content_type: 'application/zip',
        max_bytes: SKILL_ZIP_MAX_BYTES,
        expires_in_seconds: 3600,
        instructions: 'PUT a ZIP of the skill directory (SKILL.md at the root or inside a single wrapping directory, and any other files of the skill beside it: scripts/, references/, assets/, a LICENSE.txt; images and other binary files are kept as their bytes). The response returns the published skill.',
    };
}
