/**
 * @file src/routes/organisms/gates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Gate primitive routes (Phase 4): approval request/inbox, draft publish (with the
 *   publish-gate + change-guard), revert-to-draft, and human approval resolution. Extracted from
 *   src/routes/organisms.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-12-26 — Approving a publish that names an older version answers 409 WRITE_CONFLICT, as POST /publish
 *     does; it said that the draft does not match the schema (security review, decision U4-12).
 *   2026-12-26 — A lead's approval of an agent's move out of a team makes the move (services/team/workplace-gate.ts;
 *     security review portion 80, 80-7).
 *   2026-12-25 — A publish of an archived record answers 409 ARCHIVED and files no approval (security review
 *     portion 59, coherence C1).
 *   2026-12-25 — The approval endpoint takes the decision before it publishes, and only on an approval
 *     that still waits: the second of two people who decide at the same moment gets 409
 *     ALREADY_RESOLVED (security review portion 59, F-cb62d9abe3).
 *   2026-12-14 — The publish review gate's approval is filed by services/workspace/operations/publish-approval.ts
 *     (filePublishApproval), which aimeat_workspace_publish runs too; this route's answer is unchanged.
 *   2026-12-13 — A member's suggestion decided here takes the body's `revision` too, as its own route
 *     does (F-2d7eca441f).
 *   2026-12-12 — A publish approval stores the draft it was asked for (holder, version, digest), and
 *     approving it after the draft changed answers 409 DRAFT_CHANGED and publishes nothing; the
 *     approval stays pending (unit review 2026-12-10, F-9d2fa4f7f9).
 *   v1.14.0 — 2026-12-07 — POST /v1/organisms/:id/publish takes `note`, the requester's note to the
 *     approver (at most 500 characters), stored on the approval the publish review gate or the agent
 *     policy files; GET /approvals describes each publish (services/organism/operations/approval-context.ts;
 *     wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   v1.13.0 — 2026-12-06 — POST /v1/organisms/:id/publish refuses a publish with no draft (404) before the
 *     agent policy or the publish review gate files an approval, and POST /v1/organisms/:id/revert names
 *     its act to the agent policy only when the reopen can happen (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   v1.12.0 — 2026-12-05 — Publish and revert refuse a workspace workflow's record and name the workflow route (services/place/workflow-space.ts).
 *   v1.11.0 — 2026-12-03 — An approval the agent policy filed (services/place/agent-policy.ts) is
 *     decided by the agent's own person or an organism creator or admin, in person, and never edited.
 *     Publish and reopen meet the agent policy as a publish and a write.
 *   v1.10.0 — 2026-11-19 — POST and GET /v1/organisms/:id/approvals run services/organism/operations/approvals.ts
 *     (requestApprovalOp, listApprovalsOp, with mergeWorkspaceGatePolicy), which the MCP tools
 *     aimeat_organism_approval_request and aimeat_organism_approvals run too; moved there unchanged
 *     (feature audit 2026-11-19, 4.4 item 1).
 *   v1.9.1 — 2026-11-15 — The member-change refusal says "member change routes", not doors.
 *   v1.9.0 — 2026-11-15 — The team gate's actions (team:delete, team:send, team:pay) are filed by the
 *     node only, and are approved or declined as asked, never edited (services/team-record/action-gate.ts, T7).
 *   v1.8.0 — 2026-11-14 — POST /approvals refuses action "publish" with 400 INVALID_INPUT and names
 *     POST /v1/organisms/:id/publish, as it refuses the member-change actions: resolving one published
 *     the draft without the publish route's checks or its gate's approver (register finding
 *     f-2026-11-13-generic-approval-action-publish-runs-a-publish).
 *   v1.7.3 — 2026-11-13 — POST /revert asks requireMember (services/organism-read/member.ts), the
 *     organism read and the role aimeat_workspace_revert_to_draft asks; the answers are unchanged
 *     (structure programme 2026-11, unit 2b).
 *   v1.7.2 — 2026-11-13 — POST /approvals takes approverRole from a caller not in person only through a
 *     manifest flow gate it names, else the default, as risk is floored for it (services/place/gate-policy.ts
 *     approverRoleFor; structure programme 2026-11, unit 7).
 *   v1.7.1 — 2026-10-24 — POST /publish and POST /revert ask the organism rule's write test with the
 *     record's draft key (refusedWorkspaceWrite), so a viewer or a member with no grant neither
 *     publishes another member's draft nor writes one through a reopen (secaudit2026oct22,
 *     publish-draft-without-workspace-write-role).
 *   v1.7.0 — 2026-10-18 — POST /publish and POST /revert take a space by its name as well as its
 *     namespace (resolveSpaceNamespace), as the write tools do, before the role check and the fence.
 *   v1.6.1 — 2026-10-13 — POST /publish, POST /revert and the suggestion decision hand the session's
 *     scopes to the fenced-space rule: a session that covers organism:direct publishes and reopens
 *     a record of a space that names extensions directly (ruled by the developer on 2026-10-13).
 *   v1.6.0 — 2026-10-13 — POST /publish and POST /revert ask the fenced-space rule
 *     (services/place/fenced-space.ts) before the publish gate files an approval and before any write: a
 *     record space that names extensions takes an agent's publish or reopen only through one of
 *     them (ruled by the developer on 2026-10-13). Neither route asked an access rule with the
 *     record's key, so an agent published and reopened records of an app's space directly.
 *   v1.5.1 — 2026-10-08 — The batch publish route hands the session's scopes to publishRecordsBatchOp,
 *     which now records provenance for each direct value and takes a record's own `ai_provenance` /
 *     `ai_provenance_id` (aiprov E3).
 *   v1.5.0 — 2026-10-06 — The batch publish route runs publishRecordsBatchOp
 *     (services/workspace-tool-ops.ts), the function ctx.workspace.publishRecords runs, and takes
 *     `dry_run` and `create_only`. Its GATE_ENABLED refusal says what to do instead.
 *   v1.4.1 — 2026-10-05 — The account holder in person is asked with isOwnerInPerson (utils/gaii.ts;
 *     secaudit 2026-10, C4).
 *   v1.4.0 — 2026-10-02 — POST /approvals decides with the workspace's own policy when the action names
 *     a workspace the caller may read (`arguments.ws`): its autonomy level replaces the organism's, and
 *     the always-gate list is the union of both. The workspace autonomy setting had no effect before.
 *   v1.3.0 — 2026-09-25 — A member's suggested workspace change (services/workspace-suggestions.ts) is
 *     an approval of its own kind: this route refuses to create one, the inbox lists one only to
 *     someone who may read its workspace or made it, and resolving one runs the suggestion's own
 *     decision (the workspace's creator or an admin, never the member who made it; 'edit' refused).
 *   v1.2.0 — 2026-09-13 — The developer decided: a space the workspace manifest does not declare is
 *     REFUSED with 422 UNDECLARED_SPACE on the single publish (before a publish-gate approval is filed,
 *     too), the batch publish, an approval that would publish, and a revert, which writes a draft.
 *     The refusal is publishDraft's / readPublishSpace's, rendered as it comes; the warnings are gone.
 *   v1.1.0 — 2026-09-13 — The three publish answers (single, batch, an approved publish gate) carry
 *     `warnings: [UNDECLARED_SPACE]` when the workspace manifest declares no space for the namespace.
 *     Those records were stored and answered as published, and the workspace read never listed them.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/organisms.ts (max-file-lines)
 */
