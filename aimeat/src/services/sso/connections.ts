/**
 * @file src/services/sso/connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SSO connection management (BR-04), as ONE implementation. The admin HTTP routes
 *   (routes/admin/sso.ts) and the operator MCP tools (mcp/core-admin.ts) both call these
 *   functions, so validation, the connections_locked freeze, the show-the-secret-once rule and
 *   the redacted read shape are written once — the same reason provisionOwner and eraseOwner
 *   exist. Results are discriminated unions the caller maps onto its own envelope.
 * @structure SsoAdminRefusal; viewSsoConnection(); the CRUD verbs (create/update/delete);
 *   detachConnectionFromOrganism(); mintScimToken(); setIdpMetadata().
 * @usage const r = await createSsoConnection(config, storage, input, 'operator-name');
 *        if (!r.ok) return res.status(r.status).json(error(config.nodeId, r.code, r.message));
 * @version-history
 *   2026-12-15 — detachConnectionFromOrganism clears the binding with one conditional write
 *     (storage.clearSsoConnectionOrganismIf), so an operator's move to another organism between its
 *     read and its write is kept; the detach then answers 404 NOT_FOUND as for an unbound connection.
 *   2026-12-15 — earlierConnectionLeft finds the earlier connection's accounts by its keys on the profiles
 *     and by storage.listOwnersManagedBy, and its agents by storage.listAgentsManagedBy (whoever owns
 *     them), in keyset pages, not the node's whole owner and agent tables.
 *   2026-12-15 — createSsoConnection refuses an id an earlier connection left accounts, links or managed
 *     agents under (409 RESTORE_REQUIRED) unless the input says `restore: true` (F-616fefa995).
 *     updateSsoConnectionAdmin no longer passes a caller to the MCP half: an agent that manages
 *     connections changes it live (F-08df7c65bb, F-6a9f38180e). Binding a connection to an organism
 *     the binder does not hold tells the organism's owners, and detachConnectionFromOrganism lets an
 *     owner remove it (F-dd4309bf83). The developer's decisions of 2026-12-15.
 *   2026-12-15 — setIdpMetadata reads the metadata URL through utils/read-capped.ts readText, under the
 *     node's outbound read ceiling, instead of an unbounded text read (coherence R6).
 *   2026-12-05 — The MCP half: updateSsoConnectionAdmin takes mcp_issuer, mcp_jwks_uri, mcp_groups,
 *     mcp_groups_claim and mcp_tenant with the caller's credential, and the read shape carries
 *     `mcp_access` (services/sso/ema/trust.ts).
 *   2026-12-05 — deleteSsoConnectionAdmin deletes the connection's directory groups too (services/sso/directory-groups.ts).
 *   2026-10-25 — emailInConnectionDomains(): the one test of whether a connection vouches for an
 *     address (secaudit2026oct22, sso-new-account-email-verified-outside-connection-domains).
 *   v1.0.0 — 2026-08-24 — Extracted from routes/admin-sso.ts when the MCP tools became the second
 *     caller (BR-04 phase 1's MCP batch).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, SsoConnectionRecord } from '../../storage/interface.js';
import { SSO_CONNECTION_ID_PATTERN } from '../../storage/interface.js';
import { safeFetch } from '../../utils/url-validator.js';
import { readText, OUTBOUND_READ_MAX_BYTES } from '../../utils/read-capped.js';
import { spEntityId, spAcsUrl, parseIdpMetadata } from '../saml-sp.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { deleteDirectoryGroups } from './directory-groups.js';
import { samlKey, scimExternalKey, scimUserKey } from './identity-keys.js';
import { adoptedMarkerKey } from './adoption-notice.js';
import { mcpAccessFromInput, viewMcpAccess, type McpAccessInput } from './ema/trust.js';
import { forgetIssuerKeys } from './ema/internal/jwks.js';
import { tellOrganismOfBinding, type ConnectionBinder } from './internal/organism-binding.js';

/** Raw SCIM bearer prefix — recognisable in an IdP console and in a leaked log alike. */
const SCIM_TOKEN_PREFIX = 'aimeat_scim_';

export interface SsoAdminRefusal { ok: false; status: number; code: string; message: string }
const refuse = (status: number, code: string, message: string): SsoAdminRefusal => ({ ok: false, status, code, message });

