/**
 * @file src/services/account/product-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page a buyer is sent to when something happens to what a contract gives: the operator
 *   stopped it (./contracts-stopped-notice.ts), or the product ended (services/exchange/product-ended.ts).
 *   In a file of its own, because the exchange took it from the notice, whose other imports lead back to
 *   the exchange.
 * @structure productPage(ext)
 * @usage const link = productPage(entitlement.ext);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved unchanged from services/account/contracts-stopped-notice.ts.
 */
import { appDeepLink } from '../app/deep-link.js';
import { parseDatapackageCoordinate } from '../exchange/datapackage.js';

/**
 * Where the buyer used what the contract gives: the data package's page, the app, or the extensions page.
 * The node has no page that lists a person's contracts, so the notice leads to the product.
 */
export function productPage(ext: string): string {
  const pkg = parseDatapackageCoordinate(ext);
  if (pkg) return `/v1/dataset/${encodeURIComponent(pkg.ownerName)}/${encodeURIComponent(pkg.name)}`;
  if (ext.startsWith('apptool:')) return appDeepLink(ext.slice('apptool:'.length));
  // Agent work: the messages with the agent who does it are where it was ordered and delivered.
  if (ext.startsWith('agentwork:')) return '/v1/profile?tab=inbox';
  return '/v1/profile?tab=extensions';
}
