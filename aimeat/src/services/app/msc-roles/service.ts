/**
 * @file src/services/app/msc-roles/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Giving the people of an app roles in the Microservices Central services the app calls.
 *   REST (routes/apps/msc-roles.ts), the MCP tool aimeat_app_msc_roles and the CLI (through REST)
 *   call these functions.
 *
 *   WHO. The app's owner and, for an app bound to an organism, the organism's owners and admins: in
 *   person, or through an agent holding app:write; never an app's own token, an ecosystem app or a
 *   visitor (organism-binding/gate.ts mayActOnAppHolding). A role goes to a person who belongs to the
 *   app (its organism's members, or the owner of a personal app), to one of the organism's groups, or
 *   to an agent of such a person; an agent acting for its person carries only the roles both hold
 *   (claim.ts).
 *
 *   THE ROLES THERE ARE come from Central: the service's catalogue, read with the app's own consumer
 *   key (catalogue.ts). Linking a service reads it once, which proves the key may read the service;
 *   a grant reads it again and is refused for a role the service does not declare.
 *
 *   EVERY CHANGE IS AUDITED in the app's audit log (services/app-audit/audit.ts, actions `msc.*`), with the
 *   service, the role and the subject, never the key, and emits the change domain `apps`, on which an
 *   open app page reads the roles again. Grants that no longer stand (standing.ts) are
 *   dropped by the next change.
 * @structure MscRefusal · mscRolesStatus · linkMscService · unlinkMscService · grantMscRole · revokeMscRole
 * @usage const out = await grantMscRole({ storage, config }, { caller, appId, service, role, subject });
 * @version-history
 *   2026-12-28 — A role for a hidden agent of somebody outside the app answers as for a missing agent (security
 *     review portion 87).
 *   2026-12-26 — An app kept from strangers answers a caller with no relation to it as an id no app has.
 *   2026-12-25 — A link takes an extension stored as `<owner>/<name>`, by that name or by its plain one.
 *   2026-12-20 — A grant asks for the link again on the record it writes, and drops a lapsed grant by
 *     its key and time, so a grant overlapping an unlink or a re-grant changes neither (change-prover run).
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, ExtensionRecord } from '../../../storage/interface.js';
import { findExtension } from '../../component-address/address.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import type { CallerContext } from '../../caller-context.js';
import { isAppId } from '../../../utils/app-id.js';
import { parseGAII, localAccountOf } from '../../../utils/gaii.js';
import { recordAppAudit } from '../../app-audit/audit.js';
import { emitChange } from '../../event-bus.js';
import { UNCHANGED } from '../../record-cas.js';
import { appKnownToCaller } from '../../app-rights/stranger-gate.js';
import { mayActOnAppHolding, managesOrganism, localAccountOfPrincipal } from '../../app-rights/organism-gate.js';
import { knownAgent } from '../../known/agent.js';
import { storedGroupIds } from '../../organism-groups/groups.js';
import {
  readMscRoles, updateMscRoles, grantKey, MSC_SERVICE_RE, MSC_ROLE_RE, MSC_SERVICES_MAX, MSC_GRANTS_MAX,
  type MscRoleGrant, type MscRolesRecord, type MscSubjectKind,
} from '../../app-record/msc-roles-records.js';
import { appPeopleOf, personStanding, lapseOf, type AppPeople } from '../../app-msc-roles/standing.js';
import { centralOf, originOfAddress } from '../../app-msc-roles/central.js';
import { readCatalogue } from './internal/catalogue.js';

type Deps = { storage: Storage; config: AimeatConfig };
export type MscRefusal = { ok: false; status: number; code: string; message: string };
type Ask = { caller: CallerContext; appId: string };

const refuse = (status: number, code: string, message: string): MscRefusal => ({ ok: false, status, code, message });
const ACCOUNT_RE = /^[a-z0-9][a-z0-9_.-]{0,99}$/i;
/** An extension's address: a plain name, or `<owner>/<name>`. */
const EXTENSION_RE = /^(?=.{1,100}$)[a-z0-9][a-z0-9_.-]*(?:\/[a-z0-9][a-z0-9_.-]*)?$/i;