export type SsoConnectionView = ReturnType<typeof viewSsoConnection>;

/** What a connection read returns: everything the operator set, never a secret. */
export function viewSsoConnection(config: AimeatConfig, c: SsoConnectionRecord) {
  return {
    id: c.id,
    name: c.name,
    organism_id: c.organismId ?? null,
    domains: c.domains,
    login_visibility: c.loginVisibility,
    allow_idp_initiated: c.allowIdpInitiated,
    saml_configured: !!c.saml,
    saml_idp_entity_id: c.saml?.idpEntityId ?? null,
    // The identity provider this server trusts for MCP access, and what its console asks for.
    mcp_access: viewMcpAccess(config, c),
    scim_token_configured: !!c.scimTokenHash,
    scim_token_created_at: c.scimTokenCreatedAt ?? null,
    last_scim_request_at: c.lastScimRequestAt ?? null,
    last_login_at: c.lastLoginAt ?? null,
    created_by: c.createdBy,
    created_at: c.createdAt,
    updated_at: c.updatedAt,
    // What the IdP console asks for, ready to paste.
    sp: {
      entity_id: spEntityId(config, c.id),
      acs_url: spAcsUrl(config, c.id),
      metadata_url: spEntityId(config, c.id),
      scim_base_url: `${config.baseUrl}/v1/scim/v2/${c.id}`,
    },
  };
}

/** The connections_locked freeze, read per call so sealing takes effect without a restart. */
function lockedRefusal(config: AimeatConfig): SsoAdminRefusal | null {
  return config.ssoConnectionsLocked
    ? refuse(403, 'SEALED_CONFIG', 'SSO connection management is locked on this node (sso.connections_locked)')
    : null;
}

/** Normalize a client-supplied domain list: lowercase, trimmed, deduplicated, no empties. */
function normalizeDomains(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out = new Set<string>();
  for (const d of raw) {
    if (typeof d !== 'string') return null;
    const v = d.trim().toLowerCase();
    if (!v || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) return null;
    out.add(v);
  }
  return [...out];
}

/**
 * Is this address in one of the connection's own domains? A connection's IdP and directory vouch for
 * those addresses only: linking, adoption and the verified address of an account the connection
 * creates all ask this (secaudit2026oct22, sso-new-account-email-verified-outside-connection-domains).
 * A connection with no domains vouches for none.
 */
export function emailInConnectionDomains(conn: Pick<SsoConnectionRecord, 'domains'>, email: string | null | undefined): boolean {
  const domain = email?.split('@')[1]?.trim().toLowerCase() ?? '';
  return !!domain && conn.domains.includes(domain);
}

export interface SsoConnectionInput extends McpAccessInput {
  id?: unknown;
  name?: unknown;
  domains?: unknown;
  organism_id?: unknown;
  login_visibility?: unknown;
  allow_idp_initiated?: unknown;
  /** Create only: give the new connection what an earlier connection under the same id left. */
  restore?: unknown;
}

/** The page size of the managed-account and managed-agent reads (the storage maximum). */
const PAGE = 500;

/**
 * What an earlier connection under this id left on this server: the accounts that name it (managedBy,
 * or a sign-in or directory link under one of its keys) and the agents its identity provider made.
 * A connection's id names these bindings, so a connection made under the same id takes them over.
 */
async function earlierConnectionLeft(storage: Storage, id: string): Promise<{ accounts: number; agents: number }> {
  const keys = [samlKey(id), scimExternalKey(id), scimUserKey(id), adoptedMarkerKey(id)];
  // An account is the earlier connection's when its profile carries one of the connection's keys (the
  // SAML sign-in link, the directory's user id, the adoption marker) or the connection manages it
  // (managedBy). The agents are the ones its identity provider connected (Agent.managedBy), whoever
  // owns them: an agent can outlive its owner's link to the connection.
  const accounts = new Set<string>();
  for (const g of await storage.listGHIIs()) {
    const ids = g.externalIdentities ?? {};
    if (keys.some(k => ids[k] !== undefined)) accounts.add(g.ownerName ?? g.username);
  }
  for (let after: string | undefined; ;) {
    const page = await storage.listOwnersManagedBy(id, { after, limit: PAGE });
    for (const o of page) accounts.add(o.name);
    if (page.length < PAGE) break;
    after = page[page.length - 1].name;
  }
  let agents = 0;
  for (let after: string | undefined; ;) {
    const page = await storage.listAgentsManagedBy(id, { after, limit: PAGE });
    agents += page.length;
    if (page.length < PAGE) break;
    after = page[page.length - 1].gaii;
  }
  return { accounts: accounts.size, agents };
}

