/**
 * @file src/services/app-record/tool-interfaces.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PINNED INTERFACE versioning for EXCHANGE app-tool offerings (TARGET-045, Gap 1 —
 *   cross-app selling). An app owner sells a named tool (e.g. `getCompanyBrief`) as a metered offering;
 *   a consumer contracts it and integrates against its I/O SCHEMA. The problem this solves: the provider
 *   must keep improving the app WITHOUT breaking a live consumer integration bound to that interface.
 *
 *   The invention ("Pinned Interface, Versioned Provider"): the app product stays fully mutable, but each
 *   sellable interface is snapshot into an IMMUTABLE, content-addressed VERSION `{inputSchema, outputSchema,
 *   binding}`. Republishing an UNCHANGED interface is idempotent (same schemaHash → same version); changing
 *   the I/O schema or the backing binding mints a NEW version (append-only — an existing version record is
 *   never mutated). An offering pins one version; a contract (entitlement) pins the same version and the
 *   metered call routes to THAT snapshot's binding — so a provider can ship v2 freely while existing
 *   contracts keep hitting the frozen v1. Deprecation/migration is an offering-level lifecycle (re-point to
 *   the new version for NEW consumers), never a silent break.
 *
 *   NOTE: price is intentionally NOT frozen here — it is authoritative at accept time and captured into the
 *   entitlement, so a provider may reprice for new consumers while existing contracts keep their agreed price.
 *   Only the integration contract (schema + binding) is version-frozen.
 *
 *   Storage: PUBLIC memory under the provider's GHII (so consumers can read the frozen schema). Version
 *   records `apptool.iface.{hash}.v{n}` are append-only (never mutated); the `.latest` pointer is the only
 *   mutable record.
 * @structure AppToolInterface · InterfaceDef · ifaceKeyBase · ensureInterfaceVersion · getInterfaceVersion ·
 *   getLatestInterface · listInterfaceVersions
 * @usage
 *   const iface = await ensureInterfaceVersion(storage, providerGhii, appId, tool, { inputSchema, outputSchema, binding });
 *   const pinned = await getInterfaceVersion(storage, providerGhii, appId, tool, ent.surface.ifaceVersion);
 * @version-history
 *   2026-12-22 — A version is read from the copy in the account's service namespace (./frozen-interfaces.ts):
 *     the seller in person could write the public record again after the sale, and a contract then ran
 *     another capability or lost the data versions it covered (security review portion 36).
 *   2026-12-17 — listInterfaceVersions reads the provider's own namespace only; it read every account's
 *     records under the key, so any account could plant a frozen version the paywall's internal pass
 *     accepted (F-f3f1bab4ba). A version is created only where none is stored, and the latest pointer
 *     only moves forward, so two concurrent writes cannot store two snapshots under one number
 *     (F-21bf3e0d18). The prefix is reserved (utils/reserved-keys.ts).
 *   v1.0.0 — 2026-07-21 — Initial pinned-interface versioning (append-only snapshots + latest pointer + freeze).
 *   v1.0.2 — 2026-11-01 — hashDef is exported: a data package's Table Schemas are an interface too, and its
 *     versions are matched to a contract's interface by the same hash (services/exchange-datapackage.ts; plan D5.1).
 *   v1.0.1 — 2026-09-26 — The provider's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { freezeInterface, frozenInterface } from './frozen-interfaces.js';

/** One frozen, content-addressed version of a sellable app-tool interface — the integration contract. */
export interface AppToolInterface {
  appId: string;            // the app filename, e.g. "exchange.html"
  ownerName: string;        // the provider owner (bare name, for display)
  tool: string;             // the tool name within the app's manifest
  ifaceVersion: number;     // 1-based, monotonic per (provider, app, tool)
  schemaHash: string;       // sha256 over {inputSchema, outputSchema, binding} — the version identity
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  /** The backing capability id invoked to fulfil a metered call. Null = unbound (agent-work path, Gap 2). */
  binding: string | null;
  createdAt: string;
}

/** The mutable, per-publish definition snapshot into a version. */
export interface InterfaceDef {
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  binding: string | null;
}

const ownerNameOf = (providerGhii: string): string => localAccountName(providerGhii);

/** Stable, prefix-scannable key base for all versions of one (provider, app, tool). Hashed because appId
 *  carries dots (`.html`) and tool names carry `.`/`-`, which would make a dotted key ambiguous to scan. */
export function ifaceKeyBase(providerGhii: string, appId: string, tool: string): string {
  const h = createHash('sha256').update(`${providerGhii}|${appId}|${tool}`).digest('hex').slice(0, 24);
  return `apptool.iface.${h}`;
}

const versionKey = (base: string, n: number): string => `${base}.v${n}`;
const latestKey = (base: string): string => `${base}.latest`;

