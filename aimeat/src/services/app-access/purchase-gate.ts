/**
 * @file src/services/app-access/purchase-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app's own gates, asked by POST /v1/app-store/purchase before any morsel moves. The
 *   purchase stored the app's bytes in the receipt and GET /v1/app-store/purchases/:txId gave them to
 *   the buyer, past every gate the apex read (routes/apps/read.ts) applies before the licence check: the
 *   operator's hiding, the access code, and who the app opens for (secaudit2026oct26,
 *   app-store:purchase-returns-content-past-app-gates).
 *
 *   - An app the operator hid answers as a missing one, as the read does.
 *   - An app that opens for chosen people only refuses a buyer who is not among them, with the read's
 *     sentence: they could not open what they bought.
 *   - An access code does not stop the purchase: a buyer who holds the code is told to buy by the read
 *     after they gave it, and buys as before. Without the right code the receipt carries no copy of the
 *     app, and the app opens on the apex with the code and the licence, as it always did.
 *   An operator passes all three, with the operator trail the read writes.
 *
 *   appSaleRefused is the hide's question for every other sale of the app: its products, its
 *   memberships and its tools (security review portion 22, C2).
 * @structure PurchaseGate · appPurchaseGate(deps, auth, app, code, guesser) · appSaleRefused(app)
 * @usage
 *   const gate = await appPurchaseGate({ storage, config }, req.auth, app, codeOf(req), { address: req.ip });
 *   if (gate.kind === 'refused') return res.status(gate.status).json(error(nodeId, gate.code, gate.message));
 *   if (appSaleRefused(app)) throw new CommerceError('APP_NOT_FOUND', 404, …);
 * @version-history
 *   2026-12-28 — Comment only: a renewal waits while only the owner opens the app (security review portion 87).
 *   2026-12-26 — An app only its owner opens sells nothing new, and is a missing one to a buyer.
 *   2026-12-16 — appSaleRefused: an app the operator hid opens no new sale of its products, memberships
 *     or tools; renewals and purchases opened before the hide go on (C2, F-8caf6a103a). A wrong access
 *     code is counted per buyer and per app (services/app-access/access-code.ts, F-b23b94a075). Security
 *     review portion 22.
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { appIsOwnerOnly, appNeedsSignIn, mayOpenApp } from './access.js';
import { operatorOverride } from '../operator/override.js';
import { appCodeMatches, type AppCodeGuesser } from './access-code.js';

export type PurchaseGate =
  | { kind: 'ok'; withholdContent: boolean }
  | { kind: 'refused'; status: 403 | 404; code: 'NOT_FOUND' | 'ACCESS_DENIED'; message: string };

type GateAuth = Parameters<typeof operatorOverride>[2] & Parameters<typeof mayOpenApp>[3];

/**
 * What the app's own gates say to this buyer. `code` is the access code the buyer sent, if any;
 * `guesser` whom a wrong one is counted against (the request's address).
 */
export async function appPurchaseGate(
  deps: { storage: Storage; config: AimeatConfig }, auth: GateAuth, app: AppRecord, code: string | undefined,
  guesser: AppCodeGuesser = {},
): Promise<PurchaseGate> {
  const { storage, config } = deps;
  let operatorRead: boolean | undefined;
  const operatorReads = async (): Promise<boolean> => (operatorRead ??= await operatorOverride(
    storage, config, auth, { ownerOf: app.ownerName, area: 'app', action: 'read', subject: app.filename }));

  const missing: PurchaseGate = { kind: 'refused', status: 404, code: 'NOT_FOUND', message: `App "${app.filename}" not found for owner "${app.ownerName}"` };
  if (app.operatorHidden && !(await operatorReads())) return missing;
  if (appNeedsSignIn(config, app) && !(await mayOpenApp(storage, config, app, auth)) && !(await operatorReads())) {
    // An app only its owner opens is a missing one to a buyer, as its read answers (read-gate.ts).
    return appIsOwnerOnly(app) ? missing
      : { kind: 'refused', status: 403, code: 'ACCESS_DENIED', message: 'This app opens for the people its owner chose, and you are not among them.' };
  }
  // The code is counted per buyer and per app (services/app-access/access-code.ts): past the limit the
  // receipt carries no copy, as for a wrong code.
  const withholdContent = !!app.accessCode && (await appCodeMatches(app, code, guesser)) !== 'match' && !(await operatorReads());
  return { kind: 'ok', withholdContent };
}

/**
 * Whether the app is refused a new sale of anything it sells (a product, a membership, a tool): when
 * the operator hid it, and when only its owner opens it, since nobody could buy what they cannot
 * open. Setting `access` to 'owner' is not refused for an app that sells; its sales stop here. Asked
 * by every path that opens a sale (the product purchase, the membership bought with or without an
 * account, the checkout's membership and app-tool lines, the routes that list what the app sells, and
 * the owner's shopping feed). Nothing passes it: a sale has no owner or
 * operator caller to exempt. A sale already made (a renewal, a purchase opened before the app was
 * closed and completed after it) does not ask it. A renewal has a rule of its own: while only the owner
 * opens the app it waits and charges nobody (commerce/subscriptions.ts). Each path answers with its own missing-app refusal.
 */
export function appSaleRefused(app: Pick<AppRecord, 'operatorHidden' | 'access'> | null | undefined): boolean {
  return !!app?.operatorHidden || appIsOwnerOnly(app);
}