const counted = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Create a connection. The id is permanent: URL segment, externalIdentities key and Audience.
 * `binder` names the principal that acted, for the notice an organism's owners get when the
 * connection is bound to an organism the binder does not hold (services/sso/internal/organism-binding.ts);
 * without it the account `createdBy` is that principal.
 */
export async function createSsoConnection(
  config: AimeatConfig, storage: Storage, input: SsoConnectionInput, createdBy: string, binder?: ConnectionBinder,
): Promise<SsoAdminRefusal | { ok: true; connection: SsoConnectionView }> {
  const locked = lockedRefusal(config);
  if (locked) return locked;
  const { id, name } = input;
  if (typeof id !== 'string' || !SSO_CONNECTION_ID_PATTERN.test(id)) {
    return refuse(400, 'INVALID_INPUT', 'id must be a slug: 2-31 chars, lowercase letters, digits and dashes, starting with a letter');
  }
  if (typeof name !== 'string' || !name.trim()) {
    return refuse(400, 'INVALID_INPUT', 'name is required');
  }
  const domains = normalizeDomains(input.domains ?? []);
  if (domains === null) {
    return refuse(400, 'INVALID_INPUT', 'domains must be a list of email domains (e.g. ["contoso.com"])');
  }
  if (await storage.getSsoConnection(id)) {
    return refuse(409, 'NAME_TAKEN', `Connection "${id}" already exists`);
  }
  // An id an earlier connection left accounts or agents under is taken over only when the operator
  // asks for it with `restore: true`: otherwise another organisation's identity provider and
  // directory would reach those people (Jouni, 2026-12-15; F-616fefa995).
  if (input.restore !== true) {
    const left = await earlierConnectionLeft(storage, id);
    if (left.accounts > 0 || left.agents > 0) {
      const what = [left.accounts > 0 ? counted(left.accounts, 'account') : '', left.agents > 0 ? counted(left.agents, 'agent') : '']
        .filter(Boolean).join(' and ');
      return refuse(409, 'RESTORE_REQUIRED',
        `An earlier connection under the id "${id}" managed ${what} on this server. A connection made under the same id `
        + 'takes them over: its identity provider signs in to those accounts and its directory manages them. '
        + `To restore the earlier connection, send the same request with "restore": true. To connect another organisation, choose another id.`);
    }
  }
  const organismId = typeof input.organism_id === 'string' && input.organism_id.trim() ? input.organism_id.trim() : null;
  if (organismId && !(await storage.getOrganism(organismId))) {
    return refuse(404, 'NOT_FOUND', `Organism not found: ${organismId}`);
  }
  const now = new Date().toISOString();
  const record = await storage.createSsoConnection({
    id,
    name: name.trim(),
    organismId,
    domains,
    saml: null,
    allowIdpInitiated: input.allow_idp_initiated === true,
    loginVisibility: input.login_visibility === 'hidden' ? 'hidden' : 'listed',
    createdBy,
    createdAt: now,
    updatedAt: now,
  });
  emitChange('config');
  if (organismId) await tellOrganismOfBinding(config, storage, record, organismId, binder ?? { owner: createdBy, principal: createdBy });
  return { ok: true, connection: viewSsoConnection(config, record) };
}

/**
 * Update the mutable half: name, domains, organism binding, visibility, IdP-initiated, and the MCP
 * half. Anyone who may manage connections, an agent holding the permission included, changes each
 * of them live (Jouni, 2026-12-15). `by` names who acts: a new organism binding tells the
 * organism's owners when `by` does not hold the organism (services/sso/internal/organism-binding.ts).
 */