import type { Router, Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, PendingApprovalRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery } from '../../middleware/single-query.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { emitChange } from '../../services/event-bus.js';
import { expireOverdueApprovals } from '../../services/workspace/gate-expiry.js';
import { requestApprovalOp, listApprovalsOp } from '../../services/organism/operations/approvals.js';
import { isKeyArchived, isRecordArchived, RECORD_ARCHIVED } from '../../services/archive-record/state.js';
import { updateOrganismStructure } from '../../services/structure/snapshot.js';
import { canReadWorkspace } from '../../services/place/access.js';
import { resolveSpaceNamespace } from '../../services/workspace/write-items.js';
import { type UndeclaredSpaceRefusal } from '../../services/place/undeclared-space.js';
import { filePublishApproval, publishGateOf } from '../../services/workspace/operations/publish-approval.js';
import { workflowSpaceRefusal } from '../../services/place/workflow-space.js';
import { roleSatisfies, type OrganismHelpers } from './shared.js';
import { decideSuggestion, isMemberChangeAction } from '../../services/workspace/operations/suggestions.js';
import { logger } from '../../utils/logger.js';
import { callerOf } from '../../middleware/caller.js';
import { workspaceCallerOf, publishRecordsBatchOp } from '../../services/workspace/tool-ops.js';
import { parseDeclaredProvenanceInput } from '../../services/ai/provenance-input.js';
import { fencedSpaceRefusal } from '../../services/place/fenced-space.js';
import { checkOrganismNamespaceAccess } from '../../services/place/namespace-access.js';
import { isTeamGateAction } from '../../services/team-record/action-gate.js';
import { applyApprovedWorkplace, isWorkplaceMove } from '../../services/team/workplace-gate.js';
import { isAgentPolicyAction, mayDecideAgentAct } from '../../services/place/agent-policy.js';
import { siemEmit } from '../../services/siem/siem-export.js';
import { takeDecision } from '../../services/place/approval-decision.js';
import { cleanApprovalNote } from '../../services/organism/operations/approval-context.js';
import { draftBindingOf } from '../../services/place/draft-binding.js';

