/**
 * @file src/services/moderation/staff.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who moderates this node: the operator, or an account the operator gave the moderator role.
 *   A moderator reads reported content, decides reports and appeals, and hides or deletes one piece of
 *   content. The role opens no setting, no account and no other admin page.
 *
 *   THE RULE is the operator check's (services/operator/principal.ts), with the second role beside it. The
 *   person passes on the role of their account. Something acting for them passes on the exact word:
 *   operator:admin for an operator's agent, or operator:moderate for the agent of an operator or a
 *   moderator. No wildcard carries either word. A session from another node and a signed-out visitor never
 *   pass, and neither does an app grant.
 *
 *   The role is read from the account record on every question and is never written on a token, so taking
 *   the role away ends it at once.
 * @structure StaffAuth · moderatorCheck() · isStaffAccount()
 * @usage const who = await moderatorCheck(storage, auth); if (!who.ok) return notFound();
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, row 9).
 */
import type { Storage } from '../../storage/interface.js';
import { isForeignPrincipal, localAccountName, localAccountOf } from '../../utils/gaii.js';
import { MODERATOR_ROLE, isOperatorAccount } from '../../utils/operator-account.js';
import { OPERATOR_MODERATE_SCOPE, scopeIsCovered } from '../../utils/scope-coverage.js';
import { actsForSomeone, askOperator } from '../operator/principal.js';

/** The session as a route or a tool holds it. */
export interface StaffAuth {
    sub: string;
    owner?: string;
    roles?: readonly string[];
    scopes?: readonly string[];
    federated?: boolean;
    anonymous?: boolean;
}

export type StaffAnswer = { ok: true; name: string; operator: boolean } | { ok: false };

/** Is this caller an operator or a moderator of the node, in person or through an agent that holds the word? */
export async function moderatorCheck(storage: Storage, auth: StaffAuth | null | undefined): Promise<StaffAnswer> {
    if (!auth?.sub || auth.anonymous || isForeignPrincipal(auth) || auth.roles?.includes('app')) return { ok: false };
    const caller = {
        sub: auth.sub,
        ...(auth.owner !== undefined ? { owner: auth.owner } : {}), ...(auth.roles ? { roles: auth.roles } : {}),
        ...(auth.scopes ? { scopes: auth.scopes } : {}),
    };
    const operator = await askOperator(storage, caller);
    if (operator.ok) return { ok: true, name: operator.name, operator: true };
    const name = localAccountName(auth.owner ?? auth.sub);
    const account = name ? await storage.getOwner(name) : null;
    if (!account || account.disabledAt || !(isOperatorAccount(account) || account.roles.includes(MODERATOR_ROLE))) return { ok: false };
    if (actsForSomeone(caller) && !scopeIsCovered(auth.scopes ?? [], OPERATOR_MODERATE_SCOPE)) return { ok: false };
    return { ok: true, name: account.name, operator: false };
}

/** Is the account behind this identity an operator's or a moderator's now? For a decision read afterwards. */
export async function isStaffAccount(storage: Storage, identity: string | undefined): Promise<boolean> {
    const name = identity ? localAccountOf(identity) : null;
    const account = name ? await storage.getOwner(name) : null;
    return !!account && (isOperatorAccount(account) || account.roles.includes(MODERATOR_ROLE));
}
