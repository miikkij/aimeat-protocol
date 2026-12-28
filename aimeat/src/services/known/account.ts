/**
 * @file src/services/known/account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may learn that an account exists, on a node that asks for it.
 *
 *   The public profile of an account is open by default: GET /v1/owners/:name, its trust figures and
 *   GET /v1/ghii/:ghii answer anybody who has the name. With visibility.hide_accounts_from_strangers on,
 *   which consumer mode turns on, they answer a caller with no relation to the account as they answer a
 *   name nobody has, unless the account has something public (Jouni, 2026-12-28).
 *
 *   A RELATION is the one ./agent.ts asks about an agent: the account itself and everything acting for it,
 *   the node's operator, somebody the account or one of its agents accepted as a contact, and an active
 *   member of one organism with it. The caller's own contacts give none: anybody can save an address. On a
 *   node where members see each other (registration.members_see_each_other) every account has one to every other.
 *
 *   SOMETHING PUBLIC is what names the account to everybody already: an app anybody can open, a welcome page
 *   or a company page anybody can open, a place in the member list or in the public directory, and an agent
 *   in the public list or with a published offer.
 *
 *   A closed account is not asked about here: the routes ask ownerWithheld (storage/withheld.ts) too.
 * @structure HideAccountsConfig · accountHiddenFrom(storage, config, account, who) → boolean
 * @usage if (await accountHiddenFrom(storage, config, owner.name, agentAskerOf(req.auth, config.nodeId))) return notFound();
 * @version-history
 *   2026-12-28 — Initial (security review portion 87).
 */
import type { AimeatConfig } from '../../config.js';
import type { AgentRecord, Storage } from '../../storage/interface.js';
import { appListingOf } from '../../storage/types/apps.js';
import { contentWithheld } from '../../storage/withheld.js';
import { localAccountName, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { companyAtAddress } from '../../utils/company-served.js';
import { appAudience } from '../app-access/access.js';
import { isActiveFederationConsent } from '../catalogue/directory.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { pageNeedsSignIn } from '../page/access.js';
import { portfolioConfigInForce } from '../portfolio-record/config.js';
import { agentHiddenFrom, contactOrCoMember, ownOrOperator, type AgentAsker } from './agent.js';

/** The settings the question reads. */
export type HideAccountsConfig = Pick<AimeatConfig, 'hideAccountsFromStrangers' | 'membersSeeEachOther' | 'contentAccess' | 'nodeId'>;

/** How many of an account's apps and companies are looked through for a public one. */
const LOOKED_THROUGH = 1000;

/** Does the account show itself to everybody somewhere on this node? The reads that answer most often come first. */
async function hasSomethingPublic(storage: Storage, config: HideAccountsConfig, holder: string, agents: AgentRecord[]): Promise<boolean> {
  const name = localAccountName(holder);
  const { apps } = await storage.listApps({ ownerGaii: holder, limit: LOOKED_THROUGH });
  // A listed app behind a code still names its maker in the catalogue; one in no list opens for nobody without the code.
  if (apps.some(a => !a.operatorHidden && !contentWithheld(holder, 'app', `${name}/${a.filename}`)
    && appAudience(config, a) === null && (!a.accessCode || appListingOf(a) === 'listed'))) return true;

  const identities = [...agents.map(a => a.gaii), holder];
  const page = await portfolioConfigInForce(storage, identities);
  if (page?.enabled && !pageNeedsSignIn(config, page.access) && !contentWithheld(holder, 'portfolio', holder)) return true;

  const companies = await storage.listCompanies({ ownerGhii: holder, limit: LOOKED_THROUGH });
  if (companies.some(c => companyAtAddress(c) && c.frontPage.kind !== 'none' && !pageNeedsSignIn(config, c.frontPageAccess))) return true;

  if ((await storage.getMemory(holder, `profile.${name}.directory_listed`))?.value === true) return true;
  const consents = await storage.listConsentsForAgents(identities, { status: 'active' });
  if (Object.values(consents).flat().some(isActiveFederationConsent)) return true;

  // An agent in the public list, or one with a published offer, whatever the node's own setting for unlisted agents.
  for (const agent of agents) {
    if (!(await agentHiddenFrom(storage, { nodeId: config.nodeId, hideUnlistedAgents: true }, agent, null))) return true;
  }
  return false;
}

/**
 * True when this caller must meet the account `account` (a bare name or a GHII of this node) as a name nobody
 * has. The caller has found the account already: a name that has none is not asked here.
 */
export async function accountHiddenFrom(
  storage: Storage, config: HideAccountsConfig, account: string, who: AgentAsker | null,
): Promise<boolean> {
  if (!config.hideAccountsFromStrangers) return false;
  const holder = `${localAccountName(account)}@${config.nodeId}`;
  if (who && config.membersSeeEachOther === true && localAccountOf(ownerGhiiOf(who.principal))) return false;
  if (who && await ownOrOperator(storage, config.nodeId, holder, who)) return false;
  const agents = await loadOwnerAgents(storage, localAccountName(holder));
  if (who && await contactOrCoMember(storage, config.nodeId, holder, [holder, ...agents.map(a => a.gaii)], who)) return false;
  return !(await hasSomethingPublic(storage, config, holder, agents));
}
