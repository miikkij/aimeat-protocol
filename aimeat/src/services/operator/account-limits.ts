/**
 * @file src/services/operator/account-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator reads and sets the limits of ONE account. The routes
 *   (routes/admin/account-limits.ts) and the MCP tools aimeat_admin_account_limits and
 *   aimeat_admin_account_limits_set both run these functions, so the answers, the refusals and the record
 *   are the same. The caller proves the operator first.
 *
 *   A NUMBER replaces the node's setting for this account, larger or smaller. NULL gives the account the
 *   node's setting back. A name that is left out stays as it is. All of a request is checked before
 *   anything is written, so a request with one wrong value changes nothing.
 *
 *   WHAT A SMALLER NUMBER DOES. Nothing is deleted: the account keeps what it has and cannot add more
 *   until it is under the number, as with the node's own limits.
 *
 *   The person sees in their account history that the operator changed a limit, which, and to what.
 *
 *   WHOSE MEMORY AND FILES. The numbers for memory, memory keys and files stand in for the node's settings and
 *   count as they do: with quota.per_account the whole account together, without it the person, each agent
 *   and each app by itself. The answer says which (`quota_per_account`).
 *
 *   AN ACCOUNT THAT IS ERASED MEANWHILE gets no limits: the write is made only while the account that was
 *   read at the start stands (account/late-write.ts), or the next holder of the name would have them.
 *
 *   ONE ACCOUNT AND THE WHOLE NODE. While the node-wide number of extensions or cortexes is automatic
 *   (quota/install-quotas.ts), it does not grow with one account's own number. The answer has a warning when
 *   that number reaches the node-wide one, because then the account can use it up and nobody else can
 *   install. The number is stored all the same: the operator decides (Jouni, 2026-12-28).
 * @structure AccountLimit · AccountLimitWarning · AccountLimitsView · accountLimitsView · setAccountLimits
 * @usage const r = await setAccountLimits({ config, storage }, actor, 'alice', { agents: 40, files_mb: null });
 * @version-history
 *   v1.1.0 — 2026-12-28 — `warnings`, and `node_wide` on extensions and cortexes while that number is automatic.
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { AccountGoneError, accountsNow } from '../account/late-write.js';
import { emitChange } from '../event-bus.js';
import { recordOperatorAction } from '../operator-record/access-audit.js';
import {
  OWN_LIMITS, OWN_LIMITS_KEY, forgetOwnLimits, ownLimitRecords, ownLimitTakes, ownLimitsOf,
  type OwnLimitName, type OwnLimits,
} from '../quota-record/own-limits.js';
import { automaticNodeWideLimit, cortexPerOwner } from '../quota/install-quotas.js';
import { invalidateOwnerUsage } from '../usage/summary.js';
import { createT } from '../../i18n.js';

interface Deps { config: AimeatConfig; storage: Storage }

/**
 * One limit of an account: the node's number, the account's own when it has one, and the one that is in
 * force. `node` and `effective` are null where the node's setting gives an account no limit (cortexes beside
 * a node-wide number). `node_wide` is how many all accounts together can have now, only on extensions and
 * cortexes and only while the node counts that number itself.
 */
export interface AccountLimit { setting: string; node: number | null; own: number | null; effective: number | null; min: number; max: number; node_wide?: number }

/** The account's own number of `limit` reaches the node-wide one, so the account can use that up. */
export interface AccountLimitWarning { code: 'USES_UP_NODE_WIDE_LIMIT'; limit: 'extensions' | 'cortexes'; node_wide: number; message: string }

export interface AccountLimitsView {
  owner: string;
  limits: Record<OwnLimitName, AccountLimit>;
  /** Empty when there is nothing to warn of. */
  warnings: AccountLimitWarning[];
  /** Whether memory, memory keys and files are one quota for the whole account, or one for each of its principals. */
  quota_per_account: boolean;
  /** Who set the account's own numbers last, and when. Null when the account never had any. */
  set_by: string | null;
  set_at: string | null;
}

type Refused = { ok: false; status: number; code: string; message: string };
export type AccountLimitsAnswer = { ok: true; view: AccountLimitsView } | Refused;

const NAMES = Object.keys(OWN_LIMITS) as OwnLimitName[];
const noAccount = (owner: string): Refused => ({ ok: false, status: 404, code: 'NOT_FOUND', message: `No account named ${owner} on this node.` });

