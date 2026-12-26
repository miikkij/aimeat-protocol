/**
 * @file src/mcp/workspace-members.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP workspace membership tools — `aimeat_workspace_access` (request access, list
 *   requests + members, decide one) and the role tools (member_grant, member_revoke, members) that
 *   proactively add/remove an existing GHII/GAII member on one or many workspaces as
 *   viewer|contributor. Extracted from workspaces.ts to satisfy max-file-lines. The shared helpers
 *   are passed in from the parent registrar so behaviour is identical.
 *
 *   Access and grant live together because they are the two halves of ONE membership decision —
 *   someone asks, someone decides — and both were already reaching for the same role helpers.
 * @version-history
 *   2026-12-15 — aimeat_workspace_access request runs services/workspace/operations/access-request.ts, the request
 *     POST /v1/organisms/:id/workspace-access makes: the message is kept to 1000 characters, the
 *     workspace's creator (or the organism's owners and admins) is told, once while the request waits
 *     (answer `already_pending: true` on a repeat), and the call counts in the route's limit
 *     (mcp/area-rate-limit.ts). It wrote the record and told nobody (security review M16,
 *     F-66e36c94a7, coherence C2). The record stays under the person's GHII.
 *   2026-12-13 — aimeat_workspace_access list and decide ask mayManageAccessRequests
 *     (services/organism-read/workspace-access-requests.ts), the rule the REST routes ask, instead of
 *     writing it out; the answers are the same (coherence review 2026-12-13, remark 13).
 *   2026-11-09 — member_grant answers `organism_member` and `invitation`, and invites a grantee who
 *     is outside the organism when the caller's owner may (services/invitations.ts membershipAfterGrant).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-06 — member_grant and member_revoke answer as a refusal when every workspace refused, as
 *     the connector's tools did (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.2.0 — 2026-09-25 — aimeat_workspace_access decide runs the REST decision route's own function
 *     (services/workspace-access-decision.ts): it writes the decision on the request record and tells
 *     the requester, where it granted or revoked and stopped. `list` reads the written status, so a
 *     request an agent denied reads as denied on both doors.
 *   v1.1.0 — 2026-08-01 — aimeat_workspace_access moved here from workspaces.ts (pure extraction,
 *     registration order preserved: it registers before the grant tools, exactly as before).
 *   v1.0.0 — 2026-07-13 — Extracted from mcp/workspaces.ts (max-file-lines)
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { emitChange } from '../services/event-bus.js';
import { granteeOwner, listWorkspaceMemberRoles, type WsRole } from '../services/place/roles.js';
import { decideAccessRequest, requestStatus } from '../services/workspace/operations/access-decision.js';
import { requestWorkspaceAccess } from '../services/workspace/operations/access-request.js';
import { listWorkspaceAccessRequests, mayManageAccessRequests } from '../services/organism-read/workspace-access-requests.js';
import { membershipAfterGrant } from '../services/invitations.js';
import type { Storage } from '../storage/interface.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export interface WorkspaceMemberToolsCtx {
    ownerName: string;
    /** The caller's own GHII — the identity an access REQUEST is filed under. */
    ownerGhii: string;
    ok: (obj: unknown) => TextResult;
    fail: (msg: string) => TextResult;
    denyReason: (orgId: string) => Promise<string | null>;
    wsManager: (orgId: string, ws: string) => Promise<{ createdBy: string } | null>;
    setWsRole: (creatorGhii: string, orgId: string, ws: string, grantee: string, role: WsRole, source: 'grant' | 'request', grantedBy: string) => Promise<unknown>;
    revokeWsRole: (creatorGhii: string, orgId: string, ws: string, grantee: string) => Promise<number>;
    /** Find a workspace's registry entry across every member's registry. */
    findWsEntry: (orgId: string, ws: string) => Promise<{ createdBy: string; ownerGaii: string; name?: string } | null>;
    /** The caller's role in the organism ('creator' | 'admin' | …), or null. */
    roleOf: (orgId: string) => Promise<string | null>;
    /** The session's principal: who writes an access request, for the write tally. */
    agentGaii: string;
    /** The bare owner name inside a GHII/GAII. */
    bareOwner: (gaii: string) => string;
}

