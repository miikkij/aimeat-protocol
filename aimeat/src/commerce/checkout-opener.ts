/**
 * @file src/commerce/checkout-opener.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which app opened a checkout, and which checkouts an app grant reaches.
 *
 *   THE RULE (Jouni, 2026-12-30). An app grant lists, reads, changes, cancels and removes the checkouts the
 *   app opened, and no other one of the account. The person and the person's agents reach every checkout of
 *   the account, an app's too. A checkout stored before the opener was kept names none, so an app does not
 *   see it.
 *
 *   PAYING IS ANOTHER QUESTION. The card page and the completion ask contract:spend and the ceiling the
 *   person set for the app (commerce/app-checkout-reach.ts checkoutSpendRefusal), whoever opened the checkout.
 *
 *   THE SAME APP is the same `owner/file.html`, or the same grant: an app the person signs in to again gets a
 *   new grant and keeps its checkouts.
 * @structure CheckoutOpener · OpenerAuth · openingApp · openerReaches
 * @usage
 *   openedBy: openingApp(req.auth!);
 *   if (!openerReaches(session, req.auth!)) throw new CommerceError('SESSION_NOT_FOUND', 404, …);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { equalAppId } from '../utils/app-name-match.js';

/** The app that opened a checkout, as the checkout keeps it: `owner/file.html` and the id of its grant. */
export interface CheckoutOpener { app: string; grant: string }

/** The fields of a session's token that say whether an app holds it, and which. */
export interface OpenerAuth { roles: string[]; app?: string; app_grant?: string }

/** The app behind this token, or undefined for the person, an agent and an ecosystem app. */
export function openingApp(auth: OpenerAuth): CheckoutOpener | undefined {
  return auth.roles.includes('app') ? { app: auth.app ?? '', grant: auth.app_grant ?? '' } : undefined;
}

/** Whether this caller may list, read, change, cancel and remove the checkout. The account is asked before this. */
export function openerReaches(session: { openedBy?: CheckoutOpener }, auth: OpenerAuth): boolean {
  const app = openingApp(auth);
  if (!app) return true;
  const by = session.openedBy;
  if (!by) return false;
  return (!!app.grant && app.grant === by.grant) || (!!app.app && equalAppId(app.app, by.app));
}
