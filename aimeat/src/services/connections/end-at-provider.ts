/**
 * @file src/services/connections/end-at-provider.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ends, at the providers, the access of the accounts a removed principal had connected: an
 *   agent, an outside app, or a whole account with all of them. The request is the one a disconnect
 *   sends (refresh.ts revocationOf, sendRevocation; Jouni, 2026-12-25).
 *
 *   TWO STEPS. accountsToEnd reads what the principals have while the connections and the app
 *   registrations are stored, and keeps the ready requests in memory. endAtProviders sends them, and a
 *   caller runs it after its delete is final: a removal that was refused or rolled back ends nothing at
 *   a provider.
 *
 *   A REMOVAL NEVER WAITS LONG AND NEVER FAILS FOR A PROVIDER. At most five requests run at once, each
 *   has five seconds and all of them together fifteen. What was not ended is in the answer, so the
 *   person can remove the permission at the provider: `no_answer` (it did not answer or refused, or the
 *   time was up), `not_possible` (it has no address for this, or the stored credential cannot be read)
 *   and `still_used` (another connection of the same person uses the same account there, and some
 *   providers end every permission of an account at once, so nothing was sent).
 * @structure AccessLeft · AccountToEnd · accountsToEnd(deps, principals) · endAtProviders(accounts) ·
 *   withoutAccounts(left) · noticeAccessLeft(storage, ownerGhii, label, left)
 * @usage
 *   const accounts = await accountsToEnd({ storage, config }, [agent.gaii]);
 *   // ... the delete ...
 *   const left = await endAtProviders(accounts);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ConnectionRecord } from '../../models/connection-schemas.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { notify } from '../notify.js';
import { requireEncryptionKey } from './credential.js';
import { buildOutboundProviders, findProvider, type OutboundProvider } from './providers.js';
import { revocationOf, sendRevocation, type Revocation } from './refresh.js';

/** An account whose access the node could not end at its provider. */
export interface AccessLeft {
  provider: string;
  /** The provider's name as a person knows it. */
  provider_name: string;
  /** The account as its provider names it. */
  account: string;
  reason: 'no_answer' | 'not_possible' | 'still_used';
}

/** One account of a principal that is about to go, with the request that ends its access. */
export interface AccountToEnd { provider: string; providerName: string; account: string; revocation: Revocation | null; stillUsed: boolean }

export const AT_ONCE = 5;
export const ONE_REQUEST_MS = 5_000;
export const ALL_REQUESTS_MS = 15_000;

/**
 * Whether ending `a` at the provider may also end `b`: both were made with the same app, their access
 * ends at the same address, and they are the same account there. Google has one address for mail,
 * calendars and YouTube and names the account another way in each, so two of its services count as the same.
 */
function mayShareAccess(providers: OutboundProvider[], a: ConnectionRecord, b: ConnectionRecord): boolean {
  if (a.providerClientId !== b.providerClientId) return false;
  if (a.provider === b.provider) return a.externalId === b.externalId && a.instance === b.instance;
  const address = (c: ConnectionRecord) => findProvider(providers, c.provider)?.endpoints(c.instance)?.revoke ?? null;
  return address(a) !== null && address(a) === address(b);
}

/** Every connection of the accounts `principals` belong to that is not one of theirs. */
async function connectionsThatStay(storage: Storage, principals: string[]): Promise<ConnectionRecord[]> {
  const going = new Set(principals);
  const holders = new Set<string>();
  for (const ghii of new Set(principals.map(ownerGhiiOf))) {
    const account = localAccountName(ghii);
    for (const p of [ghii, ...(await storage.getAgentsByOwner(account)).map(a => a.gaii), ...(await storage.getEcosystemAppsByOwner(account)).map(a => a.geai)]) {
      if (!going.has(p)) holders.add(p);
    }
  }
  return (await Promise.all([...holders].map(principal => storage.listConnections({ principal })))).flat();
}