export async function updateSsoConnectionAdmin(
  config: AimeatConfig, storage: Storage, id: string, input: SsoConnectionInput, by?: ConnectionBinder,
): Promise<SsoAdminRefusal | { ok: true; connection: SsoConnectionView }> {
  const locked = lockedRefusal(config);
  if (locked) return locked;
  const existing = await storage.getSsoConnection(id);
  if (!existing) return refuse(404, 'NOT_FOUND', 'Connection not found');

  const updates: Partial<SsoConnectionRecord> = {};
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim()) {
      return refuse(400, 'INVALID_INPUT', 'name must be a non-empty string');
    }
    updates.name = input.name.trim();
  }
  if (input.domains !== undefined) {
    const domains = normalizeDomains(input.domains);
    if (domains === null) return refuse(400, 'INVALID_INPUT', 'domains must be a list of email domains');
    updates.domains = domains;
  }
  if (input.organism_id !== undefined) {
    const organismId = typeof input.organism_id === 'string' && input.organism_id.trim() ? input.organism_id.trim() : null;
    if (organismId && !(await storage.getOrganism(organismId))) {
      return refuse(404, 'NOT_FOUND', `Organism not found: ${organismId}`);
    }
    updates.organismId = organismId;
  }
  if (input.login_visibility !== undefined) {
    if (input.login_visibility !== 'listed' && input.login_visibility !== 'hidden') {
      return refuse(400, 'INVALID_INPUT', 'login_visibility must be "listed" or "hidden"');
    }
    updates.loginVisibility = input.login_visibility;
  }
  if (input.allow_idp_initiated !== undefined) {
    updates.allowIdpInitiated = input.allow_idp_initiated === true;
  }
  const mcp = await mcpAccessFromInput({ config, storage }, existing, input);
  if (mcp.refusal) return refuse(mcp.refusal.status, mcp.refusal.code, mcp.refusal.message);
  if (mcp.changed) {
    updates.mcpAccess = mcp.value;
    // The keys of an address the connection no longer names are not kept.
    if (existing.mcpAccess && existing.mcpAccess.jwksUri !== mcp.value?.jwksUri) forgetIssuerKeys(existing.mcpAccess.jwksUri);
  }
  const updated = await storage.updateSsoConnection(id, updates);
  emitChange('config');
  if (updates.organismId && updates.organismId !== existing.organismId) {
    await tellOrganismOfBinding(config, storage, updated!, updates.organismId, by ?? { owner: '', principal: 'An operator of this server' });
  }
  return { ok: true, connection: viewSsoConnection(config, updated!) };
}

/**
 * The organism's side of a binding: an owner of the organism removes a connection from their own
 * organism (PATCH /v1/organisms/:id/groups `detach_connection`, services/organism/groups.ts, which
 * checks the caller owns the organism). The people the connection already added stay members; it
 * adds nobody more. Refused while connection management is locked on this node.
 */
export async function detachConnectionFromOrganism(
  config: AimeatConfig, storage: Storage, organismId: string, connectionId: string, by: string,
): Promise<SsoAdminRefusal | { ok: true; connection: { id: string; name: string } }> {
  const locked = lockedRefusal(config);
  if (locked) return locked;
  const conn = await storage.getSsoConnection(connectionId);
  const notBound = () => refuse(404, 'NOT_FOUND', `No organisation sign-in "${connectionId}" is connected to this organism.`);
  if (!conn || conn.organismId !== organismId) return notBound();
  // Conditional write: an operator who moved the connection to another organism after the read above
  // keeps that binding, and this detach answers as for a connection not bound here.
  if (!await storage.clearSsoConnectionOrganismIf(connectionId, organismId)) return notBound();
  logger.warn('[sso-organism-binding] an organism owner removed a connection from their organism', { connection: connectionId, organism: organismId, by });
  emitChange('config');
  return { ok: true, connection: { id: conn.id, name: conn.name } };
}

/**
 * Delete a connection — the DOOR, not the people: accounts, their data and organism memberships
 * remain (the same reversibility the Entra allowlist has). Their managedBy and sign-in links keep
 * naming this id, so a connection made again under it takes them back only when the operator asks
 * with `restore: true` (createSsoConnection; Jouni, 2026-12-15). The directory groups the connection pushed
 * go with it: they are the directory's copy, which nothing reads once the connection is gone, and
 * a connection made again receives them from its directory again.
 */