/** The app, its people and the caller's right to manage its roles, or the refusal. */
async function managed(deps: Deps, ask: Ask): Promise<{ app: AppIdentityRow; people: AppPeople } | MscRefusal> {
  if (!isAppId(ask.appId)) return refuse(404, 'APP_NOT_FOUND', `"${String(ask.appId).slice(0, 80)}" is not an app id. An app id is app_ followed by a UUIDv7, as aimeat_app_get answers it in stable_id.`);
  const app = await deps.storage.getAppIdentity(ask.appId);
  if (!app || !(await appKnownToCaller(deps.storage, ask.caller, app))) return refuse(404, 'APP_NOT_FOUND', `No app has the id ${ask.appId} on this node.`);
  const people = await appPeopleOf(deps.storage, app);
  const may = mayActOnAppHolding(ask.caller) && (ask.caller.ownerGhii === app.ownerGhii
    || (!!people.organism && await managesOrganism(deps.storage, people.organism, ask.caller.principal, deps.config.nodeId)));
  if (!may) return refuse(403, 'FORBIDDEN', 'Only the app\'s owner, and the owners and admins of the organism it belongs to, give its roles in Central services: in person, or through an agent holding app:write.');
  return { app, people };
}

const isRefusal = (v: unknown): v is MscRefusal => !!v && typeof v === 'object' && (v as MscRefusal).ok === false;

/**
 * One grant as it was written: its key and its time. The drop on write compares this, never the key
 * alone, because the lapsed set is read before the compare-and-set: a grant given again in between has
 * the key of the lapsed one and must stay.
 */
const grantId = (g: MscRoleGrant) => `${grantKey(g)}\u0000${g.at}`;

/** The grants that no longer stand, by grantId, for the drop on write. */
async function lapsedKeys(deps: Deps, people: AppPeople, rec: MscRolesRecord | null): Promise<Set<string>> {
  const out = new Set<string>();
  for (const g of rec?.grants ?? []) if (await lapseOf(deps, people, g, deps.config.nodeId)) out.add(grantId(g));
  return out;
}

/** GET: the services the app calls, each with the roles Central declares, and who holds which role. */
export async function mscRolesStatus(deps: Deps, ask: Ask & { service?: string }) {
  const m = await managed(deps, ask);
  if (isRefusal(m)) return m;
  const rec = await readMscRoles(deps.storage, m.app.appId);
  const links = (rec?.services ?? []).filter(l => !ask.service || l.service === ask.service);
  const services = await Promise.all(links.map(async l => {
    const c = await readCatalogue(deps, l, m.people.ownerAccount);
    return {
      service: l.service, extension: l.extension, ...(l.address ? { address: l.address } : {}),
      linked_by: l.linkedBy, linked_at: l.linkedAt,
      ...(c.ok ? { central: c.central, version: c.catalogue.version, roles: c.catalogue.roles, permissions: c.catalogue.permissions }
        : { catalogue_error: { code: c.code, message: c.message } }),
    };
  }));
  const grants = [];
  for (const g of rec?.grants ?? []) {
    if (ask.service && g.service !== ask.service) continue;
    const lapsed = await lapseOf(deps, m.people, g, deps.config.nodeId);
    grants.push({ service: g.service, role: g.role, [g.subject.kind]: g.subject.id, by: g.by, at: g.at, ...(lapsed ? { lapsed } : {}) });
  }
  return {
    ok: true as const,
    app_id: m.app.appId, filename: m.app.filename,
    organism: m.people.organism ? { id: m.people.organism.id, name: m.people.organism.name || m.people.organism.id } : null,
    services, grants,
    note: m.people.organism
      ? 'Roles go to the organism\'s members, its groups and their agents. A person who leaves the organism or a group loses its roles at once.'
      : 'This app belongs to no organism, so its roles go only to its owner and the owner\'s agents. Bind it to an organism (aimeat_app_organism) to give roles to colleagues.',
  };
}

