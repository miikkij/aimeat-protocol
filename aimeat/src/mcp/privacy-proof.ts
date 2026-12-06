/**
 * @file src/mcp/privacy-proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_privacy_proof on the node's MCP endpoint (NextGen 2026-12 feature 2): the facts
 *   of where the person's data is and which AI services processed it, and the node-signed proof.
 *   It calls the functions routes/owners/privacy-proof.ts calls (services/privacy-proof/), with the same
 *   refusals: a visitor and an app have no proof, and "make" is for the person in their own session
 *   or an agent of theirs holding memory:write-reserved.
 * @structure registerPrivacyProofTools(mcp, storage, config, caller)
 * @usage import { registerPrivacyProofTools } from './privacy-proof.js';
 * @version-history
 *   v1.0.1 — 2026-12-06 — The REST route's file is named at its new path (routes/owners/privacy-proof.ts).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { toLocale } from '../i18n.js';
import { ownerFacts, PrivacyProofError } from '../services/privacy-proof/facts.js';
import { makeProof, listProofs, readProof, previewName, PRIVACY_PROOF_MAKE_SCOPE } from '../services/privacy-proof/proof.js';
import { proofDocument } from '../services/privacy-proof/words.js';
import { CommerceError } from '../commerce/errors.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

export function registerPrivacyProofTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  const deps = { storage, config };
  mcp.registerTool(
    'aimeat_privacy_proof',
    {
        description: descriptionFor('aimeat_privacy_proof'),
        inputSchema: zodShapeFor('aimeat_privacy_proof'),
        annotations: annotationsFor('aimeat_privacy_proof'),
    },
    async ({ action, from, to, in_name_of, id, lang }) => {
      const c = caller();
      // The route's refusals: the facts cover the whole account, so a visitor and an app have none.
      if (c.visitor) return toolError('FORBIDDEN', 'A session from another server has no account here, so it has no privacy proof.');
      if (c.kind !== 'owner' && c.kind !== 'agent') return toolError('FORBIDDEN', 'The privacy proof covers the whole account; the person or their own agent reads and makes it, an app does not.');
      const locale = toLocale(lang);
      try {
        if (action === 'make') {
          // The person in their own session, or their agent holding the word a signed record asks.
          if (!c.inPerson && !c.has(PRIVACY_PROOF_MAKE_SCOPE)) {
            return toolError('SCOPE_DENIED', `Making a proof needs ${PRIVACY_PROOF_MAKE_SCOPE}, which this agent does not hold. The person makes it on their Data wallet page (/v1/profile?tab=dataWallet&section=dw-proof), or gives this agent that permission on its page.`);
          }
          const made = await makeProof(deps, c.ownerGhii, { from, to, in_name_of });
          return text({ ...made, document: proofDocument(made.payload, { locale, signature: { verified: made.verified, url: made.url } }) });
        }
        if (action === 'list') return text({ proofs: await listProofs(deps, c.ownerGhii) });
        if (action === 'read') {
          if (!id) return toolError('INVALID_INPUT', 'Say which proof to read: id, from action "list".');
          const got = await readProof(deps, c.ownerGhii, id);
          return text({ ...got, document: proofDocument(got.payload, { locale, signature: { verified: got.verified, url: got.url } }) });
        }
        const facts = await ownerFacts(deps, c.ownerGhii, { from, to });
        const name = previewName(in_name_of);
        return text({ facts, document: proofDocument(name ? { ...facts, in_name_of: name } : facts, { locale }) });
      } catch (err) {
        if (err instanceof PrivacyProofError || err instanceof CommerceError) return toolError(err.code, err.message);
        throw err;
      }
    },
  );
}
