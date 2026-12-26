/**
 * @file src/services/cultivar/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account erasure does with the Cultivar parts the account offered, and what the
 *   data export carries of them.
 *
 *   WHY. Every part is stored under the node's system identity and names its account by the GHII
 *   (`offered_by_owner`), which the erasure releases for reuse. A part that outlived the erasure gave
 *   the next holder of the name the erased person's private parts to read, and let them push a new
 *   version to every app that takes the part, mark one urgent, or remove it (security review portion
 *   71, F-4d7b20a80d).
 *
 *   WHAT HAPPENS TO A PART. A part no app of another account holds is removed whole, as removePart
 *   removes it: its card, the text of every version and its promises. A part that an app of another
 *   account holds is retired, and its account is replaced by a value no account can hold
 *   (`erased:<id>`): the app keeps the copy in its own source and runs it as before, its card still
 *   names the part it holds, nobody takes the part into a new app, and no later account can read,
 *   change or remove it as its own. Its `origin.app` names an app by the released account name, so it
 *   goes too. The erased person's own apps are removed by the erasure itself and do not count as holders.
 * @structure ERASED_OFFERER_PREFIX · eraseCultivarOf(storage, nodeId, ghii, opts?) · cultivarExportOf(storage, ghii)
 * @usage
 *   await step('cultivar_parts', () => eraseCultivarOf(storage, nodeId, ghii), deletionLog, storage, failed);   // erasure.ts
 *   const line = await sweepLine(); if (line) await eraseCultivarOf(storage, nodeId, ghii, { madeUpTo: line });  // erasure-sweeps.ts
 * @version-history
 *   2026-12-26 — The account's run and offer leases go too, from the bin and while a run holds one, and the
 *     deletion-log line counts them as `leases:<n>` (security review U5, decision 19).
 *   2026-12-26 — Initial (security review portion 71, F-4d7b20a80d).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import {
  cultivarOwner, listParts, partOf, partRecordKey, promisesRecordKey, readPromises, readText, textRecordKey,
  type CultivarDeps, type CultivarPart,
} from './internal/store.js';
import { accountLeaseKeys } from './internal/run-lease.js';

/** The start of the account a part names once the account that offered it was erased. No GHII starts so. */
export const ERASED_OFFERER_PREFIX = 'erased:';

const depsOf = (storage: Storage, nodeId: string): CultivarDeps => ({ storage, config: { nodeId } as AimeatConfig });

/** The parts the account offered, read from the registry. */
async function partsOf(deps: CultivarDeps, ghii: string): Promise<CultivarPart[]> {
  return (await listParts(deps)).filter((p) => p.offered_by_owner === ghii);
}

/** How many apps of another account than `account` hold a copy of the part. */
async function heldByOthers(storage: Storage, name: string, account: string): Promise<number> {
  const edges = await storage.listDependencyEdges({ toKind: 'part', toName: name });
  return edges.filter((e) => !(e.fromKind === 'app' && e.fromRef.startsWith(`${account}/`))).length;
}

/**
 * Remove or retire every part `ghii` offered. With `madeUpTo` (the sweep after the erasure's commit)
 * only parts made up to that time: a part made later is the next holder's. Answers the line for the
 * deletion log, or null when the account offered no part.
 */
export async function eraseCultivarOf(storage: Storage, nodeId: string, ghii: string, opts: { madeUpTo?: string } = {}): Promise<string | null> {
  const deps = depsOf(storage, nodeId);
  const owner = cultivarOwner(deps.config);
  const account = localAccountName(ghii);
  const erased = `${ERASED_OFFERER_PREFIX}${randomUUID()}`;
  let removed = 0;
  let retired = 0;
  for (const part of await partsOf(deps, ghii)) {
    if (opts.madeUpTo && Date.parse(part.created_at) > Date.parse(opts.madeUpTo)) continue;
    const key = partRecordKey(part.name);
    if (await heldByOthers(storage, part.name, account) === 0) {
      // The card goes first, on the version read, so an offer that lands meanwhile is not lost under it.
      const rec = await storage.getMemory(owner, key);
      const cur = partOf(rec);
      if (rec && cur && await storage.deleteMemoryIfVersion(owner, key, rec.version)) {
        // Out of the database, not into the bin: nobody may restore an erased person's part.
        await storage.bulkDeleteMemory([key, promisesRecordKey(part.name), ...cur.versions.map((v) => textRecordKey(part.name, v.hash))]
          .map((k) => ({ ownerGaii: owner, key: k })));
        removed++;
        continue;
      }
    }
    // Held by another account's app (or changed meanwhile): retired, and bound to no account.
    const written = await updateMemoryRecord(storage, owner, key, (r) => {
      const cur = partOf(r);
      if (!cur || cur.offered_by_owner !== ghii) return UNCHANGED;
      const next: CultivarPart = {
        ...cur, status: 'retired', offered_by: erased, offered_by_owner: erased,
        origin: { note: cur.origin?.note ?? '' }, updated_at: new Date().toISOString(),
      };
      return { value: JSON.stringify(next), tags: ['cultivar', `use:${next.use}`, 'status:retired', `reach:${next.reach}`] };
    });
    if (written) retired++;
  }
  const leases = await eraseLeasesOf(storage, owner, account, opts.madeUpTo);
  return removed + retired + leases
    ? `cultivar_parts:${removed}${retired ? `,retired:${retired}` : ''}${leases ? `,leases:${leases}` : ''}`
    : null;
}

/**
 * The account's run and offer leases (run-lease.ts), which name the account and hold the time of its
 * last run: a released one from the bin, and one a run still holds, so that run's release later finds
 * nothing to put in the bin. Out of the database in both cases (security review U5, decision 19).
 * With `madeUpTo`, a lease held now and written after the line is the next holder's and stays; a lease
 * in the bin is never read again (a new lease is created over it), so removing one is no loss to anyone.
 */
async function eraseLeasesOf(storage: Storage, owner: string, account: string, madeUpTo?: string): Promise<number> {
  let gone = 0;
  for (const key of accountLeaseKeys(account)) {
    const live = await storage.getMemory(owner, key);
    if (live && (!madeUpTo || Date.parse(live.updatedAt) <= Date.parse(madeUpTo))) {
      gone += await storage.bulkDeleteMemory([{ ownerGaii: owner, key }]);
    }
    gone += await storage.purgeBinnedMemory(owner, [key]);
  }
  return gone;
}

/**
 * The parts `ghii` offered, whole, for the data export: each card with the text of every version and its
 * promises. The registry is the node's own, named by the node the GHII is of.
 */
export async function cultivarExportOf(storage: Storage, ghii: string): Promise<Array<Record<string, unknown>>> {
  const deps = depsOf(storage, ghii.slice(ghii.lastIndexOf('@') + 1));
  const out: Array<Record<string, unknown>> = [];
  for (const part of await partsOf(deps, ghii)) {
    const versions = [];
    for (const v of part.versions) versions.push({ ...v, text: await readText(deps, part.name, v.hash) });
    const promises = await readPromises(deps, part.name);
    out.push({ ...part, versions, promises: promises ? { script: promises.script, fixtures: promises.fixtures } : null });
  }
  return out;
}