/** PUT: the app calls this Central service through this extension. Reads the catalogue once to prove the key may. */
export async function linkMscService(deps: Deps, ask: Ask & { service: unknown; extension: unknown; address?: unknown }) {
  const m = await managed(deps, ask);
  if (isRefusal(m)) return m;
  const service = typeof ask.service === 'string' ? ask.service : '';
  if (!MSC_SERVICE_RE.test(service)) return refuse(400, 'INVALID_SERVICE', 'A service is named as on Central: a lowercase letter, then 1 to 39 lowercase letters, digits or hyphens.');
  const asked = typeof ask.extension === 'string' ? ask.extension : '';
  if (!EXTENSION_RE.test(asked)) return refuse(400, 'INVALID_INPUT', 'extension is the name of the extension that calls the service (aimeat_extension_list).');
  let address: string | undefined;
  if (ask.address !== undefined && ask.address !== null && ask.address !== '') {
    const origin = typeof ask.address === 'string' ? originOfAddress(ask.address) : null;
    if (!origin) return refuse(400, 'INVALID_ADDRESS', 'address is the origin the service is also served at, such as https://prices.example: https, or http to localhost, with no path.');
    address = origin;
  }
  // The record of exactly that name first, then the owner's own `<owner>/<name>` (component-address/address.ts).
  // The link keeps the stored name, which every read of the link asks for.
  const theirs = (e: ExtensionRecord | null) => (e?.installedBy.toLowerCase() === m.people.ownerAccount ? e : null);
  const ext = theirs(await deps.storage.getExtension(asked)) ?? theirs(await findExtension(deps.storage, asked, m.people.ownerAccount, 'manage'));
  if (!ext) {
    return refuse(404, 'EXTENSION_NOT_FOUND', `The app's owner has installed no extension named ${asked}.`);
  }
  const extension = ext.name;
  const gated = typeof ext.config?.app === 'string' ? ext.config.app : '';
  const names = [m.app.filename, `${m.people.ownerAccount}/${m.app.filename}`].map(s => s.toLowerCase());
  if (!names.includes(gated.toLowerCase())) {
    return refuse(400, 'EXTENSION_NOT_FOR_APP', `The extension ${extension} serves ${gated ? `the app ${gated}` : 'no app'}. Set its setting app to ${m.people.ownerAccount}/${m.app.filename} (aimeat_extension_config_set), so that its calls carry this app's roles.`);
  }
  if (!(await centralOf(deps, { extension }, m.people.ownerAccount))) {
    return refuse(400, 'NO_CENTRAL', `The extension ${extension} names no Central: set its setting MSC_HOST (and MSC_SCHEME for http to localhost).`);
  }
  const cat = await readCatalogue(deps, { service, extension }, m.people.ownerAccount);
  if (!cat.ok) return refuse(cat.code === 'UNREACHABLE' || cat.code === 'BAD_ANSWER' ? 502 : 400, `CATALOGUE_${cat.code}`, cat.message);
  const lapsed = await lapsedKeys(deps, m.people, await readMscRoles(deps.storage, m.app.appId));
  let full = false;
  const now = new Date().toISOString();
  await updateMscRoles(deps.storage, m.app.appId, cur => {
    const others = cur.services.filter(l => l.service !== service);
    if (others.length >= MSC_SERVICES_MAX) { full = true; return UNCHANGED; }
    const link = { service, extension, ...(address ? { address } : {}), linkedBy: ask.caller.principal, linkedAt: now };
    return { ...cur, services: [...others, link], grants: cur.grants.filter(g => !lapsed.has(grantId(g))) };
  });
  if (full) return refuse(409, 'TOO_MANY_SERVICES', `An app links at most ${MSC_SERVICES_MAX} Central services.`);
  await recordAppAudit(deps.storage, {
    ownerGhii: m.app.ownerGhii, filename: m.app.filename, by: ask.caller.principal, action: 'msc.service_linked',
    detail: { service, extension, address: address ?? null, central: cat.central },
  });
  emitChange('apps');
  return { ok: true as const, service, extension, ...(address ? { address } : {}), central: cat.central, roles: cat.catalogue.roles };
}

