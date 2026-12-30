/**
 * @file src/services/sso/scim-users.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SCIM User resource handlers (BR-04): how a directory's push becomes owner
 *   lifecycle on this node. SCIMMY carries the protocol (schemas, filter grammar, PATCH
 *   semantics, response and error shapes); everything DECIDED here goes through the same services
 *   every other door uses — provisionOwner for creation, deactivateOwner/reactivateOwner for
 *   `active`, ensureSsoMembership for the organism binding. No handler touches a raw request.
 *
 *   THE RULES, all owner-level:
 *   - The fence: a connection reads and writes ONLY accounts whose managedBy is its own id.
 *     Anything else answers 404 — not 403, which would confirm the account exists.
 *   - Identity keys: the original userName lands under `scimuser:<conn>` and the externalId under
 *     `scim:<conn>` in externalIdentities, verbatim — Entra asks "does this user exist" with the
 *     UPN it sent, not with the owner name this node derived (R11).
 *   - Adoption (R5): a create whose verified email already belongs to a LOCALLY VERIFIED account
 *     in the connection's own domains adopts that account; any other collision is a 409. Adoption
 *     writes the marker `scimadopted:<conn>`, so the first organisation sign-in into an adopted
 *     account with two-step sign-in asks its code once.
 *   - R13: `active: false` (and DELETE) against an operator-role owner is refused — a directory
 *     sync must not decapitate the node.
 *   - Deletion is deactivation (R3): the person's knowledge is theirs; IdP "deleted" means
 *     "cannot act", and it is reversible.
 * @structure ScimContext; declareScimResources() (idempotent SCIMMY singleton setup, Users and Groups);
 *   normalizeEntraPatchBody() (the string-boolean shim, unit-tested in scim-entra-compat).
 * @usage declareScimResources(); // once, from routes/scim.ts
 * @version-history
 *   2026-12-30 — userName, externalId, displayName and the e-mail address have a length; over it is 400
 *     invalidValue before anything is written, and a stored value sent back unchanged passes (security review portion 98).
 *   2026-12-26 — A new user's account name follows the node's name protection (account-name/account-name.ts).
 *   2026-12-25 — ensureSsoMembership takes the config (security review portion 61b, D2).
 *   2026-12-15 — `active: true` lifts only a closing this connection made: an account the operator or the
 *     person's home node switched off stays off, and the answer says `active: false` (F-7d38c4ccf6).
 *     The adoption domain test is emailInConnectionDomains (coherence R4), and the key names come from
 *     services/sso/identity-keys.ts (coherence R11); neither changes what is answered.
 *   2026-12-15 — managedOwnerRecords reads storage.listOwnersManagedBy in keyset pages, not the node's whole owner table.
 *   2026-12-06 — managedOwnerRecords: the connection's managed accounts, read in one place for the user and the agent list.
 *   2026-12-05 — The list handler applies the request's filter. It answered every managed account for any filter, so a "does this user exist" query matched another person's account when the connection managed several.
 *   2026-12-05 — declareScimResources declares the Group resource too (services/sso/internal/scim-groups.ts); R8
 *     no longer holds.
 *   2026-10-29 — Adoption writes the marker `scimadopted:<conn>` on the adopted account: the first
 *     organisation sign-in into it asks its two-step code once (secaudit2026oct26 round 8c,
 *     adoption-skips-second-factor).
 *   2026-10-25 — A new account's address is recorded as verified only when it is in the connection's
 *     domains; outside them the account is created without a verified address (secaudit2026oct22,
 *     sso-new-account-email-verified-outside-connection-domains).
 *   v1.0.2 — 2026-10-16 — Both deactivation paths read the result: a credential step that failed is
 *     logged at warn, and a flag that did not land is an error rather than "deprovisioned" (QA audit E6-01).
 *   v1.0.1 — 2026-10-05 — The account's operator role is read with isOperatorAccount (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-08-24 — Initial (BR-04 phase 3), after the SCIMMY spike: Express 5 works,
 *     context flows per request, capitalised op verbs parse, string booleans need the shim.
 */
