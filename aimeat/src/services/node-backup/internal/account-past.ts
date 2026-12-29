/**
 * @file src/services/node-backup/internal/account-past.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What was read out of a backup for one account, held against who is here now, before anything of
 *   it is compared. Three things are taken out or renamed:
 *   an agent that was removed and made again under the same name does not get the earlier agent's data;
 *   an organism the person shared with others at the time of the backup gives only what the person wrote,
 *   also when the others have left since; and a writer whose account is gone, or was made after the row, is
 *   named by a pseudonym, as the erasure of an account names them (storage/erased-account-records.ts).
 * @structure settlePast(ctx, scope, stage, found)
 * @usage const scope = await settlePast(ctx, asked, stage, found); // internal/account-read.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security reading of the restore of one account).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AccountStage, Cell, Cells, StageFound } from '../../../storage/backup/account-stage.js';
import { whenMs } from '../../../storage/backup/ended-rights.js';
import { erasedPartyPseudonym } from '../../../storage/erased-party.js';
import { localAccountOf } from '../../../utils/gaii.js';
import { isAnOrganismNamespace, organismNamespace, WRITTEN_BY_TAG } from '../../place/own-namespace.js';
import type { AccountScope } from './account-scope.js';

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/** One pseudonym for each account that is gone, the same on every row of this reading. */
function writersNow(storage: Pick<Storage, 'getOwner'>): (identity: string, written: Cell | undefined) => Promise<string> {
  const made = new Map<string, number | null>();
  const names = new Map<string, string>();
  return async (identity, written) => {
    // A receiver writes as receiver:<account>/<name>@<node>.
    const account = /^receiver:([^/]+)\//.exec(identity)?.[1] ?? localAccountOf(identity);
    // Another node's identity, a pseudonym and the server's own names are no account of this server.
    if (!account || /^(erased|ext|system|organism|app):/.test(account)) return identity;
    if (!made.has(account)) { const o = await storage.getOwner(account); made.set(account, o ? whenMs(o.createdAt) : null); }
    const since = made.get(account);
    if (since !== null && since !== undefined && since <= whenMs(text(written))) return identity;
    if (!names.has(account)) names.set(account, erasedPartyPseudonym());
    return names.get(account)!;
  };
}

/** Take out and rename what does not hold any more. Answers the scope the comparison uses. */
export async function settlePast({ storage }: { storage: Storage }, scope: AccountScope, stage: AccountStage, found: StageFound): Promise<AccountScope> {
  const { who } = scope;
  // An agent of the same name that was made after the backup is another agent.
  for (const [gaii, now] of scope.agents) {
    const then = found.agents.get(gaii);
    if (then === undefined || whenMs(text(then)) !== whenMs(now)) found.removed_agents += stage.dropHeldBy([gaii]);
  }
  const organisms = new Map(scope.organisms);
  for (const [id, here] of organisms) {
    if (!here.alone) continue;
    const members = found.members.get(id) ?? new Set<string>();
    if (members.size > 0 && [...members].every(m => m === who.owner || m === who.ghii)) continue;
    organisms.set(id, { ...here, alone: false });
    stage.dropHeldBy([id, organismNamespace(id)]);
    stage.dropRowsOfOthers(id, [...who.identities]);
  }
  const nameNow = writersNow(storage);
  const seen = new Set<string>([...who.identities]);
  for (const part of stage.rows('workspace_row')) {
    for (const r of part) {
      const next: Cells = {};
      for (const column of ['createdBy', 'updatedBy']) {
        const is = text(r.cells[column]);
        if (!is || seen.has(is)) continue;
        const name = await nameNow(is, r.cells.createdAt);
        if (name !== is) next[column] = name;
      }
      if (Object.keys(next).length > 0) stage.rewrite(r.at, { ...r.cells, ...next });
    }
  }
  for (const part of stage.rows('memory')) {
    for (const r of part) {
      if (!isAnOrganismNamespace(text(r.cells.ownerGaii))) continue;
      const is = new RegExp(`${WRITTEN_BY_TAG}([^",}\\s]+)`).exec(text(r.cells.tags))?.[1];
      if (!is || seen.has(is)) continue;
      const name = await nameNow(is, r.cells.createdAt);
      if (name !== is) stage.rewrite(r.at, { ...r.cells, tags: text(r.cells.tags).replaceAll(`${WRITTEN_BY_TAG}${is}`, `${WRITTEN_BY_TAG}${name}`) });
    }
  }
  return { ...scope, organisms };
}
