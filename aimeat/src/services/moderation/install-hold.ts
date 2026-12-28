/**
 * @file src/services/moderation/install-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A moderator's decision on the paths that install and switch on in one call. The new code is
 *   stored and stays switched off while the decision stands, and the answer carries this warning, so the
 *   owner reads the decision, its reason and how to appeal it.
 *     - switchOnHeld: an install with `activate: true` (aimeat_extension_install, the ZIP upload). It asks
 *       actGate, as the activate endpoint does: an operator or a moderator who installs withdraws the
 *       decision, anyone else gets the warning.
 *     - partHeld: a package's extension or cortex part, which is live as soon as it is installed. It
 *       withdraws nothing, whoever installs: a package install names no single target.
 *   With moderation.binding_decisions off both answer null.
 * @structure HoldWarning · switchOnHeld(deps, auth, target) · partHeld(storage, config, type, name)
 * @usage const held = await switchOnHeld(deps, caller.auth, { type: 'extension', id: ext.name, owner: ext.installedBy });
 *   if (!held) await activateExtension(deps, ext, actor); else warnings.push(held);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85, H-1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { actGate, type ActTarget } from './decision.js';
import type { ModerationAuth } from './review.js';
import { decisionHoldRefusal, standingDecision } from './standing.js';

export interface HoldWarning { code: string; message: string }

const stored = (name: string, message: string): string => `${name} is stored and stays switched off. ${message}`;

/** Null: it may be switched on. Else the warning for the answer, and it stays off. */
export async function switchOnHeld(deps: { storage: Storage; config: AimeatConfig }, auth: ModerationAuth, target: ActTarget): Promise<HoldWarning | null> {
    const gate = await actGate(deps, auth, target, 'on');
    return gate ? { code: gate.code, message: stored(target.id, gate.message) } : null;
}

/** The same question for a package's part, under the name it is stored with. */
export async function partHeld(storage: Storage, config: Pick<AimeatConfig, 'bindingDecisions'>, type: 'extension' | 'cortex', name: string): Promise<string | null> {
    const standing = await standingDecision(storage, config, type, name);
    return standing ? stored(name, decisionHoldRefusal(standing).message) : null;
}
