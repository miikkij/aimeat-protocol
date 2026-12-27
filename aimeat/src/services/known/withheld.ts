/**
 * @file src/services/known/withheld.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is a public thing kept from this one reader? services/moderation/withheld.ts says whether a
 *   thing is kept from the public (its owner's account is closed, or a moderator decided against it); this
 *   file adds who reads it anyway:
 *     - a thing decided against: its owner's account, and the operator;
 *     - a thing of a closed account: its owner's account, and the operator only where the surface has an
 *       operator pass already (`operatorReadsClosed`).
 *   With moderation.hide_closed_content off nothing is withheld, and every answer here is no.
 * @structure WithheldTarget · WithheldReader · decisionKeepsFrom() · keptFromReader() · recordTarget() ·
 *   withoutWithheldRecords()
 * @usage if (await keptFromReader(storage, a.providerGaii, { type: 'action', id: `${a.providerGaii}::${a.id}` }, { principal, auth })) return notFound();
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, rows 1 and 2).
 */
import type { Storage } from '../../storage/interface.js';
import { isSameOwner, localAccountOf } from '../../utils/gaii.js';
import { contentWithheld, ownerWithheld, withoutWithheld } from '../../storage/withheld.js';
import { isOperatorCaller, type OperatorAuth } from '../operator/override.js';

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

/** Did a moderator decide against this target, and is the reader neither its owner's account nor the operator? */
export async function decisionKeepsFrom(
  storage: Storage, target: WithheldTarget, owner: string, reader: WithheldReader | null,
): Promise<boolean> {
  if (!contentWithheld(null, target.type, target.id) || sameAccount(reader?.principal, owner)) return false;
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

/** The whole a record is a part of: a skill's manifest, files and versions, or a knowledge package's entries. */
const WHOLES: Array<{ type: string; key: RegExp }> = [
  { type: 'skill', key: /^skills\.([a-z0-9-]+)\./ },
  { type: 'knowledge', key: /^packages\/([^/]+)\// },
];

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

/** The report target of a memory record: the skill or package it is a part of when that was decided against. */
export function recordTarget(r: { ownerGaii: string; key: string; value?: unknown }): WithheldTarget {
  for (const { type, key } of WHOLES) {
    const name = key.exec(r.key)?.[1];
    if (!name) continue;
    const id = `${r.ownerGaii}::${name}`;
    if (contentWithheld(null, type, id)) return { type, id };
    // A package may be reported by its id alone, which no other package has.
    if (type === 'knowledge' && contentWithheld(null, type, name)) return { type, id: name };
  }
  const app = BOOK_REASONS.test(r.key) ? withheldAppIn(r.value) : null;
  return app ? { type: 'app', id: app } : { type: 'memory', id: `${r.ownerGaii}::${r.key}` };
}

/** The public records of a list, search or feed, without those of a closed account and those decided against. */
export const withoutWithheldRecords = <T extends { ownerGaii: string; key: string }>(records: T[]): T[] =>
  withoutWithheld(records, r => r.ownerGaii, recordTarget);
