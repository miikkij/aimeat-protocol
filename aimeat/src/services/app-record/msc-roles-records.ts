/**
 * @file src/services/app-record/msc-roles-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of an app's roles in the Microservices Central services it calls, in the
 *   platform namespace `app-msc-roles`, keyed by the app's stable id (`roles.<appId>`). It names the
 *   services the app calls (`services`: the service's name on Central, the extension whose settings
 *   hold Central's address and the app's consumer key, and the public address the service is also
 *   served at, when it has one) and who holds which role there (`grants`: a person, an agent or a
 *   group of the app's organism). The signed caller claim reads it (claim.ts); the management service
 *   writes it (service.ts). A platform namespace, so neither an app grant nor a delegated agent can
 *   write itself a role through the memory routes.
 *
 *   NAMES. A service is named as Central names it, `[a-z][a-z0-9-]{1,39}`, and a role as Central
 *   accepts it in a claim, `[a-z][a-z0-9_-]{0,63}`: a claim whose `roles` holds anything else is
 *   refused whole by Central (401 CALLER_INVALID, reason `claims`), so the claim filters by the same
 *   patterns again before it signs (caller-attestation.ts).
 * @structure MSC_ROLES_NS · MSC_SERVICE_RE · MSC_ROLE_RE · MSC_CLAIM_ROLES_MAX · MscServiceLink · MscRoleGrant ·
 *   MscRolesRecord · readMscRoles · updateMscRoles · forgetAgentMscRoles · forgetAccountMscRoles · removeMscRoles · grantKey
 * @usage const rec = await readMscRoles(storage, appId);
 * @version-history
 *   v1.2.0 — 2026-12-22 — forgetAccountMscRoles(): the roles of an erased account and its agents go
 *     (security review portion 31).
 *   v1.1.0 — 2026-12-22 — forgetAgentMscRoles(): a removed agent's roles go with it, so a new agent of
 *     the same name holds none (security review portion 31).
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

export const MSC_ROLES_NS = 'app-msc-roles';
const KEY_PREFIX = 'roles.';
const SPEC = 'aimeat.app-msc-roles/v1';

/** A service's name on Central (Central's own pattern for a service). */
export const MSC_SERVICE_RE = /^[a-z][a-z0-9-]{1,39}$/;
/** A role's name, as Central accepts it in a claim's `roles`. */
export const MSC_ROLE_RE = /^[a-z][a-z0-9_-]{0,63}$/;
/** The most items Central accepts in a claim's `roles`; one more makes the whole claim invalid. */
export const MSC_CLAIM_ROLES_MAX = 200;
/** The most services one app links, and the most grants it keeps. */
export const MSC_SERVICES_MAX = 20;
export const MSC_GRANTS_MAX = 1000;

/** One Central service the app calls. */
export interface MscServiceLink {
  /** The service's name on Central. */
  service: string;
  /**
   * The extension (by its node-wide name) whose settings hold Central's host (`MSC_HOST`, with
   * `MSC_SCHEME`) and the app's consumer key (`MSC_KEY`). Installed by the app's owner.
   */
  extension: string;
  /**
   * The origin the service is also served at under a public name (Central's MSC_CALLER_AUDIENCES
   * `<origin>=<service>`), when the extension calls it there. A call to `/s/<service>/` on Central's
   * own host is recognised without it.
   */
  address?: string;
  linkedBy: string;
  linkedAt: string;
}

export type MscSubjectKind = 'person' | 'agent' | 'group';

/** One role one subject holds in one service. */
export interface MscRoleGrant {
  service: string;
  role: string;
  /** person: a bare account name of this node; agent: a GAII of this node; group: a group id of the app's organism. */
  subject: { kind: MscSubjectKind; id: string };
  by: string;
  at: string;
}

export interface MscRolesRecord {
  spec: typeof SPEC;
  appId: string;
  services: MscServiceLink[];
  grants: MscRoleGrant[];
  updatedAt: string;
}

