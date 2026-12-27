/**
 * @file src/services/conversation/group-risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of a group's name for an AI reader. Whoever opened the group wrote
 *   the name, and an invited agent or app reads it before anybody accepted that person, so it is read as
 *   the first message of a contact request is (services/owner/mailbox-reads.ts): with `content_risk`,
 *   with the answer's warning line, and without the words when the owner holds such content back.
 *   A person reading in the browser gets the name as it is, and so does the account that opened the group.
 * @structure groupsForReader(deps, reader, rows) · groupForReader(deps, reader, view)
 * @usage res.json(success(nodeId, await groupForReader({ storage, config }, caller, view)));
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32, F-06ff51ac31).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { riskForRead, withRisk, type RiskReader } from '../content/risk-read.js';
import type { ContentRisk } from '../content-risk/risk-types.js';

type Deps = { storage: Storage; config: AimeatConfig };
/** A group or an invitation as its reader is told it: `manager` or `invited_by` is who opened it. */
type GroupWords = { conversation_id: string; subject: string | null; manager?: string; invited_by?: string };
type Marked<T> = T & { content_risk?: ContentRisk };

/** These groups or invitations with the marks of their names, and the answer's warning line. */
export async function groupsForReader<T extends GroupWords>(deps: Deps, reader: RiskReader, rows: readonly T[]): Promise<{ rows: Array<Marked<T>>; warning: string | null }> {
  const outside = rows.filter(r => r.subject?.trim() && ownerGhiiOf(r.manager ?? r.invited_by ?? '') !== reader.ownerGhii);
  if (!outside.length) return { rows: [...rows], warning: null };
  const rr = await riskForRead(deps, reader, outside.map(r => ({
    subject: { kind: 'external' as const, owner: reader.ownerGhii, ref: `group:${r.conversation_id}` },
    text: r.subject!,
  })));
  const riskOf = new Map(outside.map((r, i) => [r, rr.items[i] ?? null]));
  return { rows: rows.map(r => withRisk(r, riskOf.get(r) ?? null, ['subject']) as Marked<T>), warning: rr.warning };
}

/** One group with the mark of its name and the warning line, ready to answer. */
export async function groupForReader<T extends GroupWords>(deps: Deps, reader: RiskReader, view: T): Promise<Marked<T> & { content_risk_warning?: string }> {
  const { rows, warning } = await groupsForReader(deps, reader, [view]);
  return warning ? { content_risk_warning: warning, ...rows[0] } : rows[0];
}
