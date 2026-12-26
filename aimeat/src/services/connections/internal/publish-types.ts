/**
 * @file publish-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The interface every publish recipe shares: what it is handed and what it answers.
 *   Moved out of publish.ts on 2026-10-15 so the recipes in publish-social.ts and publish-x-long.ts
 *   can name it without importing the file that registers them (dependency-cruiser counts a type
 *   import as an edge, and that pair would have been a cycle). publish.ts re-exports all three, so
 *   every existing import keeps working.
 * @structure PublishInput · PublishOutcome · PublishRecipe
 * @usage import type { PublishRecipe } from './publish-types.js';
 * @version-history
 *   v1.1.0 — 2026-12-25 — An outcome may be `unconfirmed` and may name the public part of a post
 *     (security review portion 54).
 *   v1.0.0 — 2026-10-15 — Moved from publish.ts unchanged, with `publicBase` added to PublishInput.
 */

import type { ConnectionCredential, ConnectionRecord } from '../../../models/connection-schemas.js';
import type { OutboundProvider } from '../providers.js';

/** What a recipe is handed. `params` already has the delegation's fixed values layered on top. */
export interface PublishInput {
  /** The provider descriptor, so a recipe reads its own endpoints instead of being handed them. */
  provider: OutboundProvider;
  connection: ConnectionRecord;
  credential: ConnectionCredential;
  caption: string;
  params: Record<string, unknown>;
  file: { bytes: Buffer; mimeType: string; name: string } | null;
  /**
   * The node's public base address, for a recipe whose provider FETCHES the file rather than taking
   * it in the request (Instagram). Absent means no such address, and that recipe refuses.
   */
  publicBase?: string;
}

export type PublishOutcome =
  | { ok: true; externalRef: string }
  | {
    ok: false;
    /**
     * True when the provider refused the CONTENT or the grant — retrying changes nothing and the
     * owner has to act. False for anything transport-shaped, which is worth another attempt.
     */
    permanent: boolean;
    reason: string;
    /**
     * The provider may hold the post, or a part of it is public: the request left this node and its
     * result is not known, or a thread stopped half way. It counts, and it is never sent again
     * unless the caller asks for it (publish-gate.ts).
     */
    unconfirmed?: true;
    /** The address of the part that is known to be public. */
    externalRef?: string;
  };

export type PublishRecipe = (input: PublishInput) => Promise<PublishOutcome>;
