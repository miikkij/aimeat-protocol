/**
 * @file src/services/app/msc-roles/claim.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's roles and organisation for one signed caller claim
 *   (services/extension/caller-attestation.ts, fields `roles` and `org`). Asked by ctx.fetch with
 *   `attest: true`, on the host side, before the claim is signed.
 *
 *   WHOSE ROLES. The claim's `sub` is the person; their roles are the grants of the app the extension
 *   gates (its config.app, only when the installer owns it: claimedAppOf) for the service the call
 *   goes to (central.ts callGoesTo), as each still stands (standing.ts):
 *   - the person in person, or a run nobody is present for in their name: their own grants and their
 *     groups' grants.
 *   - an agent acting for them: only the roles both the person and the agent hold, the agent's being
 *     the grants made to that agent. An agent with no grant of its own carries no role.
 *   - the app the extension gates, acting with its grant for the person (ctx.caller.app is that same
 *     app): the person's roles, because they are roles in this app. Another app's grant carries none.
 *   - an ecosystem app, a party registered without an account, a visitor, a person of another node:
 *     no role.
 *   `org` is the organism the app belongs to, by its id, when the person is an active member of it.
 *
 *   FAILS CLOSED. Anything this cannot read leaves the fields out, which gives fewer rights at
 *   Central, never more; the call itself still goes out.
 * @structure MscClaimAccess · mscClaimAccess · callerAccessFor
 * @usage const access = await callerAccessFor({ storage, config, caller, extension }, claimedApp, url);
 * @version-history
 *   2026-12-20 — An agent made again after a grant carries none of it (change-prover run).
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { ExtensionCtx } from '../../extension/ctx-contract.js';
import { localAccountOfPrincipal } from '../organism-binding/internal/gate.js';
import { parseGAII, localAccountOf } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { subjectOfCaller } from '../../extension/caller-attestation.js';
import { readMscRoles, MSC_ROLE_RE, MSC_SERVICE_RE, type MscRoleGrant } from './records.js';
import { appPeopleOf, personStanding, standsFor, groupMembers, madeBefore } from './internal/standing.js';
import { centralOf, callGoesTo } from './internal/central.js';

type Deps = { storage: Storage; config: AimeatConfig };

export interface MscClaimAccess { roles?: string[]; org?: string }

export interface MscClaimInput {
  caller: ExtensionCtx['caller'];
  /** The claim's caller_kind (caller-attestation.ts callerKindOf). */
  kind: 'person' | 'agent' | 'ecosystem' | 'app' | 'party' | 'visitor';
  /** The claim's sub: the person, as a full identity. */
  sub?: string;
  /** The app the claim names (claimedAppOf): `owner/file.html` or a bare file name of the installer. */
  app?: string;
  extension?: { name: string; owner: string };
  url: string;
}

/** The app `app` names: its owner's bare account name and its file name. */
function appRef(app: string, installer: string): { owner: string; filename: string } | null {
  const slash = app.indexOf('/');
  const owner = slash >= 0 ? app.slice(0, slash) : installer;
  const filename = slash >= 0 ? app.slice(slash + 1) : app;
  return owner && filename ? { owner: owner.toLowerCase(), filename } : null;
}

const roleName = (g: MscRoleGrant) => `${g.service}:${g.role}`;

/** The roles and the organisation one claim carries; an empty object when it carries neither. */
export async function mscClaimAccess(deps: Deps, input: MscClaimInput): Promise<MscClaimAccess> {
  if (!input.app || !input.extension || !input.sub) return {};
  if (input.kind === 'visitor' || input.kind === 'party' || input.kind === 'ecosystem') return {};
  const account = localAccountOfPrincipal(input.sub, deps.config.nodeId);
  const ref = appRef(input.app, input.extension.owner);
  if (!account || !ref) return {};
  const app = await deps.storage.getAppIdentityByApp(`${ref.owner}@${deps.config.nodeId}`, ref.filename);
  if (!app) return {};
  const people = await appPeopleOf(deps.storage, app);
  const standing = await personStanding(deps.storage, people, account);
  if (!standing.stands) return {};
  const org = people.organism ? people.organism.id : undefined;
  const out: MscClaimAccess = org ? { org } : {};

  // An app grant carries the person's roles only for the app the roles belong to.
  if (input.kind === 'app' && input.caller.app?.toLowerCase() !== `${ref.owner}/${ref.filename}`.toLowerCase()) return out;

  const record = await readMscRoles(deps.storage, app.appId);
  if (!record?.grants.length) return out;
  const services = new Set<string>();
  for (const link of record.services) {
    if (!MSC_SERVICE_RE.test(link.service)) continue;
    const central = await centralOf(deps, link, people.ownerAccount);
    if (callGoesTo(link, central?.origin ?? null, input.url)) services.add(link.service);
  }
  if (!services.size) return out;
  const grants = record.grants.filter(g => services.has(g.service) && MSC_ROLE_RE.test(g.role));

  const groupCache = new Map<string, Set<string>>();
  const inGroup = async (id: string) => {
    if (!groupCache.has(id)) groupCache.set(id, await groupMembers(deps, people, id));
    return groupCache.get(id)!.has(account);
  };
  const personRoles = new Set<string>();
  for (const g of grants) {
    if (g.subject.kind === 'person' && g.subject.id.toLowerCase() === account && standsFor(standing, g.at)) personRoles.add(roleName(g));
    else if (g.subject.kind === 'group' && await inGroup(g.subject.id)) personRoles.add(roleName(g));
  }

  let roles = personRoles;
  if (input.kind === 'agent') {
    // Only what both may use: the person's roles that were also given to this very agent.
    const agentOwner = parseGAII(input.caller.gaii) ? localAccountOf(input.caller.gaii) : null;
    if (!agentOwner || agentOwner.toLowerCase() !== account) return out;
    // An agent deleted and made again under the same name holds none of the grants made before it.
    const madeAt = (await deps.storage.getAgent(input.caller.gaii))?.createdAt;
    const agentRoles = new Set(grants
      .filter(g => g.subject.kind === 'agent' && g.subject.id === input.caller.gaii && standsFor(standing, g.at) && madeBefore(madeAt, g.at))
      .map(roleName));
    roles = new Set([...personRoles].filter(r => agentRoles.has(r)));
  }
  return roles.size ? { ...out, roles: [...roles].sort() } : out;
}

/**
 * What ctx.fetch hands signCallerClaim as `access`, for its caller and extension. A failure to read
 * is logged and answers nothing: the claim then carries no roles and no org, which is fewer rights.
 */
export async function callerAccessFor(
  deps: Deps & { caller: ExtensionCtx['caller']; extension?: { name: string; owner: string } },
  app: string | undefined, url: string,
): Promise<MscClaimAccess | undefined> {
  if (!app || !deps.extension) return undefined;
  try {
    const who = subjectOfCaller(deps.caller, deps.config.nodeId);
    const access = await mscClaimAccess(deps, { caller: deps.caller, ...who, app, extension: deps.extension, url });
    return access.roles || access.org ? access : undefined;
  } catch (err) {
    logger.warn('msc-roles: the caller claim goes out without roles; they could not be read', { app, extension: deps.extension.name, error: String(err) });
    return undefined;
  }
}