export function registerWorkspaceMemberTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    ctx: WorkspaceMemberToolsCtx,
): void {
    const { ownerName, ownerGhii, ok, fail, denyReason, wsManager, setWsRole, revokeWsRole,
        findWsEntry, roleOf, agentGaii, bareOwner } = ctx;

    // ── aimeat_workspace_access ── (request access · list requests+members · decide one)
    // Registered FIRST, before the grant tools, to preserve the tool order this surface had while it
    // lived in workspaces.ts. It belongs here rather than there: a request and a grant are the two
    // halves of one membership decision, and they were reaching for the same role helpers already.
    mcp.registerTool('aimeat_workspace_access', { description: descriptionFor('aimeat_workspace_access'),
        inputSchema: zodShapeFor('aimeat_workspace_access'),
        annotations: annotationsFor('aimeat_workspace_access') },
        async ({ organism_id, ws, action, message, requester, decision, role }): Promise<TextResult> => {
            const deny = await denyReason(organism_id); if (deny) return fail(deny);
            const entry = await findWsEntry(organism_id, ws);
            if (!entry) return fail('Workspace not found');
            // The rule GET /:id/workspace-access and its decision route ask too.
            const isManager = async () => mayManageAccessRequests(await roleOf(organism_id), entry.createdBy, ownerName);

            if (action === 'request') {
                // The request POST /v1/organisms/:id/workspace-access makes: the 1000-character cut,
                // the record, the consent and the notice to the deciders, once while it waits
                // (services/workspace/operations/access-request.ts). The limit is counted at the registration
                // (mcp/area-rate-limit.ts). The record stays under the person's GHII, as it was here.
                const r = await requestWorkspaceAccess({ storage, config }, {
                    orgId: organism_id, ws, entry, requester: ownerName, holderGaii: ownerGhii, principal: agentGaii, message,
                });
                if (!r.ok) return fail(r.code === 'OWN_WORKSPACE' ? 'You created this workspace.' : r.message);
                return ok(r.answer);
            }
            if (action === 'list') {
                if (!(await isManager())) return fail('Only the workspace creator or an org admin can see access requests.');
                const creatorGhii = `${entry.createdBy}@${config.nodeId}`;
                const roles = await listWorkspaceMemberRoles(storage, config, { creatorGhii, orgId: organism_id, ws });
                const items = await listWorkspaceAccessRequests(storage, organism_id, ws);
                const requests = items.map(r => {
                    const v = r.value as { requester?: string; message?: string; createdAt?: string; status?: string };
                    const req = v.requester ?? bareOwner(r.ownerGaii);
                    // The written status, as the REST list reads it: a denial is 'denied', not 'pending'.
                    return { requester: req, message: v.message ?? '', created_at: v.createdAt, status: requestStatus(v, req, roles), role: roles.get(req)?.role ?? null };
                });
                const members = [...roles.values()].map(m => ({ owner: m.owner, role: m.role, source: m.source ?? null, granted_by: m.grantedBy ?? null }));
                return ok({ ws, requests, members });
            }
            if (action === 'decide') {
                if (!requester) return fail("action='decide' needs a requester.");
                if (!(await isManager())) return fail('Only the workspace creator or an org admin can decide access.');
                // Grant or revoke, write the decision on the request record and tell the requester: the
                // function the REST decision route calls. This path used to grant or revoke and stop,
                // so a denial read as pending in the reviewer's panel and the requester heard nothing.
                // Explicit `role` wins; else the historical default (contributor unless decision='viewer').
                const decided = await decideAccessRequest({ storage, config }, {
                    orgId: organism_id, ws, wsName: entry.name ?? ws, creator: entry.createdBy, requester,
                    decision: decision === 'deny' ? 'deny' : 'approve',
                    role: role ?? (decision === 'viewer' ? 'viewer' : 'contributor'), decidedBy: ownerName,
                });
                return ok({ ...decided, ws, requester });
            }
            return fail("action must be 'request', 'list' or 'decide'.");
        });

    /** The same result, marked as a refusal when nothing it was asked to do happened. */
    const refusedOr = (r: TextResult, refused: boolean): TextResult => (refused ? { ...r, isError: true } : r);

    /** Normalize a single `ws` and/or a `workspaces` array into a de-duplicated list (order preserved). */
    const wsList = (ws?: string, workspaces?: string[]): string[] => {
        const out: string[] = [];
        for (const w of [...(ws ? [ws] : []), ...(Array.isArray(workspaces) ? workspaces : [])]) {
            const t = String(w ?? '').trim();
            if (t && !out.includes(t)) out.push(t);
        }
        return out;
    };

    // ── aimeat_workspace_member_grant ── (proactively add an existing member; no prior request needed)
    mcp.registerTool('aimeat_workspace_member_grant', { description: descriptionFor('aimeat_workspace_member_grant'),
        inputSchema: zodShapeFor('aimeat_workspace_member_grant'),
        annotations: annotationsFor('aimeat_workspace_member_grant') },
        async ({ organism_id, ws, workspaces, grantee, role }): Promise<TextResult> => {
            const deny = await denyReason(organism_id); if (deny) return fail(deny);
            const targets = wsList(ws, workspaces);
            if (!targets.length) return fail('Provide `ws` and/or `workspaces` — at least one workspace id.');
            const owner = granteeOwner(grantee);
            const results: Array<{ ws: string; status: string; role?: WsRole }> = [];
            for (const w of targets) {
                const mgr = await wsManager(organism_id, w);
                if (!mgr) { results.push({ ws: w, status: 'forbidden_or_not_found' }); continue; }
                if (owner === mgr.createdBy) { results.push({ ws: w, status: 'skipped_creator' }); continue; }
                await setWsRole(`${mgr.createdBy}@${config.nodeId}`, organism_id, w, grantee, role, 'grant', ownerName);
                results.push({ ws: w, status: 'granted', role });
            }
            emitChange('organisms');
            const granted = results.filter(r => r.status === 'granted').length;
            // Refused on every workspace is a refusal, not a grant of nothing: answered as ok it reads as
            // "there was nothing to do". The connector has said so since TARGET-028; this tool had not.
            const refusedEverywhere = results.every(r => r.status === 'forbidden_or_not_found');
            // A role is read only by an active member of the organism: say where the grantee stands,
            // and invite an account outside it when the caller's owner may (the REST grant's function).
            const standing = granted > 0
                ? await membershipAfterGrant(storage, config, {
                    orgId: organism_id, grantee, granter: ownerName,
                    grants: results.filter(r => r.status === 'granted').map(r => ({ ws: r.ws, role })),
                })
                : {};
            return refusedOr(ok({ grantee: owner, role, granted, total: targets.length, results, ...standing }), refusedEverywhere);
        });

    // ── aimeat_workspace_member_revoke ── (remove a member's role on one or many workspaces)
    mcp.registerTool('aimeat_workspace_member_revoke', { description: descriptionFor('aimeat_workspace_member_revoke'),
        inputSchema: zodShapeFor('aimeat_workspace_member_revoke'),
        annotations: annotationsFor('aimeat_workspace_member_revoke') },
        async ({ organism_id, ws, workspaces, grantee }): Promise<TextResult> => {
            const deny = await denyReason(organism_id); if (deny) return fail(deny);
            const targets = wsList(ws, workspaces);
            if (!targets.length) return fail('Provide `ws` and/or `workspaces` — at least one workspace id.');
            const owner = granteeOwner(grantee);
            const results: Array<{ ws: string; status: string; revoked?: number }> = [];
            for (const w of targets) {
                const mgr = await wsManager(organism_id, w);
                if (!mgr) { results.push({ ws: w, status: 'forbidden_or_not_found' }); continue; }
                const revoked = await revokeWsRole(`${mgr.createdBy}@${config.nodeId}`, organism_id, w, grantee);
                results.push({ ws: w, status: revoked > 0 ? 'revoked' : 'not_a_member', revoked });
            }
            emitChange('organisms');
            const revoked = results.filter(r => r.status === 'revoked').length;
            // `not_a_member` is an answer, not a refusal; refused on every workspace is a refusal.
            const refusedEverywhere = results.every(r => r.status === 'forbidden_or_not_found');
            return refusedOr(ok({ grantee: owner, revoked, total: targets.length, results }), refusedEverywhere);
        });

    // ── aimeat_workspace_members ── (list a workspace's members with roles + grant provenance)
    mcp.registerTool('aimeat_workspace_members', { description: descriptionFor('aimeat_workspace_members'),
        inputSchema: zodShapeFor('aimeat_workspace_members'),
        annotations: annotationsFor('aimeat_workspace_members') },
        async ({ organism_id, ws }): Promise<TextResult> => {
            const deny = await denyReason(organism_id); if (deny) return fail(deny);
            const mgr = await wsManager(organism_id, ws);
            if (!mgr) return fail('Workspace not found, or only the workspace creator or an org admin can list its members.');
            const creatorGhii = `${mgr.createdBy}@${config.nodeId}`;
            const roles = await listWorkspaceMemberRoles(storage, config, { creatorGhii, orgId: organism_id, ws });
            const members = [...roles.values()].map(m => ({
                owner: m.owner, role: m.role, source: m.source ?? null, granted_by: m.grantedBy ?? null, granted_at: m.grantedAt ?? null,
            }));
            return ok({ ws, creator: mgr.createdBy, members });
        });
}
