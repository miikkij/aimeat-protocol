/**
 * @file src/services/operator/account-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The state of ONE account for the operator, and the switch that keeps it read only. The routes
 *   (routes/admin/account-state.ts) and the MCP tools aimeat_admin_account_state and
 *   aimeat_admin_account_read_only both run these functions. The caller proves the operator first.
 *
 *   THE STATES. `active` writes; `read_only` signs in, reads and exports (services/account/read-only.ts);
 *   `closed` does not sign in (services/owner/lifecycle.ts); `deleted` is known only on a node that keeps
 *   the names of deleted accounts (services/account-name/account-name.ts), elsewhere a deleted account is
 *   NOT_FOUND as a name nobody had. Read only and closed are two settings: an account that is both answers
 *   `closed`, and is read only again when it is opened.
 *
 *   EVERY CALL MAY BE SENT AGAIN. A program that got no answer sends the same call once more. Setting the
 *   state an account already has changes nothing, keeps the time it was set, writes no line in the
 *   person's account history and answers `changed: false`.
 * @structure AccountStateView · accountStateView · setAccountReadOnly
 * @usage const r = await setAccountReadOnly({ config, storage }, actor, 'alice', { on: true, reason: 'The invoice is open.' });
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 7).
 */
import type { AimeatConfig } from '../../config.js';
import type { OwnerRecord, Storage } from '../../storage/interface.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { accountNameRetired } from '../account-name/account-name.js';
import { AccountGoneError, accountsNow } from '../account/late-write.js';
import { emitChange } from '../event-bus.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';

interface Deps { config: AimeatConfig; storage: Storage }

export interface AccountStateView {
  owner: string;
  state: 'active' | 'read_only' | 'closed' | 'deleted';
  created_at: string | null;
  read_only_at: string | null;
  read_only_by: string | null;
  read_only_reason: string | null;
  closed_at: string | null;
  closed_by: string | null;
}

type Refused = { ok: false; status: number; code: string; message: string };
export type AccountStateAnswer = { ok: true; view: AccountStateView; changed?: boolean } | Refused;

/** The longest reason, in characters. The person reads it in every refusal. */
export const MAX_REASON = 300;

const noAccount = (owner: string): Refused => ({ ok: false, status: 404, code: 'NOT_FOUND', message: `No account named ${owner} on this node.` });

const viewOf = (o: OwnerRecord): AccountStateView => ({
  owner: o.name,
  state: o.disabledAt ? 'closed' : o.readOnlyAt ? 'read_only' : 'active',
  created_at: o.createdAt,
  read_only_at: o.readOnlyAt ?? null, read_only_by: o.readOnlyBy ?? null, read_only_reason: o.readOnlyReason ?? null,
  closed_at: o.disabledAt ?? null, closed_by: o.disabledBy ?? null,
});

/** Where one account is. */
export async function accountStateView({ config, storage }: Deps, owner: string): Promise<AccountStateAnswer> {
  const record = await storage.getOwner(owner);
  if (record) return { ok: true, view: viewOf(record) };
  if (!await accountNameRetired(storage, config, owner)) return noAccount(owner);
  return {
    ok: true,
    view: { owner, state: 'deleted', created_at: null, read_only_at: null, read_only_by: null, read_only_reason: null, closed_at: null, closed_by: null },
  };
}

/** Keep one account read only, or let it write again. `reason` is what the person reads; without it the reason there is stays. */
export async function setAccountReadOnly(
  { config, storage }: Deps, actor: { operatorGhii: string; actorGaii: string }, owner: string, set: { on: boolean; reason?: string },
): Promise<AccountStateAnswer> {
  const ghii = `${owner}@${config.nodeId}`;
  const account = await accountsNow(storage, ghii);
  const reason = set.reason?.trim();
  if (reason !== undefined && reason.length > MAX_REASON) {
    return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `The reason takes at most ${MAX_REASON} characters. Nothing was changed.` };
  }
  // Read and written while the account is held, so two calls at the same time make one change.
  const store = async (): Promise<{ record: OwnerRecord; changed: boolean } | Refused> => {
    const now = await storage.getOwner(owner);
    if (!now) return noAccount(owner);
    if (set.on && isOperatorAccount(now)) {
      return { ok: false, status: 409, code: 'CONFLICT', message: `${owner} runs this node, and an operator's account is not kept read only: nobody could let it write again. Nothing was changed.` };
    }
    const next = set.on
      ? { readOnlyAt: now.readOnlyAt ?? new Date().toISOString(), readOnlyReason: reason ?? now.readOnlyReason ?? null }
      : { readOnlyAt: null, readOnlyReason: null };
    if ((now.readOnlyAt ?? null) === next.readOnlyAt && (now.readOnlyReason ?? null) === (next.readOnlyReason || null)) return { record: now, changed: false };
    const record = await storage.updateOwner(owner, { ...next, readOnlyReason: next.readOnlyReason || null, readOnlyBy: set.on ? actor.actorGaii : null });
    return record ? { record, changed: true } : noAccount(owner);
  };
  let done: Awaited<ReturnType<typeof store>>;
  try {
    done = await account.write(store);
  } catch (err) {
    if (err instanceof AccountGoneError) return noAccount(owner);
    throw err;
  }
  if ('ok' in done) return done;
  if (done.changed) {
    await recordOperatorAction(storage, config, {
      ...actor, ownerOf: ghii, area: 'account', action: set.on ? 'read_only' : 'writable', subject: owner,
      data: done.record.readOnlyReason ? { reason: done.record.readOnlyReason } : {},
    });
    emitChange('ghii');
  }
  return { ok: true, view: viewOf(done.record), changed: done.changed };
}
