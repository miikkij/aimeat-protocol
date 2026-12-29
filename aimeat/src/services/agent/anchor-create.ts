/**
 * @file src/services/agent/anchor-create.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Making a connector's anchor (services/agent-record/anchor.ts says what one is). In its own file
 *   because it asks whether the name is free (services/agent/free-name.ts), which finishes the removal
 *   of an earlier agent of the name and so reads much of the node, while the rules in anchor.ts are read
 *   by the files that removal uses.
 * @structure createAnchor()
 * @usage const made = await createAnchor({ config, storage }, owner, { name, publicKeyX });
 * @version-history
 *   2026-12-27 — An anchor past the account's number of them is refused, 409 AGENT_LIMIT (consumer accounts phase 6).
 *   2026-12-25 — The anchor is stored while its account stands (account/late-write.ts; security review
 *     portion 58, F-041e263869).
 *   v1.0.0 — 2026-12-22 — Moved out of anchor.ts; an anchor waits until a removed agent of its name is
 *     cleared (security review portion 31, round 11).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AgentRecord } from '../../storage/types/identity.js';
import { buildGAII } from '../../utils/gaii.js';
import { agentListingTags } from '../content-defaults.js';
import { serviceNameRefusal } from '../operator-services-record/service-key.js';
import { removedNameRefusal } from './free-name.js';
import { accountsNow } from '../account/late-write.js';
import { agentLimitRefusal, storeNewAgent } from './agent-limit.js';
import { ANCHOR_SCOPES, DEFAULT_ANCHOR_NAME } from '../agent-record/anchor.js';
import { ANCHOR_TAG } from '../../utils/anchor-tag.js';

const NAME_SHAPE = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;

type Fail = { ok: false; status: number; code: string; message: string };

/**
 * Make an anchor with its key pinned. `publicKeyX` is the Ed25519 public key as the base64url `x`
 * of its JWK, the form the connector keeps (cli/connect/agent-key.ts AgentKey.publicKey).
 */
export async function createAnchor(
  deps: { config: AimeatConfig; storage: Storage }, owner: string, input: { name?: unknown; publicKeyX?: unknown },
): Promise<{ ok: true; agent: AgentRecord } | Fail> {
  const { config, storage } = deps;
  const account = await accountsNow(storage, `${owner}@${config.nodeId}`);
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : DEFAULT_ANCHOR_NAME;
  if (!NAME_SHAPE.test(name)) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'An anchor name is 3 to 40 characters, lowercase letters, digits and hyphens, starting with a letter.' };
  }
  const x = typeof input.publicKeyX === 'string' ? input.publicKeyX.trim() : '';
  const raw = /^[A-Za-z0-9_-]+$/.test(x) ? Buffer.from(x, 'base64url') : Buffer.alloc(0);
  if (raw.length !== 32) {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'public_key is the anchor\'s Ed25519 public key: 32 bytes as base64url, the `x` of its JWK.' };
  }
  const reserved = serviceNameRefusal(config, name);
  if (reserved) return { ok: false, status: reserved.status, code: reserved.code, message: reserved.message };
  const gaii = buildGAII(name, owner, config.nodeId);
  if (await storage.getAgent(gaii)) {
    return { ok: false, status: 409, code: 'NAME_TAKEN', message: `You already have an agent or anchor called "${name}". Choose another name.` };
  }
  const nameHeld = await removedNameRefusal({ storage, config }, gaii);
  if (nameHeld) return nameHeld;
  const full = await agentLimitRefusal({ storage, config }, { owner, name, tags: [ANCHOR_TAG] });
  if (full) return full;
  const now = new Date().toISOString();
  const agent: AgentRecord = {
    name,
    owner,
    gaii,
    displayName: name,
    description: 'Holds a computer\'s connection to AIMEAT and takes on the agents its owner approves for that computer. It does no work of its own.',
    capabilities: [],
    publicKey: raw.toString('base64'),
    defaultScopes: [...ANCHOR_SCOPES],
    trustScore: 50,
    morselBalance: 0,
    createdAt: now,
    lastSeen: now,
    mode: 'interactive',
    // Listed nowhere outside the account, whatever visibility.agent_listed_default says, and marked as
    // an anchor.
    ...agentListingTags(config, [ANCHOR_TAG, 'unlisted']),
    identityVersion: 2,
    enrolledAt: now,
    registeredBy: owner,
  };
  await storeNewAgent({ storage, config }, account, agent);
  return { ok: true, agent };
}