import SCIMMY from 'scimmy';
import type { AimeatConfig } from '../../config.js';
import type { Storage, OwnerRecord, GHIIRecord } from '../../storage/interface.js';
import type { SsoConnectionRecord } from '../../storage/interface.js';
import { provisionOwner, RegistrationClosedError, ProvisionEmailTakenError } from '../owner/provisioning.js';
import { deactivateOwner, reactivateOwner } from '../owner/lifecycle.js';
import { deriveUniqueUsername, emailHashOf } from './external-login.js';
import { ensureSsoMembership } from './membership.js';
import { emailInConnectionDomains } from './connections.js';
import { adoptedMarkerKey } from './adoption-notice.js';
import { scimExternalKey, scimUserKey } from './identity-keys.js';
import { logger } from '../../utils/logger.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { declareScimGroups } from './internal/scim-groups.js';
import { INPUT_LIMITS, isStorableText } from '../../models/input-limits.js';

/** What every handler receives — resolved by the route's auth middleware, never from the URL. */
export interface ScimContext {
  storage: Storage;
  config: AimeatConfig;
  conn: SsoConnectionRecord;
}

const userNameKey = (conn: SsoConnectionRecord): string => scimUserKey(conn.id);
const externalIdKey = (conn: SsoConnectionRecord): string => scimExternalKey(conn.id);

/** The SCIM view of one managed account. `id` is the owner name — stable, URL-safe, ours. */
function toScimUser(conn: SsoConnectionRecord, owner: OwnerRecord, ghii: GHIIRecord | null): Record<string, unknown> {
  const ids = ghii?.externalIdentities ?? {};
  const email = ghii?.notificationEmail;
  return {
    id: owner.name,
    userName: ids[userNameKey(conn)] ?? email ?? owner.name,
    ...(ids[externalIdKey(conn)] ? { externalId: ids[externalIdKey(conn)] } : {}),
    active: !owner.disabledAt,
    displayName: ghii?.displayName ?? owner.displayName ?? owner.name,
    ...(email ? { emails: [{ value: email, primary: true }] } : {}),
  };
}

/**
 * The accounts a connection manages (OwnerRecord.managedBy): the fence the user list and the agent
 * list (services/sso/scim-agents.ts) both keep, read in this one place.
 */
export async function managedOwnerRecords(storage: ScimContext['storage'], connectionId: string): Promise<OwnerRecord[]> {
  // Keyset pages of the managedBy index, not the node's whole owner table.
  const out: OwnerRecord[] = [];
  for (let after: string | undefined; ;) {
    const page = await storage.listOwnersManagedBy(connectionId, { after, limit: 500 });
    out.push(...page);
    if (page.length < 500) return out;
    after = page[page.length - 1].name;
  }
}

/** Every account this connection manages, in SCIM shape. The list handler applies the request's filter; SCIMMY pages the answer. */
async function listManagedUsers(ctx: ScimContext): Promise<Record<string, unknown>[]> {
  const owners = await managedOwnerRecords(ctx.storage, ctx.conn.id);
  const out: Record<string, unknown>[] = [];
  for (const owner of owners) {
    out.push(toScimUser(ctx.conn, owner, await ctx.storage.getGHIIByOwner(owner.name)));
  }
  return out;
}

/** The fence, as one read: this connection's managed owner by id, or null. */
async function managedOwner(ctx: ScimContext, id: string): Promise<OwnerRecord | null> {
  const owner = await ctx.storage.getOwner(id);
  return owner && owner.managedBy === ctx.conn.id ? owner : null;
}

const scimError = (status: number, scimType: string | null, message: string) =>
  new SCIMMY.Types.Error(status, scimType as never, message);

/**
 * Translate a domain error into the SCIM error SCIMMY can carry. SCIMMY maps every unknown
 * exception from a handler to `404 Resource not found`, which would report a closed node or a
 * broken storage call as "no such user" — so anything leaving a handler is one of ITS errors.
 */
function asScimError(err: unknown): never {
  if (err instanceof SCIMMY.Types.Error) throw err;
  if (err instanceof RegistrationClosedError) throw scimError(403, null, err.message);
  if (err instanceof ProvisionEmailTakenError) throw scimError(409, 'uniqueness', err.message);
  logger.error('SCIM handler failed', { error: String(err) });
  throw scimError(500, null, 'Provisioning failed on this node');
}