/** The content identity of an interface: republishing an identical schema+binding is idempotent. */
export function hashDef(def: InterfaceDef): string {
  const canonical = JSON.stringify({ i: def.inputSchema ?? {}, o: def.outputSchema ?? {}, b: def.binding ?? null });
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

/**
 * Snapshot the current sellable interface into a version, minting a NEW version only when the schema/binding
 * actually changed (else returns the existing latest — idempotent relisting). Existing version records are
 * NEVER overwritten — that immutability IS the freeze. `providerGhii` is the full provider GHII (the PUBLIC
 * owner of the snapshot records).
 */
export async function ensureInterfaceVersion(
  storage: Storage, providerGhii: string, appId: string, tool: string, def: InterfaceDef,
): Promise<AppToolInterface> {
  const base = ifaceKeyBase(providerGhii, appId, tool);
  const hash = hashDef(def);

  const latest = await getLatestInterface(storage, providerGhii, appId, tool);
  if (latest && latest.schemaHash === hash) return latest;   // unchanged → reuse the pinned version

  // A version number is taken only where none is stored (create-if-absent): two writes that both read
  // the same latest cannot both store version N, so the version a caller was given is the one that
  // stays (F-21bf3e0d18). A number another write took is skipped; one holding this same snapshot is it.
  let nextVersion = (latest?.ifaceVersion ?? 0) + 1;
  const now = new Date().toISOString();
  let iface: AppToolInterface | null = null;
  for (let tries = 0; tries < 16 && !iface; tries++, nextVersion++) {
    const candidate: AppToolInterface = {
      appId, ownerName: ownerNameOf(providerGhii), tool, ifaceVersion: nextVersion, schemaHash: hash,
      inputSchema: def.inputSchema ?? {}, outputSchema: def.outputSchema ?? {}, binding: def.binding ?? null,
      createdAt: now,
    };
    const created = await storage.createMemoryIfAbsent({
      key: versionKey(base, nextVersion), ownerGaii: providerGhii, value: candidate,
      visibility: 'public', tags: ['apptool-interface'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    // Kept where only the node writes (./frozen-interfaces.ts): the copy a contract is held to.
    if (created) {
      iface = await freezeInterface(storage, providerGhii, versionKey(base, nextVersion), candidate);
      if (iface.schemaHash === hash) break;
      iface = null;   // the seller removed the public record of a version that is sold: its number stays taken
      continue;
    }
    const taken = await getInterfaceVersion(storage, providerGhii, appId, tool, nextVersion);
    if (taken?.schemaHash === hash) { iface = taken; break; }
  }
  if (!iface) throw new Error(`interface ${appId}/${tool}: no free version number after 16 tries`);
  // The pointer only moves forward: a slower write of a lower version never takes it back.
  const pinned = iface.ifaceVersion;
  await updateMemoryRecord(storage, providerGhii, latestKey(base), existing => {
    const at = (existing?.value as { version?: number } | undefined)?.version ?? 0;
    return at >= pinned ? UNCHANGED : {
      value: { version: pinned, updatedAt: now }, visibility: 'public', tags: ['apptool-interface-latest'], ttlHours: null,
    };
  });
  return iface;
}

/**
 * One frozen interface version, or null: the kept copy, whatever the seller has written into the public
 * record since. A version with no copy yet is kept as it is read now.
 */
export async function getInterfaceVersion(
  storage: Storage, providerGhii: string, appId: string, tool: string, version: number,
): Promise<AppToolInterface | null> {
  const key = versionKey(ifaceKeyBase(providerGhii, appId, tool), version);
  const kept = await frozenInterface(storage, providerGhii, key);
  if (kept) return kept;
  const rec = await storage.getMemory(providerGhii, key);
  return rec ? freezeInterface(storage, providerGhii, key, rec.value as AppToolInterface) : null;
}

/** The current (highest) interface version, or null if the tool was never snapshot. */
export async function getLatestInterface(
  storage: Storage, providerGhii: string, appId: string, tool: string,
): Promise<AppToolInterface | null> {
  const base = ifaceKeyBase(providerGhii, appId, tool);
  const ptr = await storage.getMemory(providerGhii, latestKey(base));
  const version = (ptr?.value as { version?: number } | undefined)?.version;
  return version ? getInterfaceVersion(storage, providerGhii, appId, tool, version) : null;
}

/** Every snapshot version for a tool, oldest first (for the provider console's version history). */
export async function listInterfaceVersions(
  storage: Storage, providerGhii: string, appId: string, tool: string,
): Promise<AppToolInterface[]> {
  const base = ifaceKeyBase(providerGhii, appId, tool);
  // The provider's own namespace only, as getInterfaceVersion reads it: a record another account wrote
  // under the same key in its own namespace is no version of this provider's tool, and the paywall
  // trusts this list (F-f3f1bab4ba).
  const { items } = await storage.listAllMemory({ prefix: `${base}.v`, ownerPrefix: providerGhii, limit: 500 });
  const kept = await Promise.all(items
    .filter(r => r.ownerGaii === providerGhii && (r.value as AppToolInterface | null)?.ifaceVersion !== undefined)
    // Each as it is kept: the paywall accepts what a version binds, so a rewritten one binds nothing new.
    .map(r => getInterfaceVersion(storage, providerGhii, appId, tool, Number(r.key.slice(`${base}.v`.length)))));
  return kept
    .filter((v): v is AppToolInterface => !!v && typeof v.ifaceVersion === 'number')
    .sort((a, b) => a.ifaceVersion - b.ifaceVersion);
}
