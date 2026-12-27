/**
 * @file src/mcp/admin-sso.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's SSO administration over MCP (BR-04): connect an organisation's
 *   identity provider, read and change connections, mint the SCIM token, and offboard by hand
 *   (deactivate/reactivate an account, and erase one already deactivated) — the chat path for the same work the admin dashboard's
 *   Organisation sign-in tab does. Every tool checks the operator role at call time and calls the
 *   ONE implementation in services/sso/connections.ts and services/owner/lifecycle.ts; none of
 *   them reads storage records directly, which is what check:shared-impl holds this directory to.
 * @structure registerAdminSsoTools(mcp, storage, config, getAgentGaii, scopes) — the operator tools.
 * @usage registerAdminSsoTools(mcp, storage, config, () => agentGaii, scopes);
 * @version-history
 *   2026-12-27 — aimeat_admin_owner_delete sent again answers `already_deleted` (consumer accounts phase 7).
 *   2026-12-27 — aimeat_admin_owner_delete takes `apps`, what happens to the account's apps (consumer accounts phase 5).
 *   2026-12-25 — aimeat_admin_owner_delete answers `provider_access_left` (security review, decisions of
 *     portions 53 and 54).
 *   2026-12-24 — aimeat_admin_owner_disable: actions `profile` and `clear_profile` read and clear what a
 *     person's profile shows (services/owner/operator-profile.ts; security review, item 45.1).
 *   2026-12-23 — aimeat_admin_owner_delete says when goose keeps its copy of the account's conversations (security review portion 42).
 *   2026-12-22 — aimeat_admin_owner_disable takes `stop_paid_contracts` (services/owner/operator-close.ts,
 *     the same service as POST /v1/admin/owners/:name/disable; Jouni, 2026-12-22).
 *   2026-12-15 — aimeat_admin_sso_update changes the MCP half live, as a person does; create and update
 *     name the agent that acts, so binding an organism the operator does not hold tells its owners;
 *     create takes `restore` (the developer's decisions of 2026-12-15).
 *   2026-12-13 — aimeat_admin_owner_delete: the operator erases an account already deactivated
 *     (services/owner/operator-erase.ts, the same service as DELETE /v1/admin/owners/:name).
 *   2026-12-05 — aimeat_admin_sso_update passes no person's credential to the service: the MCP half of a
 *     connection is not changed by an AI while mcp.enterprise_managed_auth is on.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-16 — Disabling and enabling an account writes the operator trail (QA audit E2-04).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.2.0 — 2026-09-24 — SECURITY (audit A8-1): the operator test asks the operator:admin word as
 *     well as the account (services/owner-lifecycle.ts resolveOperatorAgentName). The account alone
 *     let any agent of the operator reset a person's second factor or deactivate their account.
 *   v1.1.0 — 2026-09-12 — aimeat_admin_sso_list calls buildSsoOverview, the same build the HTTP
 *     list calls, so both carry the node-wide switches and neither assembles the shape alone.
 *   v1.0.0 — 2026-08-24 — Initial (BR-04 phase 1's MCP batch).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import {
  createSsoConnection, updateSsoConnectionAdmin,
  deleteSsoConnectionAdmin, mintScimToken, setIdpMetadata,
} from '../services/sso/connections.js';
import { buildSsoOverview, buildSsoConnectionRow } from '../services/sso/overview.js';
import {
  resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL, reactivateOwnerByOperator,
} from '../services/owner/lifecycle.js';
import { closeOwnerByOperator } from '../services/owner/operator-close.js';
import { clearProfileContent, readProfileContent } from '../services/owner/operator-profile.js';
import { resetTotpByOperator } from '../services/sign-in/totp-recovery.js';
import { eraseOwnerByOperator } from '../services/owner/operator-erase.js';
import { readErasureChoices } from '../services/app/transfer/erasure-plan.js';
import { erasedChatNote } from '../services/chat/threads.js';
import { emitChange } from '../services/event-bus.js';
import { toolError } from './tool-error.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

const text = (payload: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(payload) }] });
const refuse = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

export function registerAdminSsoTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  /** This session's granted scopes: operator:admin is asked of them at call time. */
  scopes: readonly string[] = [],
): void {
  const agentGaii = getAgentGaii();

  /** Operator check at call time, plus the caller's bare owner name for attribution: the account
   *  runs this node AND the agent holds operator:admin. The read lives in the lifecycle service so
   *  this tool surface calls no storage (check:shared-impl). */
  const operatorName = () => resolveOperatorAgentName(storage, agentGaii, scopes);

  mcp.registerTool('aimeat_admin_sso_list', { description: descriptionFor('aimeat_admin_sso_list'),
    inputSchema: zodShapeFor('aimeat_admin_sso_list'), annotations: annotationsFor('aimeat_admin_sso_list') },
    async () => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      // The same build the HTTP list calls. It used to assemble `{ connections }` here, which was
      // one object with two authors and is how the two answers drift.
      return text(await buildSsoOverview(config, storage));
    });

  mcp.registerTool('aimeat_admin_sso_get', { description: descriptionFor('aimeat_admin_sso_get'),
    inputSchema: zodShapeFor('aimeat_admin_sso_get'),
    annotations: annotationsFor('aimeat_admin_sso_get') },
    async ({ id }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const view = await buildSsoConnectionRow(config, storage, id);
      return view ? text({ connection: view }) : refuse('NOT_FOUND: Connection not found');
    });

  mcp.registerTool('aimeat_admin_sso_create', { description: descriptionFor('aimeat_admin_sso_create'),
    inputSchema: zodShapeFor('aimeat_admin_sso_create'),
    annotations: annotationsFor('aimeat_admin_sso_create') },
    async (input) => {
      const by = await operatorName();
      if (!by) return refuse(OPERATOR_AGENT_REFUSAL);
      const r = await createSsoConnection(config, storage, input, by, { owner: by, principal: agentGaii });
      return r.ok ? text({ connection: r.connection }) : refuse(`${r.code}: ${r.message}`);
    });

  mcp.registerTool('aimeat_admin_sso_update', { description: descriptionFor('aimeat_admin_sso_update'),
    inputSchema: zodShapeFor('aimeat_admin_sso_update'),
    annotations: annotationsFor('aimeat_admin_sso_update') },
    async ({ id, ...input }) => {
      const by = await operatorName();
      if (!by) return refuse(OPERATOR_AGENT_REFUSAL);
      // The agent changes every field live, the MCP half included, as the operator does on REST.
      const r = await updateSsoConnectionAdmin(config, storage, id, input, { owner: by, principal: agentGaii });
      return r.ok ? text({ connection: r.connection }) : refuse(`${r.code}: ${r.message}`);
    });

  mcp.registerTool('aimeat_admin_sso_delete', { description: descriptionFor('aimeat_admin_sso_delete'),
    inputSchema: zodShapeFor('aimeat_admin_sso_delete'),
    annotations: annotationsFor('aimeat_admin_sso_delete') },
    async ({ id }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const r = await deleteSsoConnectionAdmin(config, storage, id);
      return r.ok ? text({ deleted: true }) : refuse(`${r.code}: ${r.message}`);
    });

  mcp.registerTool('aimeat_admin_sso_idp_metadata', { description: descriptionFor('aimeat_admin_sso_idp_metadata'),
    inputSchema: zodShapeFor('aimeat_admin_sso_idp_metadata'),
    annotations: annotationsFor('aimeat_admin_sso_idp_metadata') },
    async ({ id, ...input }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const r = await setIdpMetadata(config, storage, id, input);
      return r.ok ? text({ connection: r.connection }) : refuse(`${r.code}: ${r.message}`);
    });

  mcp.registerTool('aimeat_admin_sso_scim_token', { description: descriptionFor('aimeat_admin_sso_scim_token'),
    inputSchema: zodShapeFor('aimeat_admin_sso_scim_token'),
    annotations: annotationsFor('aimeat_admin_sso_scim_token') },
    async ({ id }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const r = await mintScimToken(config, storage, id);
      return r.ok ? text({ scim_token: r.scim_token, note: r.note }) : refuse(`${r.code}: ${r.message}`);
    });

  mcp.registerTool('aimeat_admin_owner_disable', { description: descriptionFor('aimeat_admin_owner_disable'),
    inputSchema: zodShapeFor('aimeat_admin_owner_disable'),
    annotations: annotationsFor('aimeat_admin_owner_disable') },
    async ({ name, stop_paid_contracts, action, parts, reason }) => {
      const by = await operatorName();
      if (!by) return refuse(OPERATOR_AGENT_REFUSAL);
      if (action === 'profile') {
        const read = await readProfileContent(storage, config, name);
        return read.ok ? text(read.content) : toolError(read.code, read.message);
      }
      if (action === 'clear_profile') {
        const done = await clearProfileContent(storage, config, { target: name, principal: agentGaii, parts, reason });
        return done.ok ? text({ ghii: done.ghii, cleared: done.cleared, person_told: done.told }) : toolError(done.code, done.message);
      }
      // A caller that names profile parts did not mean to close the account.
      if (parts !== undefined || reason !== undefined) {
        return toolError('INVALID_INPUT', 'parts and reason belong to action "clear_profile". Nothing was changed.');
      }
      const r = await closeOwnerByOperator(storage, config, { target: name, by, actorGaii: agentGaii, stopPaidContracts: stop_paid_contracts });
      if (!r.ok) return refuse(`${r.code}: ${r.message}`);
      emitChange('ghii');
      const result = r.result;
      return text({
        name, disabled: true,
        sessions_revoked: result.sessionsRevoked, pats_revoked: result.patsRevoked, grants_revoked: result.grantsRevoked,
        paid_contracts_stopped: r.paidContractsStopped, buyers_told: r.buyersTold,
        ...(result.incomplete.length ? { incomplete: result.incomplete } : {}),
      });
    });

  mcp.registerTool('aimeat_admin_owner_enable', { description: descriptionFor('aimeat_admin_owner_enable'),
    inputSchema: zodShapeFor('aimeat_admin_owner_enable'),
    annotations: annotationsFor('aimeat_admin_owner_enable') },
    async ({ name }) => {
      const by = await operatorName();
      if (!by) return refuse(OPERATOR_AGENT_REFUSAL);
      const r = await reactivateOwnerByOperator(storage, name, by, { config, actorGaii: agentGaii });
      if (!r.ok) return refuse(`${r.code}: ${r.message}`);
      emitChange('ghii');
      return text({ name, disabled: false });
    });

  // The erase of an account already deactivated: the same service as DELETE /v1/admin/owners/:name,
  // so an active account, your own account and a missing one are refused here with the same codes.
  mcp.registerTool('aimeat_admin_owner_delete', { description: descriptionFor('aimeat_admin_owner_delete'),
    inputSchema: zodShapeFor('aimeat_admin_owner_delete'),
    annotations: annotationsFor('aimeat_admin_owner_delete') },
    async ({ name, apps }) => {
      const by = await operatorName();
      if (!by) return refuse(OPERATOR_AGENT_REFUSAL);
      const choices = readErasureChoices(apps);
      if (typeof choices === 'string') return toolError('INVALID_INPUT', choices);
      const r = await eraseOwnerByOperator(storage, config, name, by, agentGaii, { apps: choices });
      if (!r.ok) return toolError(r.code, r.message);
      emitChange('owners');
      emitChange('ghii');
      return text({ deleted: true, owner: name, agents_deleted: r.agentsDeleted, deletion_log: r.deletionLog, provider_access_left: r.accessLeft, ...(r.alreadyDeleted ? { already_deleted: true } : {}), ...erasedChatNote(r.deletionLog) });
    });

  mcp.registerTool('aimeat_admin_totp_reset', { description: descriptionFor('aimeat_admin_totp_reset'),
    inputSchema: zodShapeFor('aimeat_admin_totp_reset'),
    annotations: annotationsFor('aimeat_admin_totp_reset') },
    async ({ name }) => {
      const by = await operatorName();
      if (!by) return refuse(OPERATOR_AGENT_REFUSAL);
      const r = await resetTotpByOperator(storage, name, by, agentGaii, config);
      if (!r.ok) return refuse(`${r.code}: ${r.message}`);
      emitChange('totp');
      return text({ name, ghii: r.ghii, two_factor: false });
    });
}
