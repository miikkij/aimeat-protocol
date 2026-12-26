/**
 * @file src/services/db/packages-tab-db-service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Purpose-built Application DB Service for the profile Packages tab — the ONE call behind
 *   GET /v1/packages/tab. The tab mounts a 4-request fan-out: installed instances + the owner's packages
 *   + newest template listings (three LOCAL reads) plus a cross-node federation-templates call. This
 *   folds the THREE local reads into one read scope; the federation section stays on its own best-effort
 *   outbound call (a composite must not make cross-node HTTP that could slow/fail the local view). Each
 *   section is returned in its source endpoint's payload shape. Single-master: the Packages tab mount.
 *
 * @structure PackagesTabService.overview(owner) → { instances, packages, templates, available }
 * @usage const p = await createPackagesTabService(storage).overview(owner);
 * @version-history
 *   2026-12-26 — The newest listings are without the operator's review, but for the publisher's own
 *     (packages/catalogue/gallery-view.ts; security review portion 63, F-914a3432f6).
 *   2026-12-26 — The own and the public packages carry no component content (security review portion 63,
 *     F-a0f1331112).
 *   v1.3.1 — 2026-12-05 — The own and the public lists are one row per package (latestPerGroup), the
 *     version an install takes; the page showed the oldest version of a package with several.
 *   v1.3.0 — 2026-10-31 — `forSale` (packages their authors sell to accounts), `purchases` (what the
 *     owner bought) and `selling` (the sale of each own package), for the page's Buy and Sales.
 *   v1.2.0 — 2026-09-05 — The owner's own list carries DRAFTS. It was filtered to published, which
 *     hid exactly the packages whose author still had something to do about them: a draft is
 *     installable by nobody, including its author, and one that cannot be seen cannot be published.
 *     Archived ones are dropped in the service, since the storage filter takes one status at a time.
 *   v1.1.0 — 2026-09-03 — `available`: every author's public published packages, so the page shows
 *     what is on offer as one list joined with the template listings (design canvas "AIMEAT
 *     Paketit-sivu"); the old page's Browse view listed only the owner's own.
 *   v1.0.0 — 2026-07-16 — Phase 4: fold the Packages tab's 3 local reads into one composite (federation stays separate).
 */
import type { Storage } from '../../storage/interface.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import { listingFor } from '../packages/catalogue/gallery-view.js';
import { listForSale,purchasesOf, saleView } from '../packages/sale/package-account-sale.js';
import { readAccountSale } from '../packages/sale/package-account-entitlement.js';

export interface PackagesOverview {
  instances: { instances: unknown[]; total: number };
  packages: { packages: unknown[]; total: number };
  templates: { templates: unknown[]; total: number };
  /** What is on offer to install: every author's public, published packages. The page joins these
   *  with the template listings by group id into one list, so a package is never shown twice. */
  available: { packages: unknown[]; total: number };
  /** Packages their authors sell to accounts of this node, as listings with the price. */
  forSale: { packages: unknown[]; total: number };
  /** What the owner bought. */
  purchases: { purchases: unknown[] };
  /** The sale of each of the owner's own packages that has one, by group id. */
  selling: Record<string, unknown>;
}

export class PackagesTabService {
  constructor(private readonly storage: Storage) {}

  /**
   * The Packages tab mount for one owner in a single read scope. Mirrors the three local endpoints the
   * tab fans out on load (their default params): installed instances, the owner's own packages (author =
   * owner, so private ones are included), and the newest listed templates.
   */
  overview(owner: string): Promise<PackagesOverview> {
    return runInReadScope(async () => {
      const [inst, pkg, tpl, pub] = await Promise.all([
        this.storage.listInstances({ owner, status: 'installed', limit: 50, offset: 0 }),
        // author === owner → visibility left unset so the owner sees their own private packages too
        // (mirrors GET /v1/packages when author matches the authed owner).
        //
        // AND STATUS LEFT UNSET, so a DRAFT appears. Filtering to published hid exactly the packages
        // whose author still has something to do about them: a draft is installable by nobody,
        // including its author, and one that cannot be seen cannot be published either. Archived ones
        // are dropped below rather than by the query, because the filter takes one status at a time.
        // One row per package: the version an install takes. Every version was a row of its own, and
        // the page kept the last it read for a group, the oldest, so a copy on the newest version read
        // as having a newer one.
        // Both lists without component content (storage/package-list-projection.ts): the page shows none.
        this.storage.listPackages({ author: owner, latestPerGroup: true, withoutContent: true, limit: 60, offset: 0 }),
        this.storage.listTemplateListings({ sort: 'newest', status: 'listed', limit: 20, offset: 0 }),
        // Mirrors GET /v1/packages with no author: public and published, every author.
        this.storage.listPackages({ status: 'published', visibility: 'public', latestPerGroup: true, withoutContent: true, limit: 100, offset: 0 }),
      ]);
      const ownLive = pkg.packages.filter(p => p.status !== 'archived').slice(0, 50);
      // Packages their authors sell to accounts here, the caller's own purchases, and the sale of
      // each of the caller's own packages (services/packages/sale/package-account-sale.ts).
      const [forSale, purchases] = await Promise.all([listForSale(this.storage, { limit: 100 }), purchasesOf(this.storage, owner)]);
      const selling: Record<string, unknown> = {};
      for (const p of ownLive) {
        const sale = await readAccountSale(this.storage, p.packageGroupId);
        if (sale) selling[p.packageGroupId] = { ...saleView(sale), sales: sale.purchases.filter(x => x.state === 'paid').length };
      }
      return {
        instances: { instances: inst.instances, total: inst.total },
        packages: { packages: ownLive, total: ownLive.length },
        templates: { templates: tpl.listings.map(l => listingFor(l, { owner, operator: false })), total: tpl.total },
        available: { packages: pub.packages, total: pub.total },
        forSale: { packages: forSale.packages, total: forSale.total },
        purchases: { purchases },
        selling,
      };
    });
  }
}

/** Assemble the Packages tab composite over the given storage. */
export function createPackagesTabService(storage: Storage): PackagesTabService {
  return new PackagesTabService(storage);
}