/** DELETE: the app no longer calls this service; its grants there go with the link. */
export async function unlinkMscService(deps: Deps, ask: Ask & { service: string }) {
  const m = await managed(deps, ask);
  if (isRefusal(m)) return m;
  let removed = 0;
  let found = false;
  await updateMscRoles(deps.storage, m.app.appId, cur => {
    found = cur.services.some(l => l.service === ask.service);
    if (!found) return UNCHANGED;
    const grants = cur.grants.filter(g => g.service !== ask.service);
    removed = cur.grants.length - grants.length;
    return { ...cur, services: cur.services.filter(l => l.service !== ask.service), grants };
  });
  if (!found) return refuse(404, 'NOT_LINKED', `The app links no Central service named ${String(ask.service).slice(0, 40)}.`);
  await recordAppAudit(deps.storage, {
    ownerGhii: m.app.ownerGhii, filename: m.app.filename, by: ask.caller.principal, action: 'msc.service_unlinked',
    detail: { service: ask.service, grants_removed: removed },
  });
  emitChange('apps');
  return { ok: true as const, service: ask.service, grants_removed: removed };
}

export interface SubjectInput { person?: unknown; agent?: unknown; group?: unknown }

/** The one subject a grant names, normalised, or the refusal. */
function subjectOf(input: SubjectInput, nodeId: string): { kind: MscSubjectKind; id: string } | MscRefusal {
  const given = (['person', 'agent', 'group'] as const).filter(k => input[k] !== undefined && input[k] !== null && input[k] !== '');
  if (given.length !== 1) return refuse(400, 'INVALID_INPUT', 'Name exactly one of person (an account name), agent (an agent id, name#owner@node) or group (a group id of the app\'s organism).');
  const kind = given[0];
  const raw = String(input[kind]).trim();
  if (kind === 'person') {
    const account = raw.includes('@') ? localAccountOfPrincipal(raw, nodeId) : raw.toLowerCase();
    if (!account || !ACCOUNT_RE.test(account)) return refuse(400, 'INVALID_SUBJECT', 'person is an account name of this node, such as alice, or alice@<this node>.');
    return { kind, id: account };
  }
  if (kind === 'agent') {
    const parsed = parseGAII(raw);
    if (!parsed || parsed.node !== nodeId) return refuse(400, 'INVALID_SUBJECT', 'agent is an agent id of this node, name#owner@node.');
    return { kind, id: parsed.full };
  }
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(raw)) return refuse(400, 'INVALID_SUBJECT', 'group is the id of one of the organism\'s groups (aimeat_organism_groups).');
  return { kind, id: raw };
}

/**
 * Whether the subject may hold a role of this app now; null when it may, else the refusal. An agent that is
 * refused and is hidden from the caller's account answers as one that is not there (services/known/agent.ts).
 */
async function subjectRefusal(deps: Deps, people: AppPeople, s: { kind: MscSubjectKind; id: string }, asker: string): Promise<MscRefusal | null> {
  if (s.kind === 'group') {
    if (!people.organism) return refuse(400, 'NO_ORGANISM', 'The app belongs to no organism, so it has no groups to give roles to.');
    return (await storedGroupIds(deps.storage, people.organism.id)).has(s.id) ? null : refuse(404, 'GROUP_NOT_FOUND', `The organism has no group ${s.id}.`);
  }
  let account = s.id;
  const noAgent = (): MscRefusal => refuse(404, 'AGENT_NOT_FOUND', `No agent ${s.id} on this node.`);
  if (s.kind === 'agent') {
    if (!(await deps.storage.getAgent(s.id))) return noAgent();
    account = localAccountOf(s.id) ?? '';
  }
  const standing = await personStanding(deps.storage, people, account);
  if (standing.stands) return null;
  if (s.kind === 'agent' && !(await knownAgent(deps, asker, s.id))) return noAgent();
  return people.organism
    ? refuse(400, 'NOT_A_MEMBER', `${account} is not an active member of the organism ${people.organism.name || people.organism.id}.`)
    : refuse(400, 'NOT_THE_OWNER', 'The app belongs to no organism, so only its owner and the owner\'s agents hold its roles.');
}

type GrantAsk = Ask & SubjectInput & { service: unknown; role: unknown };

/** The checks a grant and a revoke share: the app, the link, the role's name and the subject. */
async function grantInput(deps: Deps, ask: GrantAsk) {
  const m = await managed(deps, ask);
  if (isRefusal(m)) return m;
  const service = typeof ask.service === 'string' ? ask.service : '';
  const role = typeof ask.role === 'string' ? ask.role : '';
  if (!MSC_ROLE_RE.test(role)) return refuse(400, 'INVALID_ROLE', 'A role is named as Central accepts it: a lowercase letter, then up to 63 lowercase letters, digits, underscores or hyphens.');
  const subject = subjectOf(ask, deps.config.nodeId);
  if (isRefusal(subject)) return subject;
  const rec = await readMscRoles(deps.storage, m.app.appId);
  const link = rec?.services.find(l => l.service === service);
  if (!link) return refuse(404, 'NOT_LINKED', `The app links no Central service named ${service.slice(0, 40)}. Link it first (action link).`);
  return { ...m, service, role, subject, link, rec };
}