export async function deleteSsoConnectionAdmin(
  config: AimeatConfig, storage: Storage, id: string,
): Promise<SsoAdminRefusal | { ok: true }> {
  const locked = lockedRefusal(config);
  if (locked) return locked;
  const deleted = await storage.deleteSsoConnection(id);
  if (!deleted) return refuse(404, 'NOT_FOUND', 'Connection not found');
  await deleteDirectoryGroups(storage, config.nodeId, id);
  emitChange('config');
  return { ok: true };
}

/**
 * Mint the SCIM bearer. Shown ONCE; only the SHA-256 is stored; minting again replaces the old
 * token (the directory is reconfigured, the old credential dies with the overwrite).
 */
export async function mintScimToken(
  config: AimeatConfig, storage: Storage, id: string,
): Promise<SsoAdminRefusal | { ok: true; scim_token: string; note: string }> {
  const locked = lockedRefusal(config);
  if (locked) return locked;
  const existing = await storage.getSsoConnection(id);
  if (!existing) return refuse(404, 'NOT_FOUND', 'Connection not found');
  const raw = SCIM_TOKEN_PREFIX + randomBytes(32).toString('base64url');
  await storage.updateSsoConnection(id, {
    scimTokenHash: createHash('sha256').update(raw).digest('hex'),
    scimTokenCreatedAt: new Date().toISOString(),
  });
  emitChange('config');
  return {
    ok: true,
    scim_token: raw,
    note: 'Shown once. Paste it into the identity provider\'s provisioning configuration now; generating a new one replaces this one.',
  };
}

/**
 * Read the IdP's metadata (fetched from a URL through safeFetch, or pasted as XML) and store the
 * SAML half. Refuse before write: nothing is saved unless the document yields an entityID, a
 * redirect-binding SSO URL and at least one signing certificate.
 */
export async function setIdpMetadata(
  config: AimeatConfig, storage: Storage, id: string,
  input: { url?: unknown; xml?: unknown; name_id_format?: unknown },
): Promise<SsoAdminRefusal | { ok: true; connection: SsoConnectionView }> {
  const locked = lockedRefusal(config);
  if (locked) return locked;
  const existing = await storage.getSsoConnection(id);
  if (!existing) return refuse(404, 'NOT_FOUND', 'Connection not found');

  let doc: string;
  if (typeof input.xml === 'string' && input.xml.trim()) {
    doc = input.xml;
  } else if (typeof input.url === 'string' && /^https?:\/\//.test(input.url)) {
    try {
      const r = await safeFetch(input.url, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) return refuse(400, 'INVALID_INPUT', `Metadata URL answered ${r.status}`);
      doc = await readText(r, OUTBOUND_READ_MAX_BYTES);
    } catch (err) {
      logger.warn('IdP metadata fetch failed', { id, error: String(err) });
      return refuse(400, 'INVALID_INPUT',
        'Could not fetch the metadata URL. A private-network IdP needs AIMEAT_ALLOW_PRIVATE_EGRESS on this node, or paste the XML instead.');
    }
  } else {
    return refuse(400, 'INVALID_INPUT', 'Provide either a metadata "url" or the metadata "xml"');
  }

  const parsed = parseIdpMetadata(doc);
  if (!parsed) {
    return refuse(400, 'INVALID_INPUT',
      'That document is not usable IdP metadata: it needs an entityID, an HTTP-Redirect SingleSignOnService and at least one signing certificate');
  }
  const nameIdFormat = typeof input.name_id_format === 'string' && input.name_id_format.trim()
    ? input.name_id_format.trim() : existing.saml?.nameIdFormat;
  const updated = await storage.updateSsoConnection(id, {
    saml: { ...parsed, ...(nameIdFormat ? { nameIdFormat } : {}), ...(existing.saml?.attributeMap ? { attributeMap: existing.saml.attributeMap } : {}) },
  });
  emitChange('config');
  return { ok: true, connection: viewSsoConnection(config, updated!) };
}

/** The operator's list, in read shape. */
export async function listSsoConnectionViews(config: AimeatConfig, storage: Storage): Promise<SsoConnectionView[]> {
  return (await storage.listSsoConnections()).map(c => viewSsoConnection(config, c));
}

/** One connection in read shape, or null. */
export async function getSsoConnectionView(config: AimeatConfig, storage: Storage, id: string): Promise<SsoConnectionView | null> {
  const c = await storage.getSsoConnection(id);
  return c ? viewSsoConnection(config, c) : null;
}
