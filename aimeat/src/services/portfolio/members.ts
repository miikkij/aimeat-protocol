/**
 * @file src/services/portfolio/members.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's members who have published a portfolio: the list behind
 *   GET /v1/portfolio/members and the server-rendered body of /v1/members. Moved out of
 *   routes/portfolio.ts unchanged so both read one implementation, with the route's 60-second
 *   cache moving with it.
 * @structure
 *   - PublishedMember         — one member as the showcase shows them
 *   - listPublishedMembers()  — every owner whose portfolio is enabled, cached for a minute
 *   - listMembersFor()        — the subset whose page the caller may open; what the showcase answers
 *   - listSearchableMembers() — the subset who also asked to be found in a search engine
 * @usage
 *   const members = await listMembersFor(storage, config, req.auth);
 * @version-history
 *   v1.3.0 — 2026-12-27 — A closed account and a page a moderator decided against are in no list; asked after
 *     the cache (consumer accounts phase 5).
 *   v1.2.0 — 2026-12-26 — listMembersFor: a member who keeps their page to signed-in people or to one organism
 *     is listed to those people only (security review U4-6; Jouni, 2026-12-26).
 *   v1.1.0 — 2026-12-26 — A member is listed by the settings in force (config.ts configInForce), the ones
 *     the page is served by (security review U9).
 *   v1.0.0 — 2026-09-24 — Extracted from routes/portfolio.ts (the /v1/members page body reads it too).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { portfolioSeoIndexable, type PortfolioSeoConfig } from './seo.js';
import { configInForce, PORTFOLIO_CONFIG_KEY } from '../portfolio-record/config.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { mayOpenPage, pageNeedsSignIn } from '../page/access.js';
import { withoutWithheld } from '../../storage/withheld.js';

export interface PublishedMember {
  username: string;
  ghii: string;
  display_name: string;
  avatar?: string;
  bio?: string;
}

interface MemberRow { member: PublishedMember; portfolioConfig: PortfolioSeoConfig }

let membersCache: { at: number; data: MemberRow[] } | null = null;
const MEMBERS_TTL_MS = 60_000;

/**
 * Node members (owners) who have PUBLISHED a portfolio (portfolio.config.enabled). Cached briefly,
 * because listing all owners and reading each portfolio.config is O(owners).
 */
export async function listPublishedMembers(storage: Storage): Promise<PublishedMember[]> {
  return (await memberRows(storage)).map(r => r.member);
}

/**
 * The published members whose page this caller may open: the page's own rule (services/page/access.ts),
 * asked as GET /v1/portfolio/data/:username asks it, with the owner's own row always there. A page kept
 * to signed-in people or to one organism names its owner to nobody else.
 */
export async function listMembersFor(
  storage: Storage, config: Pick<AimeatConfig, 'contentAccess'>, auth: AudienceAuth | null | undefined,
): Promise<PublishedMember[]> {
  const own = isNodeAccount(auth) ? auth!.owner : undefined;
  // One answer per setting: the pages of one organism's members share it.
  const opens = new Map<unknown, boolean>();
  const out: PublishedMember[] = [];
  for (const { member, portfolioConfig: { access } } of await memberRows(storage)) {
    if (member.username !== own) {
      if (!opens.has(access)) opens.set(access, !pageNeedsSignIn(config, access) || await mayOpenPage(storage, config, access, auth));
      if (!opens.get(access)) continue;
    }
    out.push(member);
  }
  return out;
}

/**
 * The published members who also asked a search engine to list them (the portfolio's own `seoIndex`
 * switch, under the node-wide one). A page body written for crawlers names only these: publishing a
 * portfolio on this node and being findable in Bing are two separate decisions of the person's.
 */
export async function listSearchableMembers(storage: Storage, config: AimeatConfig): Promise<PublishedMember[]> {
  return (await memberRows(storage))
    .filter(r => portfolioSeoIndexable(r.portfolioConfig, config))
    .map(r => r.member);
}

/** The cached rows without the pages kept from the public now: an account closes and opens inside a minute. */
async function memberRows(storage: Storage): Promise<MemberRow[]> {
  return withoutWithheld(await enabledRows(storage), r => r.member.ghii, r => ({ type: 'portfolio', id: r.member.ghii }));
}

async function enabledRows(storage: Storage): Promise<MemberRow[]> {
  if (membersCache && Date.now() - membersCache.at < MEMBERS_TTL_MS) return membersCache.data;
  const ghiis = await storage.listGHIIs();
  // Batch: owner→agents in one IN query, then the portfolio.config key across every identity a
  // portfolio can live under in one IN query (was getAgentsByOwner + getMemory PER owner).
  //
  // The candidates mirror resolvePublishedPortfolio exactly: every agent gaii AND the owner's own
  // GHII. Keying this listing on the first agent alone made an agentless member's portfolio
  // published, served at /v1/portfolio/:username — and absent from the one page that exists to
  // find them, because the mat is written under the GHII before any agent exists.
  const agentsByOwner = await storage.getAgentsByOwners(ghiis.map(g => g.username));
  const candidatesByOwner = new Map<string, string[]>();
  for (const g of ghiis) {
    candidatesByOwner.set(g.username, [...(agentsByOwner[g.username] ?? []).map(a => a.gaii), g.ghii]);
  }
  const cfgRows = await storage.listMemoryForOwners(
    [...new Set([...candidatesByOwner.values()].flat())],
    { prefix: PORTFOLIO_CONFIG_KEY },
  );
  const configs = new Map(cfgRows.filter(m => m.key === PORTFOLIO_CONFIG_KEY).map(m => [m.ownerGaii, m]));
  const rows: MemberRow[] = [];
  for (const g of ghiis) {
    const portfolioConfig = configInForce((candidatesByOwner.get(g.username) ?? []).map(c => configs.get(c)));
    if (portfolioConfig?.enabled) {
      // `ghii` is the member's full identifier (owner@node). The showcase renders each member
      // as an ID card, and the identifier is the part that makes it one — a name is a label,
      // an identifier is addressable: other people and their agents reach you by it.
      rows.push({
        member: { username: g.username, ghii: g.ghii, display_name: g.displayName, avatar: g.avatar, bio: g.bio },
        portfolioConfig,
      });
    }
  }
  membersCache = { at: Date.now(), data: rows };
  return rows;
}
