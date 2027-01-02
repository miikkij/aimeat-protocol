/**
 * @file src/services/morsel/pacing-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The second set of names that called a pacing amount a cost or a price, and the one place
 *   that still knows them (Core PACE-05 and PACE-11; Jouni, 2027-01-02).
 *
 *   A board's `post_cost`, `post_cost_per_kb` and a post's `max_cost` are `toll_morsels`,
 *   `toll_morsels_per_kb` and `max_toll_morsels`. A contract on pacing is renegotiated with
 *   `new_toll_morsels`; `new_price_per_call` is the money price of a contract sold for money. The refusal of
 *   a changed pacing amount is PACING_CHANGED.
 *
 *   OLD FOR ONE RELEASE (Core HTTP-07). Until PACING_NAMES_REMOVED_IN a request may use an old name: it is
 *   taken as the new one, counted and named in the Deprecation headers (telemetry/deprecation.ts), and a
 *   response carries the old name beside the new one. From that release a request with an old name is refused
 *   with 400 MORSEL_PRICE_REMOVED, and no response carries one. Nothing else has to change for that: every
 *   caller asks the functions here.
 * @structure RenamedAmount · PACING_NAMES · takeAmount · refuseOldName · withOldName · oldNamesAnswered ·
 *   pacingChangedCode
 * @usage
 *   const cap = takeAmount(body, PACING_NAMES.postLimit);
 *   if (!cap.ok) return cap;               // { status, code, message }
 *   return { ...withOldName(PACING_NAMES.boardPost, amount) };   // { toll_morsels, post_cost }
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { PACING_NAMES_REMOVED_IN } from '../../config/pacing.js';
import { noteDeprecatedUse, removedFrom } from '../telemetry/deprecation.js';

/** One pacing amount with its name and the name it had. */
export interface RenamedAmount {
  /** The name on the wire. */
  name: string;
  /** The names that are taken until PACING_NAMES_REMOVED_IN, the documented one first. */
  old: readonly string[];
  /** The counter key of GET /v1/stats `deprecated_use_by_type`. */
  kind: string;
}

export const PACING_NAMES = {
  /** What one post on a public board takes: in `rules` and `effective_rules`. */
  boardPost: { name: 'toll_morsels', old: ['post_cost', 'postCost'], kind: 'board_post_cost' },
  boardPostPerKb: { name: 'toll_morsels_per_kb', old: ['post_cost_per_kb'], kind: 'board_post_cost' },
  /** The most a writer accepts for one post. */
  postLimit: { name: 'max_toll_morsels', old: ['max_cost'], kind: 'board_post_max_cost' },
  /** The pacing amount a contract is renegotiated to. */
  contract: { name: 'new_toll_morsels', old: ['new_price_per_call'], kind: 'exchange_proposal_pacing_price' },
} as const satisfies Record<string, RenamedAmount>;

/** Why a request that uses an old name was refused. */
export interface OldNameRefusal { ok: false; status: 400; code: 'MORSEL_PRICE_REMOVED'; message: string }

/** Are the old names gone in the running version? */
const gone = (): boolean => removedFrom(PACING_NAMES_REMOVED_IN);

/** Does a response still carry an old name beside the new one? For an amount that is not the same under both (exchange proposals). */
export const oldNamesAnswered = (): boolean => !gone();

/** Take one use of an old name: the refusal when it is gone, else null, and the use is counted and named on the response. */
export function refuseOldName(field: RenamedAmount, used: string = field.old[0]!): OldNameRefusal | null {
  if (gone()) {
    return {
      ok: false, status: 400, code: 'MORSEL_PRICE_REMOVED',
      message: `${used} was removed in ${PACING_NAMES_REMOVED_IN}: a morsel is pacing, not a price. Send ${field.name}.`,
    };
  }
  noteDeprecatedUse({ kind: field.kind, removedIn: PACING_NAMES_REMOVED_IN, notice: `A request named a pacing amount \`${used}\`; the name is \`${field.name}\`.` });
  return null;
}

/**
 * The amount a request gives under the new name or an old one, unchecked; the new name wins when both are
 * there. `used` is the name the request used, for the caller's own messages.
 */
export function takeAmount(body: Record<string, unknown>, field: RenamedAmount): { ok: true; value: unknown; used: string } | OldNameRefusal {
  if (body[field.name] !== undefined) return { ok: true, value: body[field.name], used: field.name };
  const used = field.old.find(name => body[name] !== undefined);
  if (!used) return { ok: true, value: undefined, used: field.name };
  return refuseOldName(field, used) ?? { ok: true, value: body[used], used };
}

/** The amount as a response carries it: under its name, and under the old one until that is gone. */
export function withOldName(field: RenamedAmount, value: unknown): Record<string, unknown> {
  return { [field.name]: value, ...(gone() ? {} : { [field.old[0]!]: value }) };
}

/**
 * The code of the refusal when a pacing amount is another one than the caller accepted. A caller that used
 * the new name reads the new code; one that used an old name reads the code it knows, as long as the name is taken.
 */
export function pacingChangedCode(usedOldName: boolean): 'PACING_CHANGED' | 'PRICE_CHANGED' {
  return usedOldName && !gone() ? 'PRICE_CHANGED' : 'PACING_CHANGED';
}
