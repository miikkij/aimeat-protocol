/**
 * @file src/routes/apps/sale-app.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app a sale route names, for routes/apps/products.ts and routes/apps/membership.ts,
 *   which each kept their own copy of this lookup. A route that lists what the app sells or opens a new
 *   sale asks the hide too: an app the operator hid answers as a missing one (services/app-access/purchase-gate.ts
 *   appSaleRefused; security review portion 22, C2, F-8caf6a103a, remark 2). A route about a sale already
 *   made (completing, reading or using a purchase opened before the hide) passes with that purchase's id,
 *   and any other id gets the missing app's answer.
 * @structure SaleApp · saleAppOf(config, storage, req, res, { newSale } | { holds })
 * @usage const app = await saleAppOf(config, storage, req, res, { newSale: true }); if (!app) return;
 * @version-history
 *   2026-12-26 — `holds`: a closed app is named only to the holder of one of its purchases.
 *   2026-12-26 — An app only its owner opens answers as a missing one to a new sale too, except to its owner's read.
 *   2026-12-16 — Initial: the two route copies of `appOf`, with the hide for a new sale (security review portion 22).
 */
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { error } from '../../middleware/envelope.js';
import { resolveGhii } from '../../utils/ghii-resolver.js';
import { appNotFoundMessage, resolveAppFilename } from '../../services/app-record/app-ref.js';
import { appIsOwnerOnly, mayOpenApp } from '../../services/app-access/access.js';
import { appSaleRefused } from '../../services/app-access/purchase-gate.js';

const OWNER_RE = /^[A-Za-z0-9_-]{1,60}$/;

/** The app a sale route names: its owner as named, its file (`club` → `club.html`), `owner/file`, the owner's GHII. */
export interface SaleApp { owner: string; filename: string; appId: string; ownerGhii: string }

/** Whether the request names a purchase that exists in this app: the caller holds its id, which is what the seller's page gave them. */
export type HoldsPurchase = (appId: string) => Promise<boolean>;

/**
 * The app the route names, or null after the 404 a missing app gets. An app closed to new sales gets it
 * too: from a route that opens a sale always, and from a route about a sale already made unless the
 * request names that sale (`holds`).
 */
export async function saleAppOf(
  config: AimeatConfig, storage: Storage, req: Request, res: Response, opts: { newSale: true } | { holds: HoldsPurchase },
): Promise<SaleApp | null> {
  const owner = String(req.params.owner ?? '');
  const notFound = (): null => { res.status(404).json(error(config.nodeId, 'NOT_FOUND', appNotFoundMessage(String(req.params.filename ?? '')))); return null; };
  if (!OWNER_RE.test(owner)) return notFound();
  const ownerGhii = await resolveGhii(storage, owner, config);
  const filename = await resolveAppFilename(storage, { ownerGaii: ownerGhii }, String(req.params.filename ?? ''));
  const app = await storage.getApp(ownerGhii, filename);
  // The owner of an app only they open still reads what it sells, on its page and in its settings; the
  // sale itself is refused where it is opened (commerce/product-sale.ts, commerce/membership-sale.ts).
  const ownRead = !!app && !app.operatorHidden && appIsOwnerOnly(app) && await mayOpenApp(storage, config, app, req.auth);
  if (!app) return notFound();
  const appId = `${owner}/${filename}`;
  if (!ownRead && appSaleRefused(app) && !('holds' in opts && await opts.holds(appId))) return notFound();
  return { owner, filename, appId, ownerGhii };
}
