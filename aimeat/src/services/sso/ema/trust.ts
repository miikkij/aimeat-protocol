/**
 * @file src/services/sso/ema/trust.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP half of an SSO connection: which issuer's identity assertions (ID-JAG) the MCP
 *   token endpoint accepts for the connection, where the issuer's keys are read, and which ready-made
 *   permission set each of the identity provider's groups gives (MCP Enterprise-Managed
 *   Authorization). This file checks what an operator sets and builds the read shape; the exchange is
 *   services/sso/ema/grant.ts.
 *
 *   WHAT THE OPERATOR SETS. `mcp_issuer` and `mcp_jwks_uri` together name the issuer; `mcp_groups`
 *   lists `{ group, preset }` pairs, where `preset` is a token preset id this node's ceiling for
 *   agents allows in full (services/scope/token-presets.ts); `mcp_groups_claim` names the assertion
 *   claim that lists a person's groups (default `groups`); `mcp_tenant` pins the `tenant` claim of an
 *   issuer several organisations share. An empty `mcp_issuer` removes the whole MCP half. One issuer
 *   belongs to one connection, so two organisations behind one shared issuer cannot both be
 *   connected on one node.
 *
 *   THE AUDIENCE IS NOT A SETTING. The ID-JAG profile fixes it: the assertion's `aud` is this node's
 *   authorization server issuer (config.baseUrl), and its `resource` is the MCP endpoint. The read
 *   shape gives both, for the identity provider's console.
 *
 *   WHO MAY CHANGE IT. Anyone who may manage SSO connections, the operator's agent holding
 *   operator:admin included, sets, changes and removes these fields, live, with no approval step,
 *   as for a connection's identity provider and domains (Jouni, 2026-12-15). While
 *   mcp.enterprise_managed_auth is off the fields do nothing. Switching that setting on is a
 *   node setting's change (schema-enterprise-managed-auth.ts), not a connection change: the operator
 *   makes it, or their agent holding operator:admin.
 * @structure McpAccessInput · McpAccessRefusal · mcpAccessFromInput · viewMcpAccess · mcpAccessLive
 * @usage
 *   const next = await mcpAccessFromInput({ config, storage }, existing, input);
 *   if (next.refusal) return refuse(next.refusal.status, next.refusal.code, next.refusal.message);
 *   if (next.changed) updates.mcpAccess = next.value;
 * @version-history
 *   2026-12-24 — The header says who switches the setting on now (security review, item 50.5a).
 *   2026-12-15 — An agent that may manage connections changes the MCP half while the grant is on, as a
 *     person does: the PERSON_REQUIRED refusal is gone (decision-an-agent-that-holds-the-permission-
 *     changes-an-sso-connection; F-08df7c65bb, F-6a9f38180e).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SsoConnectionRecord, SsoConnectionMcpAccess } from '../../../storage/interface.js';
import { presetsFor } from '../../scope/token-presets.js';
import type { ReaderCredential } from '../../classification/reader-kind.js';
import { mcpResourceOf } from '../../../utils/mcp-resource.js';

/** The fields of a connection update that belong to the MCP half. */
export interface McpAccessInput {
  mcp_issuer?: unknown;
  mcp_jwks_uri?: unknown;
  mcp_groups?: unknown;
  mcp_groups_claim?: unknown;
  mcp_tenant?: unknown;
}

export interface McpAccessRefusal { status: number; code: string; message: string }

const MAX_URL = 2048;
const MAX_GROUPS = 50;
const MAX_GROUP_NAME = 256;
const MAX_TENANT = 256;
/** A claim name: letters, digits and the separators a namespaced claim uses (`https://example.com/groups`). */
const CLAIM_NAME = /^[A-Za-z0-9_:./-]{1,128}$/;
/** Claims the exchange validates itself; none of them can be the groups claim. */
const RESERVED_CLAIMS = new Set([
  'iss', 'sub', 'sub_id', 'aud', 'client_id', 'jti', 'exp', 'iat', 'nbf', 'resource', 'scope',
  'authorization_details', 'act', 'tenant', 'cnf', 'aud_tenant', 'aud_sub', 'email', 'auth_time', 'acr', 'amr',
]);
export const DEFAULT_GROUPS_CLAIM = 'groups';

const refusal = (status: number, code: string, message: string): { refusal: McpAccessRefusal } => ({ refusal: { status, code, message } });

/**
 * An https address, or http to this machine (a test or a development identity provider; safeFetch
 * reaches a loopback address only on a node that allows private egress). No fragment, because two
 * spellings would then name one issuer.
 */
function trustedUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > MAX_URL || !URL.canParse(value)) return null;
  const u = new URL(value);
  if (u.hash || u.username || u.password) return null;
  if (u.protocol === 'https:') return value;
  const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  return u.protocol === 'http:' && loopback ? value : null;
}

function groupsFrom(config: Pick<AimeatConfig, 'maxAgentScopes'>, raw: unknown): SsoConnectionMcpAccess['groups'] | string {
  if (!Array.isArray(raw)) return 'mcp_groups must be a list of { group, preset }';
  if (raw.length > MAX_GROUPS) return `mcp_groups may hold at most ${MAX_GROUPS} groups`;
  const offered = presetsFor(config.maxAgentScopes).map((p) => p.id as string);
  const out: SsoConnectionMcpAccess['groups'] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'each entry of mcp_groups is { group, preset }';
    const { group, preset } = entry as { group?: unknown; preset?: unknown };
    if (typeof group !== 'string' || !group.trim() || group.length > MAX_GROUP_NAME) {
      return `a group is the identity provider's name or id for it, at most ${MAX_GROUP_NAME} characters`;
    }
    if (typeof preset !== 'string' || !offered.includes(preset)) {
      return `preset must be one of the permission sets this server offers: ${offered.join(', ') || 'none'}`;
    }
    if (out.some((g) => g.group === group.trim())) return `the group ${group.trim()} is listed twice`;
    out.push({ group: group.trim(), preset });
  }
  return out;
}

