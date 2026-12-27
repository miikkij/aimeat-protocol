/**
 * @file src/services/content-review/cortex-acts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gate of a cortex's own endpoints, REST and MCP, before a switch-on, a switch-off or a
 *   delete: services/moderation/decision.ts actGate, asked about the cortex the address names. The
 *   lifecycle functions find the record themselves, so this finds it first with the same reader.
 * @structure cortexActGate()
 * @usage const gate = await cortexActGate({ storage, config }, req.auth!, name, 'off', reason);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, row 8).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { findCortex } from '../component-address/address.js';
import { actGate, type Act, type ActTarget } from '../moderation/decision.js';
import type { ModerationAuth, Refusal } from '../moderation/review.js';
import { moderatorCheck } from '../moderation/staff.js';

interface Deps { storage: Storage; config: AimeatConfig }

/** The gate of a cortex's own endpoints, which name it by an address. A cortex that is not found answers null: the act says so itself. */
export async function cortexActGate(deps: Deps, auth: ModerationAuth, address: string, act: Act, reason?: unknown): Promise<{ refusal: Refusal | null; target: ActTarget | null }> {
    if (!deps.config.bindingDecisions) return { refusal: null, target: null };
    const found = await findCortex(deps.storage, address, auth.owner, 'manage');
    if (!found) return { refusal: null, target: null };
    // Who may not manage it at all is told so by the act itself.
    if (localAccountName(found.installedBy) !== localAccountName(auth.owner) && !(await moderatorCheck(deps.storage, auth)).ok) return { refusal: null, target: null };
    const target: ActTarget = { type: 'cortex', id: found.name, owner: found.installedBy };
    return { refusal: await actGate(deps, auth, target, act, reason), target };
}