/** The address in the payload's own `emails`: the primary one, or the first. */
function givenEmail(data: Record<string, unknown>): string | null {
  const emails = data.emails;
  if (!Array.isArray(emails)) return null;
  const primary = emails.find(e => e && typeof e === 'object' && (e as { primary?: boolean }).primary) ?? emails[0];
  const value = primary && typeof primary === 'object' ? (primary as { value?: unknown }).value : undefined;
  return typeof value === 'string' && value.includes('@') ? value.toLowerCase().trim() : null;
}

/** Primary email out of a SCIM payload, falling back to an address-shaped userName (a longer one is a name, no address). */
function emailOf(data: Record<string, unknown>): string | null {
  const given = givenEmail(data);
  if (given) return given;
  const userName = data.userName;
  if (typeof userName === 'string' && userName.includes('@') && userName.trim().length <= INPUT_LIMITS.email) return userName.toLowerCase().trim();
  return null;
}

/**
 * Refuse a text over its length, or one the database cannot keep, before anything is written. A value
 * the account already has passes: a directory sends the whole user back on every routine update.
 */
function refuseUnkeepable(ctx: ScimContext, data: Record<string, unknown>, ghii: GHIIRecord | null): void {
  const ids = ghii?.externalIdentities ?? {};
  const given: Array<[field: string, value: unknown, max: number, stored: unknown]> = [
    ['userName', data.userName, INPUT_LIMITS.key, ids[userNameKey(ctx.conn)]],
    ['externalId', data.externalId, INPUT_LIMITS.key, ids[externalIdKey(ctx.conn)]],
    ['displayName', data.displayName, INPUT_LIMITS.title, ghii?.displayName],
    ['emails', givenEmail(data), INPUT_LIMITS.email, ghii?.notificationEmail?.toLowerCase()],
  ];
  for (const [field, value, max, stored] of given) {
    if (typeof value !== 'string' || value === stored) continue;
    if (value.trim().length > max) throw scimError(400, 'invalidValue', `${field} is over ${max} characters`);
    if (!isStorableText(value)) throw scimError(400, 'invalidValue', `${field} holds a character that cannot be stored`);
  }
}

async function writeIdentityKeys(
  ctx: ScimContext, ghii: GHIIRecord, userName: string, externalId: string | null, extra: Record<string, string> = {},
): Promise<void> {
  await ctx.storage.updateGHII(ghii.ghii, {
    externalIdentities: {
      ...(ghii.externalIdentities ?? {}),
      [userNameKey(ctx.conn)]: userName,
      [externalIdKey(ctx.conn)]: externalId ?? userName,
      ...extra,
    },
  });
}

/** `active` transitions through the SAME lifecycle service the admin door uses; R13 on the way. */
async function applyActive(ctx: ScimContext, owner: OwnerRecord, active: boolean): Promise<void> {
  if (active && owner.disabledAt) {
    // The directory lifts only a closing it made (`sso:<connection>`). A closing by the operator or
    // by the person's home node holds: the account stays inactive, the answer says `active: false`,
    // and the operator lifts it (F-7d38c4ccf6). Entra and Okta send active:true on routine updates,
    // so this is no error the directory has to answer.
    const lifted = await reactivateOwner(ctx.storage, owner.name, { onlyClosedBy: `sso:${ctx.conn.id}` });
    if (!lifted) {
      logger.info('SCIM asked to activate an account someone else closed; it stays closed', { connection: ctx.conn.id, owner: owner.name, closed_by: owner.disabledBy ?? null });
    }
  } else if (!active && !owner.disabledAt) {
    if (isOperatorAccount(owner)) {
      throw scimError(403, null, 'This account operates the node and cannot be deactivated through provisioning');
    }
    const result = await deactivateOwner(ctx.storage, owner.name, `sso:${ctx.conn.id}`);
    if (result.incomplete.length) {
      logger.warn('SCIM deactivated an account, but some credentials could not be revoked', { connection: ctx.conn.id, owner: owner.name, incomplete: result.incomplete });
    }
  }
}

