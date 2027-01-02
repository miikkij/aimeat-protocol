/**
 * @file src/services/metered/per-call-amount.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the per-call amount of a marketplace listing, a contract and a grant is stored
 *   (Core PACE-05: a morsel amount is never in a field that holds a money amount; Jouni, 2027-01-02).
 *
 *   A listing and a contract have one rail. On the money rail the stored price field holds the price. On the
 *   morsel rail the thing is free, so the stored price field is 0 and the pacing amount is beside it, in
 *   `perCallMorsels` (a grant's list amount: `listPerCallMorsels`). Until 2027-01-02 the pacing amount was
 *   stored in the price field itself.
 *
 *   AT THE STORAGE BOUNDARY ONLY. The services hold the amount of the rail in one variable, `basePrice` or
 *   `pricePerCall` beside `unit`, and what is charged is decided on that (meter.ts, settlement.ts). These
 *   functions translate when a record is read and when it is written, so no charging rule changed.
 *
 *   BOTH FORMS ARE READ. A row in the older form is read as it was. The price field stays in the new form,
 *   at 0, because a node of the release before reads it: during a deploy without a gap it then finds a free
 *   listing, never a missing number. When both fields hold an amount, such a node wrote the row after this
 *   one did, and the price field is the newer.
 * @structure storedOffering · offeringFields · storedContract · readStoredContract
 * @usage await storage.setMemory({ ...rec, value: storedContract(ent) });
 *   const ent = readStoredContract(rec.value);
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (Core 2027-01 PACE-05).
 */
import type { MeteredEntitlement } from './internal/entitlement-types.js';

type Fields = Record<string, unknown>;

/** `v` with the amount of the morsel rail moved from `price` to `morsels`. */
function split(v: Fields, price: string, morsels: string): Fields {
  return { ...v, [price]: 0, [morsels]: v[price] };
}

/** The reverse of split: the amount of the rail in `price`, and `morsels` gone. */
function join(v: Fields, price: string, morsels: string): Fields {
  if (!(morsels in v)) return v;
  const { [morsels]: amount, ...rest } = v;
  return { ...rest, [price]: typeof v[price] === 'number' && v[price] > 0 ? v[price] : amount };
}

/** A listing as its record holds it. */
export function storedOffering<T extends { unit: string; basePrice: number }>(o: T): unknown {
  return o.unit === 'morsels' ? split(o as unknown as Fields, 'basePrice', 'perCallMorsels') : o;
}

/** The fields of a stored listing, in either form, with the amount of its rail in `basePrice`. Not checked here. */
export function offeringFields(v: Fields): Fields {
  if (v.unit === 'morsels') return join(v, 'basePrice', 'perCallMorsels');
  if (!('perCallMorsels' in v)) return v;
  const out = { ...v };
  delete out.perCallMorsels;
  return out;
}

/** A contract or a grant as its record holds it. */
export function storedContract(e: MeteredEntitlement): unknown {
  if (e.unit !== 'morsels') return e;
  const out = split(e as unknown as Fields, 'pricePerCall', 'perCallMorsels');
  return e.grant ? { ...out, grant: split(e.grant as unknown as Fields, 'listPricePerCall', 'listPerCallMorsels') } : out;
}

/** The contract or the grant a record holds, in either form. Null for a record with no value. */
export function readStoredContract(raw: unknown): MeteredEntitlement | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Fields;
  const out = join(v, 'pricePerCall', 'perCallMorsels');
  const grant = out.grant;
  if (!grant || typeof grant !== 'object' || !('listPerCallMorsels' in grant)) return out as unknown as MeteredEntitlement;
  return { ...out, grant: join(grant as Fields, 'listPricePerCall', 'listPerCallMorsels') } as unknown as MeteredEntitlement;
}