/** Every limit of one account. */
export async function accountLimitsView(deps: Deps, owner: string): Promise<AccountLimitsAnswer> {
  const { config, storage } = deps;
  if (!(await storage.getOwner(owner))) return noAccount(owner);
  const record = await ownLimitsOf(deps, owner);
  const limits = Object.fromEntries(NAMES.map(name => {
    const { key, setting, min, max } = OWN_LIMITS[name];
    const own = record?.limits[name] ?? null;
    // The cortexes' setting can be automatic (-1): what it comes to is the number, not the -1.
    const setTo = name === 'cortexes' ? cortexPerOwner(config) : config[key];
    const node = Number.isFinite(setTo) ? setTo : null;
    return [name, { setting, node, own, effective: own ?? node, min, max }];
  })) as Record<OwnLimitName, AccountLimit>;
  const warnings: AccountLimitWarning[] = [];
  for (const name of ['extensions', 'cortexes'] as const) {
    const total = await automaticNodeWideLimit(deps, name);
    if (total === null) continue;
    limits[name].node_wide = total;
    const { own } = limits[name];
    if (own === null || own < total) continue;
    // The dialog shows the same words in the operator's language; its texts take {total}, and createT fills {{total}} only.
    const message = createT('en')(`accountLimits.takesAll.${name}`).replaceAll('{total}', String(total));
    warnings.push({ code: 'USES_UP_NODE_WIDE_LIMIT', limit: name, node_wide: total, message });
  }
  return { ok: true, view: { owner, limits, warnings, quota_per_account: config.quotaPerAccount === true, set_by: record?.set_by || null, set_at: record?.set_at || null } };
}

/** Why these changes are not taken, or null. */
function refusalOf(changes: Record<string, unknown>): Refused | null {
  const refuse = (message: string): Refused => ({ ok: false, status: 400, code: 'VALIDATION_ERROR', message: `${message} Nothing was changed.` });
  const asked = Object.entries(changes).filter(([, value]) => value !== undefined);
  if (asked.length === 0) return refuse(`Name at least one limit: ${NAMES.join(', ')}.`);
  for (const [name, value] of asked) {
    if (!Object.hasOwn(OWN_LIMITS, name)) return refuse(`"${name}" is no limit of an account. The limits are ${NAMES.join(', ')}.`);
    if (value === null || ownLimitTakes(name as OwnLimitName, value)) continue;
    const field = OWN_LIMITS[name as OwnLimitName];
    return refuse(`${name} takes ${'money' in field ? 'an amount' : 'a whole number'} from ${field.min} to ${field.max}, or null for the node's own setting (${field.setting}).`);
  }
  return null;
}

/** Change limits of one account: a number is its own, null is the node's again, an absent name stays. */
export async function setAccountLimits(
  deps: Deps, actor: { operatorGhii: string; actorGaii: string }, owner: string, changes: Record<string, unknown>,
): Promise<AccountLimitsAnswer> {
  const { config, storage } = deps;
  const ghii = `${owner}@${config.nodeId}`;
  const account = await accountsNow(storage, ghii);
  if (!(await storage.getOwner(owner))) return noAccount(owner);
  const refused = refusalOf(changes);
  if (refused) return refused;

  const changed = Object.entries(changes).filter(([, value]) => value !== undefined) as Array<[OwnLimitName, number | null]>;
  const store = () => ownLimitRecords(storage).update(ghii, OWN_LIMITS_KEY, before => {
    const limits: OwnLimits = { ...before?.limits };
    for (const [name, value] of changed) {
      if (value === null) delete limits[name];
      else limits[name] = value;
    }
    return { limits, set_by: actor.actorGaii, set_at: new Date().toISOString() };
  });
  try {
    await account.write(store);
  } catch (err) {
    if (err instanceof AccountGoneError) return noAccount(owner);
    throw err;
  }
  forgetOwnLimits(storage, owner);
  invalidateOwnerUsage(owner);
  await recordOperatorAction(storage, config, {
    ...actor, ownerOf: ghii, area: 'limits', action: 'set', subject: changed.map(([name]) => name).join(', '),
    data: { limits: changed.map(([name, value]) => `${name}: ${value ?? 'node'}`).join(', ') },
  });
  emitChange('config');
  return accountLimitsView(deps, owner);
}
