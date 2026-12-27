/**
 * @file src/services/compliance/logged-erasures.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account erasures this node logged itself (services/owner/erasure.ts writes one line in
 *   the node's list of data subject requests). A line is evidence that the account was erased, and when.
 *   The start steps that settle what older erasures left read it (commerce/commerce-erasure.ts,
 *   services/owner/rows-left-once.ts). A line an operator wrote by hand does not count.
 * @structure LoggedErasure · loggedErasures(storage, nodeId)
 * @usage for (const { name, at } of await loggedErasures(storage, config.nodeId)) { … }
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved out of commerce/commerce-erasure.ts unchanged, for a second reader.
 */
import type { Storage } from '../../storage/interface.js';
import { readDoc } from '../compliance-record/docs.js';

/** One erasure: the bare account name and when it was done, as it was logged. */
export interface LoggedErasure { name: string; at: string }

/** Every erasure the node logged, the oldest first. A name that was erased twice is there twice. */
export async function loggedErasures(storage: Storage, nodeId: string): Promise<LoggedErasure[]> {
  return (await readDoc(storage, nodeId, 'requests', { kind: 'node' })).items
    .filter(r => r.kind === 'erasure' && r.auto === true && r.subject && !r.subject.includes('@') && Number.isFinite(Date.parse(r.closedAt ?? '')))
    .map(r => ({ name: r.subject!, at: r.closedAt! }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
