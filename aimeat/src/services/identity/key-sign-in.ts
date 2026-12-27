/**
 * @file src/services/identity/key-sign-in.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What every route asks where an agent signs in with its own key, once the Ed25519
 *   signature has verified: POST /v1/auth/token, POST /v1/agents/v2/token and the signature path of
 *   GET /v1/mcp/authorize.
 *   - The post-quantum pin. Once the agent's ML-DSA-65 key is pinned, its Ed25519 signature alone does
 *     not sign it in anywhere (Core 2026-12 §13.1: the holder of the Ed25519 key is held to the pinned
 *     key; PQ-09). Only the assertion exchange can carry the second signature (`assertion_pq`), so the
 *     other two routes answer PQ_SIGNATURE_REQUIRED and name it. The token it gives works on REST and
 *     on MCP alike. An agent with no pinned key signs in with its Ed25519 key as before.
 *   - The move. An agent that moved with its person signs in on the new home with the same key
 *     (services/identity-record/move-store.ts movedAgent), so the old home refuses it, 403 AGENT_MOVED. A
 *     deactivated account is left to the route, which answers ACCOUNT_DISABLED.
 *   Nothing is written here: the caller writes `pin` after it has spent the signature.
 * @structure KeySignInProof · KeySignInCheck · agentKeySignIn(storage, nodeId, agent, owner, proof)
 * @usage
 *   const check = await agentKeySignIn(storage, config.nodeId, agent, owner, { assertion, assertionPq });
 *   if (!check.ok) { res.status(check.status).json(error(config.nodeId, check.code, check.message)); return; }
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: the pin was asked at the assertion exchange only, and the move at
 *     POST /v1/auth/token only (security review portion 53, F-b486fc7b04).
 */
import type { AgentRecord, OwnerRecord, Storage } from '../../storage/interface.js';
import { movedAgent } from '../identity-record/move-store.js';
import { pqAssertionCheck } from './internal/pq-assertion.js';

/** What the request carried: the EdDSA assertion with its post-quantum half, or an Ed25519 signature only. */
export type KeySignInProof = { assertion: string; assertionPq: unknown } | 'ed25519-only';

export type KeySignInCheck =
  /** `pin`: the ML-DSA-65 key to pin, from an agent's first assertion that carried one. */
  | { ok: true; pin?: string }
  | { ok: false; status: 401 | 403; code: 'PQ_SIGNATURE_REQUIRED' | 'PQ_SIGNATURE_INVALID' | 'AGENT_MOVED'; message: string };

function pinCheck(agent: Pick<AgentRecord, 'pqPublicKey' | 'pqPinnedAt'>, proof: KeySignInProof): KeySignInCheck {
  if (proof !== 'ed25519-only') {
    const pq = pqAssertionCheck(proof.assertion, proof.assertionPq, agent.pqPublicKey, agent.pqPinnedAt);
    return pq.ok ? pq : { ok: false, status: 401, code: pq.code, message: pq.message };
  }
  if (!agent.pqPublicKey) return { ok: true };
  return {
    ok: false, status: 401, code: 'PQ_SIGNATURE_REQUIRED',
    message: `This agent has signed in with ML-DSA-65 as well since ${agent.pqPinnedAt ?? 'earlier'}, so its Ed25519 signature alone does not sign it in. `
      + 'Get a token at POST /v1/agents/v2/token with assertion and assertion_pq; it works on every endpoint and on MCP.',
  };
}

/** Whether this agent may sign in here with the key it just proved, and the refusal when it may not. */
export async function agentKeySignIn(
  storage: Storage, nodeId: string, agent: Pick<AgentRecord, 'gaii' | 'owner' | 'pqPublicKey' | 'pqPinnedAt'>,
  owner: Pick<OwnerRecord, 'managedBy' | 'disabledAt'> | null, proof: KeySignInProof,
): Promise<KeySignInCheck> {
  const pinned = pinCheck(agent, proof);
  if (!pinned.ok) return pinned;
  if (!owner?.disabledAt && owner?.managedBy?.startsWith('federation:')) {
    const moved = await movedAgent(storage, `${agent.owner}@${nodeId}`, agent.gaii);
    if (moved) {
      return { ok: false, status: 403, code: 'AGENT_MOVED', message: `This agent moved with its person. Sign in as ${moved} on its new home, with the same key.` };
    }
  }
  return pinned;
}
