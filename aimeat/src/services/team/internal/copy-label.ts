/**
 * @file src/services/team/internal/copy-label.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A matter copied from one team into another keeps its classification: a blocker a unit takes, a
 *   decision a team adopts or gets shared, a work another team takes. The label is on the copy's address
 *   before the copy is written (services/classification-answer/exits.ts carryLabelToCopy), so nobody reads it
 *   unlabelled in between. A label the receiving team does not have refuses the copy.
 * @structure CopyPlace · keepLabel
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-ty-siirtyy-tiimilt-toiselle-ilman-aukkoja).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { CopyLabelError, carryLabelToCopy } from '../../classification-answer/exits.js';
import { memoryTarget } from '../../classification/labels.js';
import { ProposalRefusal } from '../../team-record/proposal-refusal.js';

/** A record of a team: the organism, the workspace, the namespace and the record id. */
export interface CopyPlace { orgId: string; ws: string; ns: 'shared.items' | 'shared.decisions'; id: string }

const target = (p: CopyPlace) => memoryTarget('', `organism.${p.orgId}.w.${p.ws}.${p.ns}.${p.id}.draft`);

/** Give the copy at `to` the effective label of `from`, never a lower one than it has. */
export async function keepLabel(deps: { storage: Storage; config: AimeatConfig }, from: CopyPlace, to: CopyPlace): Promise<void> {
  try { await carryLabelToCopy(deps, target(from), target(to)); } catch (err) {
    if (err instanceof CopyLabelError) throw new ProposalRefusal(409, 'CLASSIFIED', err.message);
    throw err;
  }
}