/** CREATE: adoption first (R5), then a fresh account through the one provisioning core. */
async function createUser(ctx: ScimContext, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const userName = typeof data.userName === 'string' ? data.userName.trim() : '';
  if (!userName) throw scimError(400, 'invalidValue', 'userName is required');
  refuseUnkeepable(ctx, data, null);
  const externalId = typeof data.externalId === 'string' && data.externalId ? data.externalId : null;
  const displayName = typeof data.displayName === 'string' && data.displayName.trim()
    ? data.displayName.trim() : userName.split('@')[0];
  const email = emailOf(data);

  // Already ours? Entra normally asks GET ?filter=userName eq … first, but a repeated POST must
  // still answer 409 uniqueness rather than mint a twin.
  const existing = await ctx.storage.getGHIIByExternalId(userNameKey(ctx.conn), userName)
    ?? (externalId ? await ctx.storage.getGHIIByExternalId(externalIdKey(ctx.conn), externalId) : null);
  if (existing) throw scimError(409, 'uniqueness', `User "${userName}" already exists`);

  if (email) {
    const byEmail = await ctx.storage.getGHIIByEmailHash(emailHashOf(email));
    if (byEmail) {
      const owner = await ctx.storage.getOwner(byEmail.ownerName);
      const adoptable = owner && !owner.managedBy && byEmail.emailVerifiedAt && emailInConnectionDomains(ctx.conn, email);
      if (!adoptable) throw scimError(409, 'uniqueness', `An account already uses ${email}`);
      // Adoption (R5): the organisation vouches for its own domain; the account verified the
      // address locally. Lifecycle authority moves to the connection, nothing else changes. The
      // adoption marker is the evidence that makes the first organisation sign-in into an account
      // with two-step sign-in ask its code once (services/sso/adoption-notice.ts adoptionAsksCode).
      await ctx.storage.updateOwner(owner.name, { managedBy: ctx.conn.id });
      await writeIdentityKeys(ctx, byEmail, userName, externalId, { [adoptedMarkerKey(ctx.conn.id)]: new Date().toISOString() });
      if (typeof data.active === 'boolean') await applyActive(ctx, { ...owner, managedBy: ctx.conn.id }, data.active);
      await ensureSsoMembership(ctx.storage, ctx.conn, owner.name, ctx.config);
      const adoptedOwner = await ctx.storage.getOwner(owner.name);
      return toScimUser(ctx.conn, adoptedOwner!, await ctx.storage.getGHIIByOwner(owner.name));
    }
  }

  const username = await deriveUniqueUsername(ctx.storage, ctx.config, email ?? userName.split('@')[0], displayName);
  const { ghii } = await provisionOwner(ctx.storage, ctx.config, {
    via: 'provisioning',
    username,
    displayName,
    // The organisation's directory vouches for addresses in the connection's own domains only. An
    // address outside them (a guest's webmail, another customer's domain) is not recorded as a
    // verified binding, so it claims no invitation or contact and blocks nobody's sign-up
    // (secaudit2026oct22, sso-new-account-email-verified-outside-connection-domains).
    verifiedEmail: emailInConnectionDomains(ctx.conn, email) ? email : null,
    externalIdentities: {
      [userNameKey(ctx.conn)]: userName,
      [externalIdKey(ctx.conn)]: externalId ?? userName,
    },
  });
  await ctx.storage.updateOwner(username, { managedBy: ctx.conn.id });
  if (data.active === false) await applyActive(ctx, (await ctx.storage.getOwner(username))!, false);
  await ensureSsoMembership(ctx.storage, ctx.conn, username, ctx.config);
  return toScimUser(ctx.conn, (await ctx.storage.getOwner(username))!, ghii);
}

/** UPDATE (PUT and applied-PATCH alike): displayName, userName/externalId keys, and `active`. */
async function updateUser(ctx: ScimContext, id: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const owner = await managedOwner(ctx, id);
  if (!owner) throw scimError(404, null, `User ${id} not found`);
  const ghii = await ctx.storage.getGHIIByOwner(owner.name);
  refuseUnkeepable(ctx, data, ghii);

  if (typeof data.displayName === 'string' && data.displayName.trim() && ghii) {
    await ctx.storage.updateGHII(ghii.ghii, { displayName: data.displayName.trim() });
  }
  if (ghii && typeof data.userName === 'string' && data.userName.trim()) {
    const externalId = typeof data.externalId === 'string' && data.externalId ? data.externalId : null;
    const current = ghii.externalIdentities?.[externalIdKey(ctx.conn)];
    await writeIdentityKeys(ctx, ghii, data.userName.trim(), externalId ?? (typeof current === 'string' ? current : null));
  }
  if (typeof data.active === 'boolean') await applyActive(ctx, owner, data.active);

  const fresh = await ctx.storage.getOwner(owner.name);
  return toScimUser(ctx.conn, fresh!, await ctx.storage.getGHIIByOwner(owner.name));
}

