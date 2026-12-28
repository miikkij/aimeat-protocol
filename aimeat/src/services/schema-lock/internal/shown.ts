/**
 * @file src/services/schema-lock/internal/shown.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which node-wide schema locks the list shows to its caller (Jouni, 2026-12-25).
 *
 *   A node-wide lock's row names its holder and, under `organism.`, an organism's id. On a node whose
 *   accounts do not know each other that is a list of accounts and of private shared places. The list
 *   therefore shows a caller:
 *   - the node's own locks: its seeder's, a reserved name's, and those of an operator's account;
 *   - the locks under `organism.<id>` of the organisms the caller is an active member of;
 *   - the lock a CSM owns, to whoever may read that CSM (services/csm/readers.ts), as before;
 *   - a lock the caller's own account holds, which may be node-wide from before 2026-12-25.
 *   The operator sees every row. A caller with no sign-in, and the shared anonymous identity, see the
 *   first of these only: the locks that concern everybody, and so no ordinary account's name. The locks
 *   on the caller's own records are not decided here: they are listed by account
 *   (services/schema-lock/write.ts listSchemaLocks).
 *
 *   READING ONE LOCK by its key is narrowed for the keys of a private organism only, which a caller with
 *   no relation to it is told nothing of. Any other is read by its key: a program that writes a record
 *   needs its shape, also without a sign-in, and it names the key already (readSchemaLock).
 * @structure locksShownTo(deps, viewer, locks)
 * @usage const rows = await locksShownTo({ storage, config }, caller, await storage.listSchemas(prefix, { heads: true }));
 * @version-history
 *   2026-12-28 — The CSMs of the `csm.` rows are read once (security review portion 87, F-1).
 *   2026-12-27 — The lock of a closed account's CSM is not listed (consumer accounts phase 5).
 *   2026-12-26 — The header says what reading one lock by its key tells (write.ts lockKnownTo).
 *   v1.2.0 — 2026-12-26 — Takes locks without their schemas (security review portion 72).
 *   v1.1.0 — 2026-12-26 — `viewer` may be null: the list answers a caller with no sign-in too.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { SchemaLockHead, Storage } from '../../../storage/interface.js';
import { RESERVED_NAMES, localAccountOf } from '../../../utils/gaii.js';
import { isNodeSeedLock } from '../../../utils/node-seed-lock.js';
import { isOperatorAccount } from '../../../utils/operator-account.js';
import { isOrganismMember } from '../../audience.js';
import type { CallerContext } from '../../caller-context.js';
import { lockHolderAccount } from '../../csm/erased-lock-holders.js';
import { csmShownTo } from '../../csm/readers.js';
import { accountOfNamespace } from '../account.js';

const ORGANISM_LOCK = /^organism\.([^.*]+)(?:\.|$)/;

/** Ask `ask` once per name, however many rows name it. */
function once(ask: (name: string) => Promise<boolean>): (name: string) => Promise<boolean> {
  const known = new Map<string, Promise<boolean>>();
  return (name) => {
    let answer = known.get(name);
    if (!answer) { answer = ask(name); known.set(name, answer); }
    return answer;
  };
}

/** The rows of `locks` (node-wide ones) that `viewer`, null for nobody signed in, may see in the list. */
export async function locksShownTo<Lock extends SchemaLockHead>(
  deps: { storage: Storage; config: AimeatConfig }, viewer: CallerContext | null, locks: readonly Lock[],
): Promise<Lock[]> {
  const { storage, config } = deps;
  const sees = { all: viewer ? await viewer.operator() : false, account: viewer ? accountOfNamespace(viewer.owner) : null };
  const operatorHolds = once(async name => isOperatorAccount(await storage.getOwner(name)));
  const memberOf = once(async id => !!viewer && isOrganismMember(storage, id, viewer.auth));
  /** The node's own, or held by an operator's account. */
  const ofTheNode = async (lock: Lock, holder: string | null): Promise<boolean> =>
    isNodeSeedLock(lock.lockedBy) || RESERVED_NAMES.has(localAccountOf(lock.lockedBy) ?? '')
    || (holder !== null && await operatorHolds(holder));

  // The CSMs in one read: one read per row made the list as slow as the number of `csm.` locks.
  const csms = new Map(locks.some(l => l.keyPattern.startsWith('csm.')) ? (await storage.listCsms()).map(c => [c.name, c]) : []);

  const shown: Lock[] = [];
  for (const lock of locks) {
    const holder = lockHolderAccount(lock.lockedBy, config.nodeId);
    if (lock.keyPattern.startsWith('csm.')) {
      const csm = csms.get(lock.keyPattern.slice('csm.'.length));
      if (csm && csm.jsonSchemaKey === lock.keyPattern) {
        if (await csmShownTo(storage, csm, viewer?.auth ?? null) && (viewer || await ofTheNode(lock, holder))) shown.push(lock);
        continue;
      }
    }
    const organism = ORGANISM_LOCK.exec(lock.keyPattern)?.[1];
    if (sees.all
      || isNodeSeedLock(lock.lockedBy) || RESERVED_NAMES.has(localAccountOf(lock.lockedBy) ?? '')
      || (holder !== null && holder === sees.account)
      || (organism ? await memberOf(organism) : await ofTheNode(lock, holder))) shown.push(lock);
  }
  return shown;
}
