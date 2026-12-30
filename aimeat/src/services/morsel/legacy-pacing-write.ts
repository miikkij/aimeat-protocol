/**
 * @file src/services/morsel/legacy-pacing-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The 4.0.0 refusal of the old morsel price on the generic memory write routes, for the
 *   two listing sources stored as memory: an app's tool manifest (`apps.{app}.tools`, a tool's
 *   `price.morsels`) and an agent's offers document (`agents.{agent}.offers`, an offer's `price`).
 *
 *   WHY. The node refuses the old morsel price fields on the dedicated routes: aimeat_app_tools_publish
 *   (legacyToolPriceRefusal) and PUT /v1/agents/:name/offers answer 400 MORSEL_PRICE_REMOVED. The same
 *   document can be written through POST, PUT or PATCH /v1/memory and the bulk routes, and a removed
 *   field is removed on every route or it is not removed (security DNA invariant: a rule is enforced on
 *   every route).
 * @structure LegacyPacingWriteRefusal · legacyPacingWriteRefusal(key, value, { restoring })
 * @usage
 *   const legacy = legacyPacingWriteRefusal(key, value);
 *   if (legacy) return res.status(legacy.status).json(error(config.nodeId, legacy.code, legacy.message));
 *
 *   A knowledge package manifest (`packages/{id}/manifest`) is checked here too: its
 *   `sharing.morsel_price`, the old name of `sharing.toll_morsels`, is refused with the same code
 *   (services/morsel/toll-morsels-names.ts).
 *
 *   An app tool manifest is also refused when a tool's inputSchema holds a pattern with a shape that
 *   can take exponential time (400 SCHEMA_PATTERN_UNSAFE, utils/schema-pattern.ts): the routes that
 *   write the manifest are the ones listed above.
 * @version-history
 *   2026-12-30 — A tool manifest whose inputSchema is too large written out is refused with
 *     SCHEMA_TOO_BRANCHED (security review portion 98, V8-3).
 *   2026-12-29 — `restoring`: a package manifest that was stored before the rename comes back from the
 *     bin, a copy, a backup or another home, and is read under the new name.
 *   2026-12-28 — Node 5.0.0: a knowledge package manifest with sharing.morsel_price is refused.
 *   2026-12-25 — The version question is gone: the old price is refused on every write.
 *   2026-12-17 — A tool manifest whose inputSchema holds an unsafe pattern is refused with
 *     SCHEMA_PATTERN_UNSAFE (secaudit 2026-12, portion 25, F-266b9b6454).
 *   v1.1.0 — 2026-10-13 — A knowledge package manifest's sharing.morsel_price is counted as a deprecated
 *     use and a mismatch with sharing.toll_morsels is refused
 *     (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   v1.0.0 — 2026-10-12 — Initial (the 4.0.0 sweep).
 */
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../../config/pacing.js';
import { legacyToolPriceRefusal } from '../../models/app-tool-schemas.js';
import { checkKnowledgeSharing, manifestWithTollName, type TollNameRefusal } from './toll-morsels-names.js';
import { schemaPatternRefusal, type SCHEMA_PATTERN_UNSAFE } from '../../utils/schema-pattern.js';
import type { SCHEMA_TOO_BRANCHED } from '../../utils/schema-cost.js';

export interface LegacyPacingWriteRefusal {
  ok: false;
  status: 400;
  code: 'MORSEL_PRICE_REMOVED' | TollNameRefusal['code'] | typeof SCHEMA_PATTERN_UNSAFE | typeof SCHEMA_TOO_BRANCHED;
  message: string;
}

/**
 * An app tool manifest whose tool's inputSchema holds a pattern with a shape that can take
 * exponential time (utils/schema-pattern.ts). The node checks every call's input against that
 * schema, so such a pattern let one publisher hold the node with one call (F-266b9b6454). Every door
 * that writes `apps.{app}.tools` asks this function, aimeat_app_tools_publish and its REST and CLI
 * twins through the shared memory write, so the refusal is the same on each. Only the inputSchema is
 * read: the outputSchema documents the answer and is never run.
 */
function toolSchemaPatternRefusal(doc: Record<string, unknown> | null): LegacyPacingWriteRefusal | null {
  const tools = Array.isArray(doc?.tools) ? doc!.tools as Array<{ name?: unknown; inputSchema?: unknown }> : [];
  for (const t of tools) {
    if (!t || typeof t !== 'object' || !t.inputSchema) continue;
    const refused = schemaPatternRefusal(t.inputSchema, `The inputSchema of tool ${JSON.stringify(String(t.name ?? '?'))}`);
    if (refused) return { ok: false, ...refused };
  }
  return null;
}

const record = (v: unknown): Record<string, unknown> | null =>
  (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/**
 * The refusal for writing `value` under `key` when it carries the old morsel price, or null. Any key
 * other than the two listing sources and a knowledge package manifest returns null at once.
 * `restoring`: the value is a stored record that comes back as it was (the bin, a copy, a backup, a home
 * move). A package manifest may then hold the old name, which every read answers as toll_morsels.
 */
export function legacyPacingWriteRefusal(key: string, value: unknown, opts: { restoring?: boolean } = {}): LegacyPacingWriteRefusal | null {
  // A knowledge package manifest written as plain memory (the MCP packager prompt writes it with
  // aimeat_memory_write): sharing.morsel_price is refused, and the message names sharing.toll_morsels.
  if (/^packages\/[^/]+\/manifest$/.test(key)) return checkKnowledgeSharing(record(opts.restoring ? manifestWithTollName(value) : value)?.sharing);
  const isTools = /^apps\..+\.tools$/.test(key);
  const isOffers = /^agents\..+\.offers$/.test(key);
  if (isTools) {
    const unsafe = toolSchemaPatternRefusal(record(value));
    if (unsafe) return unsafe;
  }
  if (!isTools && !isOffers) return null;
  const doc = record(value);
  if (isTools) {
    const tools = Array.isArray(doc?.tools) ? doc!.tools as Array<{ name?: string; price?: { morsels?: number } | null }> : [];
    const refusal = legacyToolPriceRefusal({ tools });
    return refusal ? { ok: false, ...refusal } : null;
  }
  const offers = Array.isArray(doc?.offers) ? doc!.offers as Array<Record<string, unknown>> : [];
  const named = offers.filter(o => record(o)?.price !== undefined && o.price !== null).map(o => String(o.id ?? '?'));
  if (!named.length) return null;
  return {
    ok: false, status: 400, code: 'MORSEL_PRICE_REMOVED',
    message: `price.morsels was removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}: a morsel is pacing, not a price. `
      + `Set tollMorsels (the pacing amount per use) and priceMoney on: ${named.join(', ')}.`,
  };
}