const keyOf = (appId: string) => `${KEY_PREFIX}${appId}`;

/** The identity of a grant: one subject, one role, one service. */
export const grantKey = (g: Pick<MscRoleGrant, 'service' | 'role' | 'subject'>): string =>
  `${g.service}\u0000${g.role}\u0000${g.subject.kind}\u0000${g.subject.id}`;

function parse(appId: string) {
  return (v: unknown): MscRolesRecord | null => {
    const r = v as Partial<MscRolesRecord> | null;
    if (!r || r.spec !== SPEC || r.appId !== appId || !Array.isArray(r.services) || !Array.isArray(r.grants)) return null;
    return r as MscRolesRecord;
  };
}

/** The app's record, or null when it links no service. */
export async function readMscRoles(storage: Storage, appId: string): Promise<MscRolesRecord | null> {
  return parse(appId)((await storage.getMemory(MSC_ROLES_NS, keyOf(appId)))?.value);
}

/**
 * Change the record on the version that was read (services/record-cas.ts). `mutate` gets the stored
 * record or an empty one and answers the new record or UNCHANGED.
 */
export async function updateMscRoles(
  storage: Storage, appId: string,
  mutate: (cur: MscRolesRecord) => MscRolesRecord | typeof UNCHANGED,
): Promise<MscRolesRecord> {
  const empty = (): MscRolesRecord => ({ spec: SPEC, appId, services: [], grants: [], updatedAt: new Date().toISOString() });
  const out = await updateRecord<MscRolesRecord | null>(storage, MSC_ROLES_NS, keyOf(appId), parse(appId), cur => {
    const next = mutate(cur ?? empty());
    return next === UNCHANGED ? UNCHANGED : { ...next, updatedAt: new Date().toISOString() };
  }, { tag: 'app-msc-roles' });
  return out ?? empty();
}

/**
 * Take the roles of a removed agent off every app of the node (services/agent/internal/forget-agent-grants.ts):
 * the claim names an agent by its GAII, which a new agent of the same name has too.
 */
export async function forgetAgentMscRoles(storage: Storage, gaii: string): Promise<void> {
  await forgetMscRoles(storage, s => s.kind === 'agent' && s.id === gaii);
}

/**
 * Take the roles of an erased account and of its agents off every app of the node
 * (services/owner/internal/erasure-shared-records.ts). The claim refuses a role older than the account that holds
 * the name now (claim.ts); the record still named the erased person. Answers how many apps did.
 */
export async function forgetAccountMscRoles(storage: Storage, name: string, ghii: string): Promise<number> {
  return forgetMscRoles(storage, s => (s.kind === 'person' && s.id.toLowerCase() === name.toLowerCase()) || (s.kind === 'agent' && s.id.endsWith(`#${ghii}`)));
}

async function forgetMscRoles(storage: Storage, whose: (subject: MscRoleGrant['subject']) => boolean): Promise<number> {
  const theirs = (g: MscRoleGrant) => whose(g.subject);
  let apps = 0;
  for (const rec of await storage.listMemory(MSC_ROLES_NS, { prefix: KEY_PREFIX })) {
    const appId = rec.key.slice(KEY_PREFIX.length);
    if (!parse(appId)(rec.value)?.grants.some(theirs)) continue;
    await updateMscRoles(storage, appId, cur => (cur.grants.some(theirs) ? { ...cur, grants: cur.grants.filter(g => !theirs(g)) } : UNCHANGED));
    apps++;
  }
  return apps;
}

/** Remove the record and its stored versions: the app is deleted. */
export async function removeMscRoles(storage: Storage, appId: string): Promise<void> {
  await storage.bulkDeleteMemory([{ ownerGaii: MSC_ROLES_NS, key: keyOf(appId) }]);
  await storage.pruneMemoryHistory(MSC_ROLES_NS, keyOf(appId), 0);
}
