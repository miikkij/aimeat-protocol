/**
 * @file src/services/app-domains/remove-all.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every own domain of one app, or of one owner, goes: the rows, and the certificates
 *   to the certificate task's removal list. The app delete sweep (services/app/delete-sweep.ts) and
 *   account erasure (services/owner/erasure.ts) call these. They live apart from service.ts because
 *   service.ts records the app audit log (services/app/audit.ts), whose module chain reaches the
 *   delete sweep, and an import back from the sweep closed a cycle.
 * @structure changed · removeDomainsOfApp · removeDomainsOfOwner
 * @usage await removeDomainsOfApp({ storage, config }, 'alice', 'calendar.html');
 * @version-history
 *   v1.0.0 — 2026-12-02 — Moved unchanged from service.ts to break the import cycle through app/audit.ts.
 */
import { emitChange } from '../event-bus.js';
import { listDomainsOfOwner, retire, type DomainCtx } from './store.js';
import { refreshAppDomains } from './registry.js';
import { appIdOf } from './contract.js';

/** Read the served addresses again and tell the pages. */
export async function changed(ctx: DomainCtx): Promise<void> {
  await refreshAppDomains(ctx);
  emitChange('app-domains');
  emitChange('apps');
}

/** Every address of one app goes (the app is deleted): rows, and certificates to the removal list. */
export async function removeDomainsOfApp(ctx: DomainCtx, owner: string, filename: string): Promise<number> {
  const rows = await ctx.storage.deleteAppDomainsByApp(appIdOf(owner, filename));
  if (rows.length === 0) return 0;
  await retire(ctx, rows.map(r => r.domain));
  await changed(ctx);
  return rows.length;
}

/** Every address of one owner goes (account erasure). */
export async function removeDomainsOfOwner(ctx: DomainCtx, owner: string): Promise<number> {
  const list = await listDomainsOfOwner(ctx, owner);
  const n = await ctx.storage.deleteAppDomainsByOwner(`${owner}@${ctx.config.nodeId}`);
  if (list.length) await retire(ctx, list.map(r => r.domain));
  if (n) await changed(ctx);
  return n;
}