/** POST: give one subject one role in one linked service. */
export async function grantMscRole(deps: Deps, ask: GrantAsk) {
  const g = await grantInput(deps, ask);
  if (isRefusal(g)) return g;
  const cat = await readCatalogue(deps, g.link, g.people.ownerAccount);
  if (!cat.ok) return refuse(502, `CATALOGUE_${cat.code}`, `${cat.message} The roles there are cannot be read, so none is given.`);
  if (!Object.hasOwn(cat.catalogue.roles, g.role)) {
    const there = Object.keys(cat.catalogue.roles);
    return refuse(400, 'UNKNOWN_ROLE', `The service ${g.service} declares no role ${g.role}. Its roles: ${there.length ? there.join(', ') : 'none'}.`);
  }
  const no = await subjectRefusal(deps, g.people, g.subject, ask.caller.owner);
  if (no) return no;
  const lapsed = await lapsedKeys(deps, g.people, g.rec);
  const grant: MscRoleGrant = { service: g.service, role: g.role, subject: g.subject, by: ask.caller.principal, at: new Date().toISOString() };
  const key = grantKey(grant);
  let already = false;
  let full = false;
  let unlinked = false;
  await updateMscRoles(deps.storage, g.app.appId, cur => {
    // Asked again on the record the write lands on: an unlink that landed while Central was read
    // took the service and its grants away, and a grant must not bring its role back.
    unlinked = !cur.services.some(l => l.service === g.service);
    if (unlinked) return UNCHANGED;
    const kept = cur.grants.filter(x => !lapsed.has(grantId(x)));
    already = kept.some(x => grantKey(x) === key);
    if (already) return kept.length === cur.grants.length ? UNCHANGED : { ...cur, grants: kept };
    if (kept.length >= MSC_GRANTS_MAX) { full = true; return UNCHANGED; }
    return { ...cur, grants: [...kept, grant] };
  });
  if (unlinked) return refuse(404, 'NOT_LINKED', `The service ${g.service} was unlinked while the role was being given; nothing was given.`);
  if (full) return refuse(409, 'TOO_MANY_GRANTS', `An app keeps at most ${MSC_GRANTS_MAX} role grants. Give roles to a group instead of to each person.`);
  if (!already) {
    await recordAppAudit(deps.storage, {
      ownerGhii: g.app.ownerGhii, filename: g.app.filename, by: ask.caller.principal, action: 'msc.role_granted',
      detail: { service: g.service, role: g.role, subject_kind: g.subject.kind, subject: g.subject.id },
    });
    emitChange('apps');
  }
  return { ok: true as const, service: g.service, role: g.role, [g.subject.kind]: g.subject.id, granted: !already };
}

/** POST .../revoke: take one role away from one subject. */
export async function revokeMscRole(deps: Deps, ask: GrantAsk) {
  const g = await grantInput(deps, ask);
  if (isRefusal(g)) return g;
  const key = grantKey({ service: g.service, role: g.role, subject: g.subject });
  let found = false;
  await updateMscRoles(deps.storage, g.app.appId, cur => {
    found = cur.grants.some(x => grantKey(x) === key);
    return found ? { ...cur, grants: cur.grants.filter(x => grantKey(x) !== key) } : UNCHANGED;
  });
  if (!found) return refuse(404, 'NOT_GRANTED', `${g.subject.id} holds no role ${g.role} in ${g.service} here.`);
  await recordAppAudit(deps.storage, {
    ownerGhii: g.app.ownerGhii, filename: g.app.filename, by: ask.caller.principal, action: 'msc.role_revoked',
    detail: { service: g.service, role: g.role, subject_kind: g.subject.kind, subject: g.subject.id },
  });
  emitChange('apps');
  return { ok: true as const, service: g.service, role: g.role, [g.subject.kind]: g.subject.id, revoked: true };
}