let declared = false;

/**
 * Declare the SCIM User and Group resources on SCIMMY's process-wide singleton. Idempotent — SCIMMY
 * is global, so this runs once however many routers mount. /ResourceTypes advertises both. Groups
 * were left out in v1 (R8); since 2026-12-05 a directory pushes its groups too, and an organism the
 * connection is bound to may follow them (services/sso/internal/scim-groups.ts, services/organism-groups/groups-directory.ts).
 * Entra and Okta still provision users without a group mapping.
 */
export function declareScimResources(): void {
  if (declared) return;
  declared = true;
  declareScimGroups();
  // The handlers return plain SCIM-shaped objects; SCIMMY validates them against its own User
  // schema at the boundary, which is exactly the check we want — the `never` casts only bridge
  // its nominal class types, not the validation.
  SCIMMY.Resources.declare(SCIMMY.Resources.User)
    .ingress((async (resource: { id?: string }, data: unknown, ctx: unknown) => {
      const context = ctx as ScimContext;
      const payload = data as Record<string, unknown>;
      try {
        return await (resource.id ? updateUser(context, resource.id, payload) : createUser(context, payload));
      } catch (err) {
        asScimError(err);
      }
    }) as never)
    .egress((async (resource: { id?: string; filter?: { match(rows: Record<string, unknown>[]): Record<string, unknown>[] } }, ctx: unknown) => {
      const context = ctx as ScimContext;
      const all = await listManagedUsers(context);
      if (resource.id) {
        const one = all.find(u => u.id === resource.id);
        if (!one) throw scimError(404, null, `User ${resource.id} not found`);
        return [one];
      }
      // SCIMMY parses the filter and leaves applying it to this handler. Until 2026-12-05 the list
      // answered every managed account whatever the filter said, so a directory asking "does
      // userName x exist" got another person's account as the first resource whenever the
      // connection managed more than one.
      return resource.filter ? resource.filter.match(all) : all;
    }) as never)
    .degress(async (resource: { id?: string }, ctx: unknown) => {
      const context = ctx as ScimContext;
      try {
        const owner = resource.id ? await managedOwner(context, resource.id) : null;
        if (!owner) throw scimError(404, null, `User ${resource.id} not found`);
        // DELETE is deactivation (R3): the directory said "gone", the knowledge stays.
        if (isOperatorAccount(owner)) {
          throw scimError(403, null, 'This account operates the node and cannot be deactivated through provisioning');
        }
        // deactivateOwner throws when the flag did not reach the database, so reaching the log line
        // below means the account refuses sign-in; a revocation step that failed is named in it.
        const result = owner.disabledAt ? null : await deactivateOwner(context.storage, owner.name, `sso:${context.conn.id}`);
        if (result?.incomplete.length) {
          logger.warn('SCIM deprovisioned an account, but some credentials could not be revoked', { connection: context.conn.id, owner: owner.name, incomplete: result.incomplete });
        }
        logger.info('SCIM deprovisioned an account (deactivated, not erased)', { connection: context.conn.id, owner: owner.name });
      } catch (err) {
        asScimError(err);
      }
    });
}

/**
 * Entra's default SCIM client is not RFC 7644 clean: PATCH op verbs arrive capitalised (SCIMMY
 * tolerates those) and booleans arrive as the STRINGS "True"/"False" unless the tenant opted into
 * `aadOptscim062020`. SCIMMY's schema is strictly typed, so the strings are normalised here,
 * BEFORE the message reaches it — on the `active` path, and inside complex values.
 */
export function normalizeEntraPatchBody(body: unknown): void {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { Operations?: unknown }).Operations)) return;
  const toBool = (v: unknown): unknown =>
    typeof v === 'string' && /^(true|false)$/i.test(v) ? v.toLowerCase() === 'true' : v;
  for (const op of (body as { Operations: Array<Record<string, unknown>> }).Operations) {
    if (!op || typeof op !== 'object') continue;
    const path = typeof op.path === 'string' ? op.path : '';
    if (/(^|\.)active$/i.test(path)) op.value = toBool(op.value);
    if (op.value && typeof op.value === 'object' && !Array.isArray(op.value)) {
      const obj = op.value as Record<string, unknown>;
      if ('active' in obj) obj.active = toBool(obj.active);
    }
  }
}
