/**
 * @file src/services/owner/internal/erasure-agent-sign-ins.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The steps of an account erasure for what its agents sign in with and exchange: device
 *   approvals, enrolment grants, and the v2 messages, delivery targets and tasks. Moved out of
 *   services/owner/erasure.ts when that file passed the 800-line limit (code-files.md); the move changed
 *   nothing.
 * @structure eraseAgentSignInsOf(storage, name, deletionLog, failed)
 * @usage await eraseAgentSignInsOf(storage, name, deletionLog, failed);
 * @version-history
 *   2026-12-26 — Moved from services/owner/erasure.ts.
 */
import type { Storage } from '../../../storage/interface.js';
import { step } from './erasure-step.js';

/** Runs inside the erasure's transaction, each step in its own savepoint (erasure-step.ts). */
export async function eraseAgentSignInsOf(storage: Storage, name: string, deletionLog: string[], failed: string[]): Promise<void> {
  await step('device_auth', async () => { await storage.deleteDeviceAuthByOwner(name); return 'device_auth'; }, deletionLog, storage, failed);

  // Agent v2 enrolment grants: an unspent grant names agents under a username that is released for
  // reuse, so a surviving row would let a daemon enrol into the NEXT person to register that name.
  await step('agent_enrolment_grants', async () => {
    const n = await storage.deleteAgentEnrolmentGrantsByOwner(name);
    return n ? `agent_enrolment_grants:${n}` : null;
  }, deletionLog, storage, failed);

  // Agent v2 messaging. The turns are this person's own content, and a delivery target is worse
  // than stale: it holds a URL and a secret this node would keep POSTing to, addressed by a
  // username that is released for reuse.
  await step('agent_v2_messages', async () => {
    const n = await storage.deleteAgentV2MessagesByOwner(name);
    return n ? `agent_v2_messages:${n}` : null;
  }, deletionLog, storage, failed);
  await step('agent_v2_push_configs', async () => {
    const n = await storage.deleteAgentV2PushConfigsByOwner(name);
    return n ? `agent_v2_push_configs:${n}` : null;
  }, deletionLog, storage, failed);
  await step('agent_v2_tasks', async () => {
    const n = await storage.deleteAgentV2TasksByOwner(name);
    return n ? `agent_v2_tasks:${n}` : null;
  }, deletionLog, storage, failed);
}