/** What `principals` have connected, read before it is deleted. Never throws: what cannot be read is not told. */
export async function accountsToEnd(
  deps: { storage: Storage; config: AimeatConfig }, principals: string[],
): Promise<AccountToEnd[]> {
  const { storage, config } = deps;
  const out: AccountToEnd[] = [];
  try {
    const going = (await Promise.all(principals.map(principal => storage.listConnections({ principal })))).flat();
    if (!going.length) return out;
    const key = requireEncryptionKey(config);
    const providers = buildOutboundProviders(config);
    const staying = await connectionsThatStay(storage, principals);
    for (const c of going) {
      const stillUsed = staying.some(o => o.status === 'active' && mayShareAccess(providers, c, o));
      const revocation = key && !stillUsed
        ? await revocationOf({ storage, config, providers, key }, c).catch(err => {
          logger.warn('connections: the request that ends an access could not be made', { connectionId: c.id, provider: c.provider, error: String(err) });
          return null;
        })
        : null;
      out.push({ provider: c.provider, providerName: findProvider(providers, c.provider)?.label ?? c.provider, account: c.accountLabel, revocation, stillUsed });
    }
  } catch (err) {
    logger.warn('connections: the accounts of a removed principal were not all read; their providers are not told', { error: String(err) });
  }
  return out;
}

/** Tell each provider that the access ended, within the limits above. Answers what was not ended. */
export async function endAtProviders(
  accounts: AccountToEnd[], limits: { one: number; all: number } = { one: ONE_REQUEST_MS, all: ALL_REQUESTS_MS },
): Promise<AccessLeft[]> {
  const ended = new Set<AccountToEnd>();
  const waiting = accounts.filter(a => a.revocation);
  const until = Date.now() + limits.all;
  const worker = async (): Promise<void> => {
    for (let a = waiting.shift(); a; a = waiting.shift()) {
      const left = until - Date.now();
      if (left <= 0) return;
      if (await sendRevocation(a.revocation!, Math.min(limits.one, left))) ended.add(a);
    }
  };
  if (waiting.length) {
    // The request's own signal does not cover the name lookup before it, so the total is held here too.
    let timer: NodeJS.Timeout | undefined;
    const timeUp = new Promise<void>(done => { timer = setTimeout(done, limits.all); });
    await Promise.race([Promise.all(Array.from({ length: Math.min(AT_ONCE, waiting.length) }, worker)), timeUp]);
    clearTimeout(timer);
  }
  return accounts.filter(a => !ended.has(a)).map(a => ({
    provider: a.provider, provider_name: a.providerName, account: a.account,
    reason: a.stillUsed ? 'still_used' as const : a.revocation ? 'no_answer' as const : 'not_possible' as const,
  }));
}

/** The same list for someone who is not the person: the provider and the reason, never the account's name. */
export const withoutAccounts = (left: AccessLeft[]): Array<Omit<AccessLeft, 'account'>> =>
  left.map(({ provider, provider_name, reason }) => ({ provider, provider_name, reason }));

/** How many accounts the notice names before it counts the rest. */
const NAMES_SHOWN = 5;

/**
 * Tell the owner which accounts of a removed agent or outside app (`label`) still list this node's access
 * at their provider, so they can remove it there. Nothing is sent when there are none, and an access that
 * another connection of theirs uses is not one to remove. Never throws.
 */
export async function noticeAccessLeft(storage: Storage, ownerGhii: string, label: string, left: AccessLeft[]): Promise<void> {
  const toRemove = left.filter(a => a.reason !== 'still_used');
  if (!toRemove.length) return;
  const shown = toRemove.slice(0, NAMES_SHOWN).map(a => `${a.account} (${a.provider_name})`).join(', ');
  const accounts = toRemove.length > NAMES_SHOWN ? `${shown} (+${toRemove.length - NAMES_SHOWN})` : shown;
  await notify(storage, ownerGhii, {
    type: 'provider_access_left',
    title: `${label} is removed. Remove its access at other services too`,
    body: `The accounts that ${label} had connected are disconnected and their credentials are deleted here, but this server could not end the access at these services: ${accounts}. Open each service's own settings and remove the access there.`,
    link: '/v1/profile?tab=access',
    i18n: { key: 'provider_access_left', vars: { maker: label, accounts } },
  }).catch(err => { logger.warn('connections: the owner could not be told which providers still list an access', { error: String(err) }); });
}