/**
 * The MCP half a connection update leaves, checked. `changed: false` when the input names none of its
 * fields. Nothing is written here.
 */
export async function mcpAccessFromInput(
  deps: { config: AimeatConfig; storage: Pick<Storage, 'getSsoConnectionByMcpIssuer'> },
  existing: SsoConnectionRecord,
  input: McpAccessInput,
  /** Not read since 2026-12-15: who may change the MCP half is decided where connections are managed. */
  _caller?: ReaderCredential | null,
): Promise<{ refusal: McpAccessRefusal } | { refusal?: undefined; changed: boolean; value: SsoConnectionMcpAccess | null }> {
  const named = input.mcp_issuer !== undefined || input.mcp_jwks_uri !== undefined || input.mcp_groups !== undefined
    || input.mcp_groups_claim !== undefined || input.mcp_tenant !== undefined;
  const current = existing.mcpAccess ?? null;
  if (!named) return { changed: false, value: current };

  // Removing the MCP half: nothing is trusted after it, so anyone who may manage connections does it.
  if (input.mcp_issuer === '' || input.mcp_issuer === null) return { changed: current !== null, value: null };

  // Setting or changing it: anyone who may manage connections, an agent holding the permission
  // included, and live whether or not the grant is on, as the identity provider and the domains of a
  // connection are (Jouni, 2026-12-15; decision-an-agent-that-holds-the-permission-changes-an-sso-connection).

  const issuer = input.mcp_issuer === undefined ? current?.issuer : trustedUrl(input.mcp_issuer);
  if (!issuer) return refusal(400, 'INVALID_INPUT', 'mcp_issuer must be the identity provider\'s issuer: an https address without a fragment');
  const jwksUri = input.mcp_jwks_uri === undefined ? current?.jwksUri : trustedUrl(input.mcp_jwks_uri);
  if (!jwksUri) return refusal(400, 'INVALID_INPUT', 'mcp_jwks_uri must be the https address of the identity provider\'s signing keys (its jwks_uri)');

  const groups = input.mcp_groups === undefined ? current?.groups ?? [] : groupsFrom(deps.config, input.mcp_groups);
  if (typeof groups === 'string') return refusal(400, 'INVALID_INPUT', groups);

  let groupsClaim = current?.groupsClaim ?? DEFAULT_GROUPS_CLAIM;
  if (input.mcp_groups_claim !== undefined) {
    const claim = input.mcp_groups_claim;
    if (typeof claim !== 'string' || !CLAIM_NAME.test(claim) || RESERVED_CLAIMS.has(claim)) {
      return refusal(400, 'INVALID_INPUT', 'mcp_groups_claim must name the assertion claim that lists the person\'s groups (for example "groups")');
    }
    groupsClaim = claim;
  }

  let tenant = current?.tenant;
  if (input.mcp_tenant !== undefined) {
    if (input.mcp_tenant === '' || input.mcp_tenant === null) tenant = undefined;
    else if (typeof input.mcp_tenant !== 'string' || input.mcp_tenant.length > MAX_TENANT) {
      return refusal(400, 'INVALID_INPUT', `mcp_tenant must be the tenant identifier, at most ${MAX_TENANT} characters`);
    } else tenant = input.mcp_tenant;
  }

  // One issuer names one connection: the exchange finds the connection by the assertion's `iss`, and
  // two connections under one issuer would leave open whose accounts an assertion reaches. A unique
  // index holds the same rule in storage (migration 0150).
  const holder = await deps.storage.getSsoConnectionByMcpIssuer(issuer);
  if (holder && holder.id !== existing.id) {
    return refusal(409, 'NAME_TAKEN', 'Another connection already names this issuer. One issuer belongs to one connection.');
  }

  return { changed: true, value: { issuer, jwksUri, groupsClaim, groups, ...(tenant ? { tenant } : {}) } };
}

/** Whether the exchange is live on this node: organisation sign-in and the grant's own setting are both on. */
export function mcpAccessLive(config: Pick<AimeatConfig, 'ssoEnabled' | 'mcpEnterpriseManagedAuth'>): boolean {
  return config.ssoEnabled === true && config.mcpEnterpriseManagedAuth === true;
}

/** The MCP half as a connection read returns it, with what the identity provider's console asks for. */
export function viewMcpAccess(config: AimeatConfig, c: Pick<SsoConnectionRecord, 'mcpAccess'>) {
  const a = c.mcpAccess ?? null;
  return {
    configured: a !== null,
    issuer: a?.issuer ?? null,
    jwks_uri: a?.jwksUri ?? null,
    groups_claim: a?.groupsClaim ?? null,
    groups: a?.groups ?? [],
    tenant: a?.tenant ?? null,
    // What the identity provider puts in the assertion: `aud` and `resource`, and where the AI program redeems it.
    audience: config.baseUrl,
    resource: mcpResourceOf(config),
    token_endpoint: `${config.baseUrl}/v1/mcp/token`,
    // Whether an assertion is accepted now: both node settings on and an issuer named.
    live: a !== null && mcpAccessLive(config),
  };
}
