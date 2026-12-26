/**
 * @file src/services/cultivar/internal/run-lease.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One promise run at a time per account. A run holds one of the node's headless browser
 *   slots (headless/slots.ts, apps.renders_at_once, default 4) for up to PROMISE_RUN_DEADLINE_MS, and a
 *   promise script that never returns holds it that long. Without a share per account, one account that
 *   sent four tries at once every 90 seconds held every slot, and every other person's screenshots,
 *   Design Book bench runs and Cultivar runs answered busy (security review portion 71, F-34313d6537).
 *
 *   THE LEASE is a record under the node's system identity, made with createMemoryIfAbsent, so it holds
 *   across processes on one database. A lease older than twice the run deadline is from a process that
 *   stopped, and the next run takes it over on its version.
 *
 *   THE OFFER LEASE is the same record shape under its own key: one first offer of a new name at a time
 *   per account, from the count of the account's parts to the write of the card, so two first offers at
 *   once cannot both pass MAX_PARTS_PER_ACCOUNT (security review U5, decision 17). A caller that finds
 *   it held waits for it a short while, because the section it guards takes milliseconds. A released
 *   offer lease is purged from the bin at once: one is taken for every first offer.
 *
 *   Both keys name the account. A released run lease lies in the bin, and an offer lease is there for
 *   the moment between its delete and its purge: the account erasure removes both from the bin and a
 *   held one too (accountLeaseKeys, erasure.ts; decision 19).
 * @structure RUN_BUSY_MESSAGE · takeRunLease(deps, account) → { release() } | null · takeOfferLease(deps, account) ·
 *   accountLeaseKeys(account)
 * @usage
 *   const lease = await takeRunLease(deps, account);
 *   if (!lease) return busyRun();
 *   try { await runPromises(...); } finally { await lease.release(); }
 * @version-history
 *   2026-12-26 — The offer lease (takeOfferLease) for the part limit, and accountLeaseKeys for the account
 *     erasure (security review U5, decisions 17 and 19). The run lease is unchanged.
 *   2026-12-26 — Initial (security review portion 71, F-34313d6537).
 */
import type { MemoryRecord } from '../../../storage/interface.js';
import { PROMISE_RUN_DEADLINE_MS } from './promise-run.js';
import { cultivarOwner, type CultivarDeps } from './store.js';

/** What a run answers when the same account runs promises already. */
export const RUN_BUSY_MESSAGE = 'Your account runs the promises of a part on this node already. One run of an account goes at a time: try again when that one has ended.';

const STALE_MS = 2 * PROMISE_RUN_DEADLINE_MS;
const leaseKey = (account: string): string => `cultivar.running.${account}`;
const offerLeaseKey = (account: string): string => `cultivar.offering.${account}`;
/** An offer lease older than this is from a process that stopped while it held one. */
const OFFER_STALE_MS = 60_000;
/** How long a first offer waits for another first offer of the same account to end. */
const OFFER_WAIT = { tries: 40, stepMs: 50 } as const;

/** Every lease record that names `account`, for the account erasure. */
export const accountLeaseKeys = (account: string): string[] => [leaseKey(account), offerLeaseKey(account)];

interface Lease { release(): Promise<void> }

/** The lease under `key`, or null while another holder has it and it is not stale. */
async function takeLease(deps: CultivarDeps, key: string, tag: string, staleMs: number, outOfBin = false): Promise<Lease | null> {
  const owner = cultivarOwner(deps.config);
  const now = new Date().toISOString();
  const record = (version: number, createdAt: string): MemoryRecord => ({
    key, ownerGaii: owner, value: { at: now }, visibility: 'private', tags: [tag], ttlHours: null, version, createdAt, updatedAt: now,
  });
  let held: MemoryRecord | null = await deps.storage.createMemoryIfAbsent(record(1, now));
  if (!held) {
    const cur = await deps.storage.getMemory(owner, key);
    const at = Date.parse(String((cur?.value as { at?: unknown } | null)?.at ?? ''));
    if (cur && Number.isFinite(at) && Date.now() - at < staleMs) return null;
    held = cur ? await deps.storage.setMemoryIfVersion(record(cur.version + 1, cur.createdAt), cur.version) : await deps.storage.createMemoryIfAbsent(record(1, now));
    if (!held) return null;
  }
  const version = held.version;
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      // Only what is in the bin is purged: a lease another caller took meanwhile is live and stays.
      if (await deps.storage.deleteMemoryIfVersion(owner, key, version) && outOfBin) await deps.storage.purgeBinnedMemory(owner, [key]);
    },
  };
}

/** The account's run lease, or null while another run of the account holds it. */
export async function takeRunLease(deps: CultivarDeps, account: string): Promise<Lease | null> {
  return takeLease(deps, leaseKey(account), 'cultivar-run', STALE_MS);
}

/** The account's offer lease, waited for while another first offer of the account holds it; null when it stays held. */
export async function takeOfferLease(deps: CultivarDeps, account: string): Promise<Lease | null> {
  for (let i = 0; i < OFFER_WAIT.tries; i++) {
    const lease = await takeLease(deps, offerLeaseKey(account), 'cultivar-offer', OFFER_STALE_MS, true);
    if (lease) return lease;
    await new Promise<void>((done) => setTimeout(done, OFFER_WAIT.stepMs));
  }
  return null;
}
