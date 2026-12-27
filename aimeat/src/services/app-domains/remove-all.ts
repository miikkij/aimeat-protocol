/**
 * @file src/services/app-domains/remove-all.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every own domain of one app, or of one owner, goes: the rows, through the one removal
 *   (store.ts removeRow), which hands the certificates the task got to its removal list and keeps an
 *   operator's suspension. The app delete sweep (services/app/delete-sweep.ts), an app transfer
 *   (services/app/transfer/internal/steps.ts) and account erasure (services/owner/erasure.ts) call these. They
 *   live apart from service.ts because service.ts records the app audit log (services/app-audit/audit.ts),
 *   whose module chain reaches the delete sweep, and an import back from the sweep closed a cycle.
 * @structure changed · removeDomainsOfApp · removeDomainsOfOwner
 * @usage await removeDomainsOfApp({ storage, config }, 'alice', 'calendar.html');
 * @version-history
 *   v1.1.1 — 2026-12-22 — A row goes only while it is still that app's or owner's, and one written meanwhile
 *     goes the same way (portion 30, the shapes the change-prover named).
 *   v1.1.0 — 2026-12-22 — Each row goes through removeRow: only a name with a certificate of the task's is
 *     handed to it, and an operator's suspension stays (security review portion 30, F-a7bee05be2, F-b9b1be5f52).
 *   v1.0.0 — 2026-12-02 — Moved unchanged from service.ts to break the import cycle through app-audit/audit.ts.
 */
import { emitChange } from '../event-bus.js';
import type { AppDomainRow } from '../../storage/interface.js';
import { removeRow, type DomainCtx } from '../app-domains-record/store.js';
import { refreshAppDomains } from '../app-domains-record/registry.js';
import { appIdOf, type AppDomainRecord } from '../app-domains-record/contract.js';

/** Read the served addresses again and tell the pages. */
export async function changed(ctx: DomainCtx): Promise<void> {
  await refreshAppDomains(ctx);
  emitChange('app-domains');
  emitChange('apps');
}

/**
 * Each row `list` answers goes, while it is still `theirs`: a name that another account proved or added
 * since the list was read is not touched. The list is read again until it names nothing that goes, so a
 * row written meanwhile goes the same way, with its marks. How many went.
 */
async function removeEach(ctx: DomainCtx, list: () => Promise<AppDomainRow[]>, theirs: (cur: AppDomainRecord) => boolean): Promise<number> {
  let n = 0;
  for (let gone = 1; gone > 0;) {
    gone = 0;
    for (const row of await list()) if (await removeRow(ctx, row.domain, theirs)) gone++;
    n += gone;
  }
  return n;
}

/** Every address of one app goes (the app is deleted, or given away without its addresses). */
export async function removeDomainsOfApp(ctx: DomainCtx, owner: string, filename: string): Promise<number> {
  const appId = appIdOf(owner, filename);
  const removed = await removeEach(ctx, () => ctx.storage.listAppDomainsOfApp(appId), cur => cur.owner === owner && cur.filename === filename);
  // The rows whose record does not read hold no mark to keep: the delete by app takes them.
  const n = removed + (await ctx.storage.deleteAppDomainsByApp(appId)).length;
  if (n) await changed(ctx);
  return n;
}

/** Every address of one owner goes (account erasure). */
export async function removeDomainsOfOwner(ctx: DomainCtx, owner: string): Promise<number> {
  const ghii = `${owner}@${ctx.config.nodeId}`;
  const n = await removeEach(ctx, () => ctx.storage.listAppDomainsOfOwner(ghii), cur => cur.owner === owner) + await ctx.storage.deleteAppDomainsByOwner(ghii);
  if (n) await changed(ctx);
  return n;
}
