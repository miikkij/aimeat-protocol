/**
 * @file src/services/known/withheld.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is a public thing kept from this one reader? services/moderation/withheld.ts says whether a
 *   thing is kept from the public (its owner's account is closed, or a moderator decided against it); this
 *   file adds who reads it anyway:
 *     - a thing decided against: its owner's account, and the operator; a record of an organism decided
 *       against, the organism's members too;
 *     - a thing of a closed account: its owner's account, and the operator only where the surface has an
 *       operator pass already (`operatorReadsClosed`).
 *   With moderation.hide_closed_content off nothing is withheld, and every answer here is no.
 * @structure WithheldTarget · WithheldReader · decisionKeepsFrom() · keptFromReader() · recordTarget() ·
 *   withoutWithheldRecords()
 * @usage if (await keptFromReader(storage, a.providerGaii, { type: 'action', id: `${a.providerGaii}::${a.id}` }, { principal, auth })) return notFound();
 * @version-history
 *   2026-12-28 — A decision against an organism reaches its public records too, and its members read on. Which
 *     whole a record is a part of is services/moderation/targets-of-record.ts (security review portion 85, C-6, H-3).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, rows 1 and 2).
 */
import type { Storage } from '../../storage/interface.js';
import { isSameOwner, localAccountOf } from '../../utils/gaii.js';
import { contentWithheld, ownerWithheld, withoutWithheld } from '../../storage/withheld.js';
import { isOperatorCaller, type OperatorAuth } from '../operator/override.js';
import { targetsOfRecord } from '../moderation/targets-of-record.js';
import { onRolls } from '../place/withheld.js';

/** The report target of a thing (services/moderation/target.ts). */
export interface WithheldTarget { type: string; id: string }

/** Who reads: the resolved identity (nobody when signed out) and the session, for the operator check. */
export interface WithheldReader {
  principal?: string | null | undefined;
  auth?: OperatorAuth | null | undefined;
}

/** One account, whichever of the two is its bare name. */
function sameAccount(a: string | null | undefined, b: string): boolean {
  if (!a) return false;
  const [mine, theirs] = [localAccountOf(a), localAccountOf(b)];
  return mine !== null && theirs !== null ? mine === theirs : isSameOwner(a, b);
}

/** Does the reader belong to this organism? Its members read on what a decision against it keeps from others (services/place/withheld.ts). */
async function readsAsMember(storage: Storage, organismId: string, principal: string | null | undefined): Promise<boolean> {
  const account = principal ? localAccountOf(principal) : null;
  const organism = account ? await storage.getOrganism(organismId) : null;
  return !!organism && onRolls(organism, account);
}

/**
 * Did a moderator decide against this target, and is the reader neither its owner's account nor the
 * operator, nor a member of the organism it was decided against?
 */
export async function decisionKeepsFrom(
  storage: Storage, target: WithheldTarget, owner: string, reader: WithheldReader | null,
): Promise<boolean> {
  if (!contentWithheld(null, target.type, target.id) || sameAccount(reader?.principal, owner)) return false;
  if (target.type === 'organism' && await readsAsMember(storage, target.id, reader?.principal)) return false;
  return !(await isOperatorCaller(storage, reader?.auth));
}

/** True when this reader must meet the thing as one that does not exist, by either of the two. */
export async function keptFromReader(
  storage: Storage, owner: string, target: WithheldTarget | null, reader: WithheldReader | null,
  opts: { operatorReadsClosed?: boolean } = {},
): Promise<boolean> {
  if (ownerWithheld(owner) && !sameAccount(reader?.principal, owner)
    && !(opts.operatorReadsClosed && await isOperatorCaller(storage, reader?.auth))) return true;
  return target !== null && decisionKeepsFrom(storage, target, owner, reader);
}

/** The Design Book's public records of why apps took a part or made one (services/design-book-record/reasons.ts): rows of many apps. */
const BOOK_REASONS = /^atelier\.book\.(reasons\.|made$)/;

/** The first app decided against, or of a closed account, that a record of the reasons names; the Book itself leaves out its rows alone. */
function withheldAppIn(value: unknown): string | null {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  for (const [, app] of text.matchAll(/"app":\s*"([^"\\]+\/[^"\\]+)"/g)) {
    if (contentWithheld(null, 'app', app)) return app!;
  }
  return null;
}

/** The report target of a memory record: the skill, package or organism it is a part of when that was decided against. */
export function recordTarget(r: { ownerGaii: string; key: string; value?: unknown }): WithheldTarget {
  const against = targetsOfRecord(r).find(t => contentWithheld(null, t.type, t.id));
  if (against) return against;
  const app = BOOK_REASONS.test(r.key) ? withheldAppIn(r.value) : null;
  return app ? { type: 'app', id: app } : { type: 'memory', id: `${r.ownerGaii}::${r.key}` };
}

/** The public records of a list, search or feed, without those of a closed account and those decided against. */
export const withoutWithheldRecords = <T extends { ownerGaii: string; key: string }>(records: T[]): T[] =>
  withoutWithheld(records, r => r.ownerGaii, recordTarget);