export function registerOrganismGateRoutes(router: Router, config: AimeatConfig, storage: Storage, H: OrganismHelpers): void {
  const { memberRole, requireMember, writeDecision, readConfig, canWriteNamespace, draftedInstances, reopenRefusal, publishDraft, revertToDraft } = H;
  /** The session as the suggestion service takes it: its full identity, owner and roles. */
  const suggestionCaller = (req: Request) => ({
    principal: resolveIdentity(req.auth!, config.nodeId), owner: (req.auth!.owner as string) ?? '', roles: req.auth!.roles ?? [],
    // The fenced-space rule reads the session's scopes when an approval writes the manifest.
    scopes: req.auth!.scopes ?? [],
  });
  /** The shared UNDECLARED_SPACE refusal (services/workspace/write-items.ts), sent as it comes. */
  const sendRefusal = (res: Response, r: UndeclaredSpaceRefusal): void => {
    res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details));
  };
  /**
   * What a publish refused for its content or its version answers. A write-guard refusal is a CONFLICT (the
   * record moved, or the space is append-only), distinct from a schema shape violation so writers know to
   * re-read, not to reshape.
   */
  const sendInvalid = (res: Response, violations: unknown): void => {
    const guardHit = (violations as Array<{ schema_rule?: string; message?: string }> | undefined)
      ?.find(v => String(v.schema_rule ?? '').startsWith('write_guard'));
    if (guardHit) {
      res.status(409).json(error(config.nodeId, 'WRITE_CONFLICT', guardHit.message ?? 'Write refused by the workspace write guard', 409, { violations }));
    } else {
      res.status(422).json(error(config.nodeId, 'SCHEMA_VALIDATION_FAILED', 'Draft does not match the schema', 422, { violations }));
    }
  };
  /**
   * The fenced-space rule (services/place/fenced-space.ts) for one record: true when the refusal was sent.
   * The publish and the reopen below write the record without asking the organism namespace rule
   * with its key, so they ask this themselves, before the publish gate files an approval and before
   * any write. A record space that names extensions takes this from an agent only through one of them.
   */
  const refusedByFence = async (req: Request, res: Response, orgId: string, wsId: string | undefined, namespace: string, instance: string): Promise<boolean> => {
    if (!wsId) return false;
    const who = callerOf(req, config.nodeId, storage);
    const fenced = await fencedSpaceRefusal({ storage, config }, { principal: who.principal, roles: who.roles, scopes: who.scopes },
      orgId, wsId, { key: `organism.${orgId}.w.${wsId}.${namespace}.${instance}.latest` });
    if (!fenced) return false;
    res.status(fenced.status).json(error(config.nodeId, fenced.code, fenced.message, fenced.status, fenced.details));
    return true;
  };
  /**
   * The organism rule's write test for the record's draft key (services/place/namespace-access.ts):
   * in a workspace, its creator, an organism admin, or a holder of the creator's contributor grant.
   * A publish consumes the draft and writes the record, and a reopen writes a draft, so both ask the
   * test a draft write asks. The flat organism namespace (no ws) keeps its membership rule. True when
   * the refusal was sent.
   */
  const refusedWorkspaceWrite = async (req: Request, res: Response, orgId: string, wsId: string | undefined, namespace: string, instance: string, act: 'publish' | 'write' | undefined, note?: string): Promise<boolean> => {
    if (!wsId) return false;
    const who = callerOf(req, config.nodeId, storage);
    // `act` is what the route is about to do, for the agent policy (services/place/agent-policy.ts);
    // undefined when the route already knows the act cannot happen, so no approval is filed for it.
    // `note` is the requester's note to the approver, stored on an approval the act files.
    const refusal = await checkOrganismNamespaceAccess({ storage, config },
      { principal: who.principal, owner: who.owner, roles: [...who.roles], scopes: who.scopes },
      `organism.${orgId}.w.${wsId}.${namespace}.${instance}.draft`, 'write', undefined, act ? { act, ...(note ? { note } : {}) } : undefined);
    if (!refusal) return false;
    res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message, refusal.status, refusal.details));
    return true;
  };

  // POST /v1/organisms/:id/approvals — request approval for an action (gate or auto-run).
  router.post('/v1/organisms/:id/approvals', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const id = req.params.id as string;
    // Membership, the actions filed elsewhere, the organism's and the workspace's policy, and the
    // record: services/organism/operations/approvals.ts requestApprovalOp, which aimeat_organism_approval_request
    // runs too.
    const out = await requestApprovalOp({ storage, config }, req.auth!, id, req.body ?? {});
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    const aid = out.approval.id;
    res.status(201).json(success(config.nodeId, { approval: out.approval, gated: out.gated, reason: out.reason }, [
      { description: 'List pending approvals', method: 'GET', url: `/v1/organisms/${id}/approvals?status=pending` },
      ...(out.gated ? [{ description: 'Resolve this approval', method: 'POST', url: `/v1/organisms/${id}/approvals/${aid}` }] : []),
    ]));
  });

  // GET /v1/organisms/:id/approvals — the approval inbox (members): services/organism/operations/approvals.ts
  // listApprovalsOp, which aimeat_organism_approvals runs too.
  router.get('/v1/organisms/:id/approvals', requireAuth(), requireScope('organism:read'), singleQuery(config.nodeId, 'status'), async (req, res) => {
    const out = await listApprovalsOp({ storage, config }, req.auth!, req.params.id as string, req.query.status as string | undefined);
    if (!out.ok) {
      res.status(out.status).json(error(config.nodeId, out.code, out.message));
      return;
    }
    res.json(success(config.nodeId, { approvals: out.approvals, total: out.total }));
  });

  // POST /v1/organisms/:id/publish — snapshot a draft into a new version + latest (or gate it).
  router.post('/v1/organisms/:id/publish', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const id = req.params.id as string;
    const organism = await storage.getOrganism(id);
    if (!organism) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      return;
    }
    const role = await memberRole(req, organism, id);
    if (!role) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism'));
      return;
    }

    const { namespace: given, id: instance, ws, expected_version: expectedRaw, note: noteRaw } = req.body ?? {};
    const wsId = typeof ws === 'string' ? ws : undefined;
    // TARGET-009 S1: the publisher's optimistic lock (required by requires_expected_version spaces)
    const expectedVersion = typeof expectedRaw === 'number' && Number.isFinite(expectedRaw) ? expectedRaw : null;
    if (!given || typeof given !== 'string' || !instance || typeof instance !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'namespace and id (instance) are required'));
      return;
    }
    // The requester's note to whoever approves the publish, when it waits for one.
    const cleaned = cleanApprovalNote(noteRaw);
    if (!cleaned.ok) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', cleaned.message)); return; }
    const note = cleaned.note;
    // A space's name is taken as well as its namespace, before the role check and the fence read it.
    const namespace = await resolveSpaceNamespace(storage, id, wsId, given);
    // A workspace workflow's record is published through the workflow route, which also installs it (workflow-space.ts).
    const heldWorkflow = workflowSpaceRefusal(namespace, 'publish', instance);
    if (heldWorkflow) { res.status(heldWorkflow.status).json(error(config.nodeId, heldWorkflow.code, heldWorkflow.message)); return; }
    if (!canWriteNamespace(role, namespace)) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only an admin or whoever created this space can publish here. Ask one of them, or publish somewhere you own.'));
      return;
    }
    if (await refusedByFence(req, res, id, wsId, namespace, instance)) return;
    // Before the publish gate files an approval: a caller who may not write the draft neither
    // publishes it nor asks a reviewer to. The write test names the act, which files the agent
    // policy's approval, only when there is a draft; with none, its refusal still comes first and
    // then NOT_FOUND, before the publish review gate below could file one either.
    const hasDraft = (await draftedInstances(id, wsId, namespace, [instance])).has(instance);
    // An archived record is read-only and refused below, so neither gate files an approval for it.
    const recordArchived = hasDraft && await isRecordArchived(storage, `${wsId ? `organism.${id}.w.${wsId}` : `organism.${id}`}.${namespace}.${instance}`);
    if (await refusedWorkspaceWrite(req, res, id, wsId, namespace, instance, hasDraft && !recordArchived ? 'publish' : undefined, note)) return;
    if (!hasDraft) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No draft to publish at ${namespace}.${instance}`));
      return;
    }
    // Archived content is read-only — block publishing into an archived organism/workspace.
    const pubGuard = await isKeyArchived(storage, wsId ? `organism.${id}.w.${wsId}.` : `organism.${id}.`);
    if (pubGuard.archived) {
      res.status(409).json(error(config.nodeId, 'ARCHIVED', `This ${pubGuard.level} is archived (read-only). Unarchive it before publishing.`));
      return;
    }
    if (recordArchived) {
      res.status(409).json(error(config.nodeId, 'ARCHIVED', RECORD_ARCHIVED));
      return;
    }

    const publisher = resolveIdentity(req.auth!, config.nodeId);

    // Config decides whether publishing needs a review gate. Absent / disabled = publish now.
    const pg = publishGateOf(await readConfig(id));
    if (pg) {
      // services/workspace/operations/publish-approval.ts: the undeclared-space refusal, then the approval with
      // the draft's binding and the note; aimeat_workspace_publish files it there too.
      const filed = await filePublishApproval(storage, { organismId: id, ws: wsId, namespace, instance, actor: publisher, expectedVersion, ...(note ? { note } : {}) }, pg);
      if (!filed.ok) { sendRefusal(res, filed.refusal); return; }
      const aid = filed.approval.id;
      res.status(202).json(success(config.nodeId, { gated: true, approval: filed.approval }, [
        { description: 'Review pending approvals', method: 'GET', url: `/v1/organisms/${id}/approvals?status=pending` },
        { description: 'Resolve this approval', method: 'POST', url: `/v1/organisms/${id}/approvals/${aid}` },
      ]));
      return;
    }

    const result = await publishDraft(id, wsId, namespace, instance, publisher, expectedVersion);
    if (!result.ok) {
      if (result.code === 'UNDECLARED_SPACE') {
        sendRefusal(res, result.refusal);
      } else if (result.code === 'ARCHIVED') {
        res.status(409).json(error(config.nodeId, 'ARCHIVED', RECORD_ARCHIVED));
      } else if (result.code === 'NO_DRAFT') {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No draft to publish at ${namespace}.${instance}`));
      } else {
        sendInvalid(res, result.violations);
      }
      return;
    }
    if (result.skipped) {
      // No-op re-publish (draft identical to the live .latest) — no new version, no decision-log or
      // structure-snapshot churn. The stale draft was still consumed.
      res.json(success(config.nodeId, { published: true, namespace, id: instance, version: result.version, skipped: true }, [
        { description: 'View the workspace', method: 'GET', url: `/v1/organisms/${id}/workspace` },
      ]));
      emitChange('organisms');
      return;
    }
    await writeDecision(id, publisher, `published ${namespace}.${instance} v${result.version}`, [`${namespace}.${instance}`]);
    res.json(success(config.nodeId, { published: true, namespace, id: instance, version: result.version }, [
      { description: 'View the workspace', method: 'GET', url: `/v1/organisms/${id}/workspace` },
      { description: 'List version history', method: 'GET', url: `/v1/memory?prefix=${encodeURIComponent(`organism.${id}.${namespace}.${instance}.version.`)}` },
    ]));
    emitChange('organisms');
    // Content growth changes the structure fingerprint (doc/record counts) → record a timeline snapshot.
    void updateOrganismStructure(storage, config, id, { event: 'content published', actor: publisher }).catch(err => { logger.warn('guardHit: best-effort', { error: String(err) }); });
    // Activation (05-mittaus.md): published workspace content is the team persona's first durable
    // output. Write-once, fire-and-forget — measuring a publish must never fail it.
    void import('../../services/onboarding/funnel.js')
      .then(m => m.recordActivation(storage, config, req.auth!.owner, 'workspace'))
      .catch(err => { logger.warn('publish: activation marker is best-effort', { error: String(err) }); });
  });

  // POST /v1/organisms/:id/workspace/records/publish — BATCH publish (Phase 2, data-access redesign).
  // Publishes MANY drafts in one workspace+namespace as ONE operation (a 520-record CADENCE import was
  // ~11k separate ops); the data path (publishDraftsBatch) amortises the namespace/manifest reads and
  // commits every version+latest in one bulk write. Same authorization as the single publish — active
  // member, meta.* needs admin/creator, archived is read-only. The publish REVIEW gate is per-decision,
  // so when it's enabled this batch path is refused (use POST /v1/organisms/:id/publish one at a time).
  // Body: { ws?, namespace, instances: [] | records: [], expected_versions?: { <instance>: <version> },
  // create_only?, dry_run? }. The body of the operation is publishRecordsBatchOp
  // (services/workspace/tool-ops.ts), which ctx.workspace.publishRecords runs too.
  // A17 (E2E test-quality audit). `requireAuth()` alone here meant the batch door asked less than the
  // single-record door it amortises, and less than the memory door the records land in — so an app
  // grant carrying any one scope could publish a workspace's records in bulk. organism:write is the
  // word: it is what the MCP surface already requires for workspace writes, and it is in
  // GRANDFATHERED_SCOPES, so every agent AND (as of today) every live app grant already carries it.
  // Owner sessions are unaffected — requireScope waves them through — so the SPA and CADENCE's own
  // owner-session imports do not change.
  router.post('/v1/organisms/:id/workspace/records/publish', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const who = callerOf(req, config.nodeId, storage);
    if (who.visitor) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'A session from another node is not a member of this organism.')); return; }
    // The session's scopes ride along: a record's provenance declaration needs provenance:write in
    // the session as well as on the grant (aiprov E3).
    const caller = workspaceCallerOf({ principal: who.principal, ownerName: who.owner, roles: [...who.roles], scopes: who.scopes }, config);
    const body = (req.body ?? {}) as Record<string, unknown>;
    // Two shapes: `instances` (draft ids, publish each record's existing draft) OR `records`
    // ([{id, value, visibility?}], DRAFT-LESS import: publish the supplied values directly, no draft
    // round-trip). records is the fast import path (one request for a whole CSV migration).
    // `dry_run` decides every record and writes nothing; `create_only` refuses an id that exists.
    const r = await publishRecordsBatchOp({ storage, config }, caller, {
      organismId: req.params.id as string,
      ws: typeof body.ws === 'string' && body.ws ? body.ws : undefined,
      namespace: body.namespace as string,
      records: Array.isArray(body.records) ? body.records : undefined,
      instances: Array.isArray(body.instances) ? body.instances : undefined,
      expectedVersions: body.expected_versions && typeof body.expected_versions === 'object' ? body.expected_versions as Record<string, number | null> : undefined,
      createOnly: body.create_only === true,
      dryRun: body.dry_run === true,
      // A record's own `ai_provenance`, validated by the parser every REST declaration goes through.
      parseDeclaration: parseDeclaredProvenanceInput,
    });
    if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details)); return; }
    res.json(success(config.nodeId, r.data));
  });

  // POST /v1/organisms/:id/revert — reopen a published record for editing (copy .latest → .draft).
  // Same write access as publish; not gated (creating a private draft is not a publish).
  router.post('/v1/organisms/:id/revert', requireAuth(), requireScope('organism:write'), async (req, res) => {
    const id = req.params.id as string;
    // The organism and the caller's role: services/organism-read/member.ts, which
    // aimeat_workspace_revert_to_draft asks too.
    const member = await requireMember(req, res, id);
    if (!member) return;
    const { organism, role } = member;
    const { namespace: given, id: instance, ws } = req.body ?? {};
    const wsId = typeof ws === 'string' ? ws : undefined;
    if (!given || typeof given !== 'string' || !instance || typeof instance !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'namespace and id (instance) are required'));
      return;
    }
    const namespace = await resolveSpaceNamespace(storage, id, wsId, given);
    // A workspace workflow's record is changed through the workflow routes (workflow-space.ts).
    const heldWorkflow = workflowSpaceRefusal(namespace, 'reopen', instance);
    if (heldWorkflow) { res.status(heldWorkflow.status).json(error(config.nodeId, heldWorkflow.code, heldWorkflow.message)); return; }
    if (!canWriteNamespace(role, namespace)) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only an admin or whoever created this space can change this. Ask one of them.'));
      return;
    }
    // Reopening WRITES a draft of the record, so the fenced-space rule applies as it does to a draft write.
    if (await refusedByFence(req, res, id, wsId, namespace, instance)) return;

    const reverter = resolveIdentity(req.auth!, config.nodeId);
    // Organism membership is not workspace access. Revert READS the published record and writes its
    // full value back as a `.draft` under the caller's own identity, so without this the record list
    // for a workspace answers a non-granted member 404 while revert hands them the same record's
    // contents, one call at a time. canReadWorkspace is the gate the read doors use; 404 rather than
    // 403 for the same reason they do, so the refusal does not confirm the record exists.
    if (wsId && !(await canReadWorkspace(storage, config, organism, req.auth!.sub, req.auth!.owner, reverter, wsId))) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No published record at ${namespace}.${instance} to reopen`));
      return;
    }
    // Reading is not writing: a viewer reads the record and does not write its draft. The act goes to
    // the agent policy only when the reopen can happen; when it cannot, that refusal is the answer and
    // nothing is reopened, so no approval is filed for it and none is skipped for a reopen that happens.
    const cannot = await reopenRefusal(id, wsId, namespace, instance);
    if (await refusedWorkspaceWrite(req, res, id, wsId, namespace, instance, cannot ? undefined : 'write')) return;
    const result = cannot ? { ok: false as const, code: cannot } : await revertToDraft(id, wsId, namespace, instance, reverter);
    if (!result.ok) {
      if (result.code === 'UNDECLARED_SPACE') {
        sendRefusal(res, result.refusal);
      } else if (result.code === 'NO_LATEST') {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No published record at ${namespace}.${instance} to reopen`));
      } else {
        res.status(409).json(error(config.nodeId, 'DRAFT_EXISTS', `A draft already exists for ${namespace}.${instance} — edit it directly`));
      }
      return;
    }
    res.json(success(config.nodeId, { reopened: true, namespace, id: instance }, [
      { description: 'View the workspace', method: 'GET', url: `/v1/organisms/${id}/workspace` },
      { description: 'Publish the edited draft', method: 'POST', url: `/v1/organisms/${id}/publish` },
    ]));
    emitChange('organisms');
  });

  // POST /v1/organisms/:id/approvals/:aid — resolve (approve | reject | edit). Human-only, role-gated.
  router.post('/v1/organisms/:id/approvals/:aid', requireAuth(), requireRole('owner'), async (req, res) => {
    const id = req.params.id as string;
    const aid = req.params.aid as string;
    const organism = await storage.getOrganism(id);
    if (!organism) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      return;
    }
    // Durable pause: abort overdue approvals first, so a resolve of an expired one 409s below.
    await expireOverdueApprovals(storage, new Date().toISOString());
    const approval = await storage.getPendingApproval(aid);
    if (!approval || approval.organismId !== id) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Approval not found'));
      return;
    }
    // A member's suggested workspace change is decided by its own rules, whatever the record's
    // approverRole says: the workspace's creator or an organism admin, never the member who made it,
    // and approving it runs the change again against the workspace as it is now.
    if (isMemberChangeAction(approval.action)) {
      const { decision: sd, note: snote, revision: srevision } = req.body ?? {};
      if (sd === 'edit') {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', "A member's suggestion is approved or declined as it was sent. To change it, decline it and make the change yourself."));
        return;
      }
      const decided = await decideSuggestion({ storage, config }, suggestionCaller(req), { orgId: id, id: aid, decision: sd, note: snote, revision: srevision });
      if ('ok' in decided && decided.ok === false) {
        res.status(decided.status).json(error(config.nodeId, decided.code, decided.message, decided.status, decided.details));
        return;
      }
      res.json(success(config.nodeId, { approval: await storage.getPendingApproval(aid), decision: sd, ...decided }, [
        { description: 'View the workspace', method: 'GET', url: `/v1/organisms/${id}/workspace` },
      ]));
      return;
    }
    if (approval.status !== 'pending') {
      res.status(409).json(error(config.nodeId, 'ALREADY_RESOLVED', `Approval already ${approval.status}`));
      return;
    }

    // Approver must be an active member whose role satisfies the approval's approverRole.
    const role = await memberRole(req, organism, id);
    // An act the agent policy held (services/place/agent-policy.ts) is decided by the agent's own
    // person or an organism creator or admin, and only by a person in person: an AI never approves
    // what an AI was asked to wait for.
    if (isAgentPolicyAction(approval.action)) {
      const who = callerOf(req, config.nodeId, storage);
      if (!who.inPerson || !mayDecideAgentAct(approval, who.owner, role)) {
        res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', "This approval is decided by the person whose AI asked, or by an organism owner or admin, signed in as themselves."));
        return;
      }
    } else if (!role || !roleSatisfies(approval.approverRole, role)) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', `Resolving this approval requires role "${approval.approverRole}"`));
      return;
    }

    const { decision: d, note, editedArguments } = req.body ?? {};
    if (!['approve', 'reject', 'edit'].includes(d)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'decision must be "approve", "reject", or "edit"'));
      return;
    }
    // A team's approval gate (services/team-record/action-gate.ts, T7) passes exactly the ask it holds, so
    // it is approved or declined as asked; the AI asks again for something different.
    if (d === 'edit' && (isTeamGateAction(approval.action) || isAgentPolicyAction(approval.action))) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'A team approval is approved or declined as it was asked. To change it, decline it and ask the AI for the changed action.'));
      return;
    }

    const decider = resolveIdentity(req.auth!, config.nodeId);
    const now = new Date().toISOString();

    const newStatus: PendingApprovalRecord['status'] = d === 'approve' ? 'approved' : d === 'reject' ? 'rejected' : 'edited';
    const updates: Partial<PendingApprovalRecord> & Pick<PendingApprovalRecord, 'status'> = { status: newStatus, decidedBy: decider, decidedAt: now, updatedAt: now };
    if (typeof note === 'string') updates.resolutionNote = note;
    if (d === 'edit' && editedArguments !== undefined) updates.arguments = editedArguments;

    // A publish gate executes the publish on approve/edit. The decision is TAKEN first, so of two people
    // who decide at the same moment one decides and nothing is published against a rejection, and a
    // publish that does not happen (no draft / invalid) puts the approval back to pending rather than
    // leaving it falsely approved (services/place/approval-decision.ts).
    const pargs = approval.arguments as Record<string, unknown> | undefined;
    const ns = typeof pargs?.namespace === 'string' ? pargs.namespace : undefined;
    const inst = typeof pargs?.instance === 'string' ? pargs.instance : undefined;
    const pws = typeof pargs?.ws === 'string' ? pargs.ws : undefined;
    const publish = approval.action === 'publish' && d !== 'reject' && ns && inst
      ? async () => {
        const pexp = typeof pargs?.expected_version === 'number' ? pargs.expected_version : null;
        // An approval filed with its draft's binding publishes that draft only; one filed before the
        // binding existed names none and publishes as it did.
        const pub = await publishDraft(id, pws, ns, inst, decider, pexp, draftBindingOf(pargs?.draft));
        return { done: pub.ok, value: pub };
      }
      : undefined;
    // The lead's yes to an agent's move out of the team makes the move (services/team/workplace-gate.ts).
    // Without its fingerprint, so the same ask made later is a new one.
    const move = isWorkplaceMove(approval.action) && d === 'approve'
      ? async () => {
        const moved = await applyApprovedWorkplace({ storage, config }, approval);
        return { done: moved.ok, value: moved.ok ? { ok: true as const } : { ok: false as const, code: 'MOVE_REFUSED' as const, moved } };
      }
      : undefined;
    if (move) updates.arguments = { ...approval.arguments, fingerprint: null };
    type Ran = Awaited<ReturnType<typeof publishDraft>> | Awaited<ReturnType<NonNullable<typeof move>>>['value'];
    const act: (() => Promise<{ done: boolean; value: Ran }>) | undefined = publish ?? move;
    const taken = await takeDecision(storage, approval, updates, act);
    if (!taken.taken) {
      if (!taken.now) res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Approval not found'));
      else res.status(409).json(error(config.nodeId, 'ALREADY_RESOLVED', `Approval already ${taken.now.status}`));
      return;
    }
    if (!taken.done) {
      const pub = taken.value;
      if (!pub.ok) {
        // The approval stays pending on every refusal, an undeclared space included: the space can
        // be declared and the same approval approved again.
        if (pub.code === 'MOVE_REFUSED') {
          res.status(pub.moved.status).json(error(config.nodeId, pub.moved.code, pub.moved.message));
        } else if (pub.code === 'UNDECLARED_SPACE') {
          sendRefusal(res, pub.refusal);
        } else if (pub.code === 'ARCHIVED') {
          res.status(409).json(error(config.nodeId, 'ARCHIVED', RECORD_ARCHIVED));
        } else if (pub.code === 'DRAFT_CHANGED') {
          res.status(409).json(error(config.nodeId, 'DRAFT_CHANGED', 'The draft changed after you were asked to approve it, so nothing was published. Reject this request and ask the writer to send it again.', 409, { namespace: ns, id: inst }));
        } else if (pub.code === 'NO_DRAFT') {
          res.status(404).json(error(config.nodeId, 'NOT_FOUND', `No draft to publish at ${ns}.${inst}`));
        } else {
          sendInvalid(res, pub.violations);
        }
      }
      return;
    }

    const updated = taken.approval;
    const verb = d === 'approve' ? 'approved' : d === 'reject' ? 'rejected' : 'edited & approved';
    await writeDecision(id, decider, `${verb} gate: ${approval.action}`, [aid]);
    // A team's approval decided by a lead goes to the organisation's monitoring (services/siem/siem-export.ts, T10).
    if (isTeamGateAction(approval.action)) {
      siemEmit('team', { approval_id: aid, organism_id: id, action: approval.action, actor: approval.actor, status: newStatus, decided_by: decider });
    }

    res.json(success(config.nodeId, { approval: updated, decision: d }, [
      { description: 'View the decision log', method: 'GET', url: `/v1/organisms/${id}/workspace` },
    ]));
    emitChange('organisms');
  });
}
