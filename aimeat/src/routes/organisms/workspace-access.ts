/**
 * @file src/routes/organisms/workspace-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workspace discovery + per-workspace access control (request/list/decision/grant/revoke),
 *   email invitations, provisioned-code ("key") invitations, and the PUBLIC invitation token flow.
 *   Extracted from src/routes/organisms.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-28 — POST /:id/workspace-access asks organism:invite alone, as the decision, grant and revoke
 *     routes do: requireRole('agent') beside it refused an app session that holds the word.
 *   2026-12-26 — A new account's name is asked of services/account-name/account-name.ts (registration.protect_names).
 *   2026-12-26 — A key for a name of another node is refused as registration refuses it (security review
 *     portion 76, coherence C9).
 *   2026-12-25 — The code key cancel takes the key in one conditional write before it removes the account
 *     (withdrawCodeKey): a first sign-in at the same moment that took it first keeps its account, and the
 *     cancel answers 409 ALREADY_ACTIVATED (security review portion 61a, coherence C1).
 *   2026-12-25 — A code key's membership is stored only while the account it made stands (security review
 *     portion 58, C1).
 *   2026-12-25 — A grant to the workspace's creator is refused with details.reason workspace_creator, so a caller
 *     tells it from the other refusals.
 *   2026-12-25 — A code key for an address that is verified on another account is made as for any other
 *     address, in place of 409 EMAIL_TAKEN, which told the minter that the address has an account. The
 *     address stays the other account's (security review, item E3; Jouni, 2026-12-25).
 *   2026-12-24 — A code key is not made while the usage watch blocks the minter's mail sending and the node
 *     sends mail: 403 ACTION_BLOCKED (security review, item 49.4; Jouni, 2026-12-24).
 *   2026-12-23 — A code key makes its account and its membership in the organism's member-list order, where
 *     the member limit is asked again, so two keys at once cannot take the last place together
 *     (security review portion 37, change-prover).
 *   2026-12-22 — PATCH /:id/invitations/email/:invId runs updateEmailInvitation: the admin who edits
 *     becomes the invitation's sender, and an edit at the moment of an accept is refused rather than
 *     written over the used invitation (security review portion 37, F-c09f9d3c51).
 *   2026-12-21 — A code key's invitation keeps the key's keyed hash as its token hash, so the holder signs
 *     in with the key alone in the node's own window (services/owner/code-key-lookup.ts). Only a code of
 *     20 characters or more does; the answer says which (`key_alone`), and the mail of a shorter code
 *     names the username its holder signs in with.
 *   2026-12-16 — POST /v1/organisms/:id/invitations/email takes sign_in, home and external_days (federation phase D.1).
 *   2026-12-15 — POST /:id/workspace-access runs services/workspace/operations/access-request.ts, the request
 *     aimeat_workspace_access runs too (the cut, the record, the consent, the notice), and its limit is
 *     named (workspace.access-request) so the tool counts in it (security review M16, F-66e36c94a7,
 *     coherence C2 and C4). The answers are the same; the record now also announces the memory change.
 *   2026-12-15 — POST /v1/organisms/:id/invitations/email takes dry_run: the preview of what would be
 *     sent (services/invitation/email.ts), writing and sending nothing; a dry_run that is not a boolean
 *     is refused (400 INVALID_INPUT), never read as a send.
 *   2026-12-14 — A key's account joining and a cancelled key's account leaving change the organism's
 *     member list by that one name, as the list is now (storage addOrganismMemberName,
 *     removeOrganismMemberName), so a member change made at the same moment is not lost.
 *   2026-12-13 — GET /:id/workspace-access (one workspace and ?all=1) and POST /:id/workspace-access/decision
 *     ask mayManageAccessRequests (services/organism-read/workspace-access-requests.ts), the rule
 *     aimeat_workspace_access asks too, instead of writing it out; the answers are the same (coherence
 *     review 2026-12-13, remark 13).
 *   2026-12-12 — POST /:id/workspace-access keeps the message to 1000 characters, takes a quarter of the
 *     workspace-writes limit, and sends no second notice while the same request waits (answer
 *     `already_pending: true`) (unit review 2026-12-10, F-1906e6efa9).
 *   2026-12-11 — GET /:id/workspaces and GET /:id/workspace-access?all=1 take each workspace and its
 *     creator from workspaceRegistrations, the copy that counts, not the first registry copy in store
 *     order, which named a demoted admin the creator (secaudit2026nov23, item 8).
 *   2026-12-11 — A code key's mail takes a turn of the account's emailed-invitation allowance
 *     (rate_limits.invite_email), refused with 429 before the account is made (F-30ce4964ae).
 *   2026-12-11 — A code key's mail button goes to landing_url only when that is an address of the node
 *     or one of its apps, else to the node's own address (unit review 2026-12-10, F-e078e63c11).
 *   2026-12-10 — The rate limit reads its setting (rate_limits.invite_code; config/usage-limits.ts), so the operator can change it; the default is unchanged.
 *   2026-12-05 — An access request to a workspace whose creator is no account any more (erased, or
 *     left the organism) is sent to the organism's owners and admins.
 *   2026-11-19 — eraseOwner takes the config: the erasure removes each app as the owner's delete does.
 *   2026-11-15 — The access request and the grant notices open the workspace (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-11-13 — GET /:id/invitations/email asks services/organism-read/manager.ts
 *     pendingEmailInvitationsFor, the rule and the read aimeat_organism_invitations_email asks; the
 *     answers are unchanged (structure programme 2026-11, unit 2b). GET /:id/workspaces asks
 *     requireMember (services/organism-read/member.ts), the gate aimeat_workspace_list asks.
 *   2026-11-09 — POST workspace-access/grant says where the grantee stands in the organism and, for
 *     an account outside it, sends the organism invitation when the granter may invite
 *     (services/invitations.ts membershipAfterGrant). The role opened nothing for a non-member before.
 *   2026-11-08 — A code key's list entry and cancel act only on the account the key made (registered
 *     at or before the invitation); after that account's erasure the cancel closes the key and leaves
 *     a later holder of the name alone (secaudit2026nov08 round 14).
 *   2026-11-04 — The running mail service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveEmailService (codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — The key mail goes through mail-gate.ts sendMail as a third-party mail (codebase analysis 2026-11-03, item B3).
 *   2026-11-02 — A code key answers 403 PASSWORD_SIGN_IN_OFF when the password sign-in policy refuses
 *     a new password (services/sign-in/sign-in-policy.ts; IT review): its code is the account's password.
 *   2026-10-27 — A code-key account reads fromNodeMachine(req) for the setup code (secaudit2026oct26).
 *   2026-10-27 — fromLoopback is read through requestFromThisMachine (no forwarding header, a loopback Host) (secaudit2026oct26).
 *   v1.17.1 — 2026-10-23 — A code-key account passes whether the request came in on a loopback socket (fromLoopback), for the setup code of a node without an operator (secaudit2026oct22).
 *   v1.17.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): organism:read on GET /v1/organisms/:id/workspaces; organism:invite on POST /v1/organisms/:id/workspace-access, GET /v1/organisms/:id/workspace-access. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.16.1 — 2026-10-06 — The comments say how a key holder confirms the address on a node that
 *     requires one: at first sign-in, through the sign-in window's email completion. They said a
 *     verification code went out at mint, which it does not (audit of the secaudit last items).
 *   v1.16.0 — 2026-10-06 — SECURITY: only an owner of the organism mints a code key, and the account a
 *     key makes starts with its address unverified, for the person to verify from their account. Any member
 *     could mint one, and the address was marked verified, so a member could make an account that
 *     owned somebody else's address (secaudit 2026-10 follow-up, A1; Jouni 2026-10-06).
 *   v1.15.1 — 2026-10-05 — The code key's address is checked with isValidEmail (secaudit 2026-10, M2).
 *   v1.15.0 — 2026-10-05 — Cancelling a provisioned-code key erases the account it made with
 *     eraseOwner, the one account deletion (secaudit 2026-10, C7).
 *   v1.14.1 — 2026-10-02 — PATCH and cancel on /:id/invitations/email/:invId answer 404 for a
 *     provisioned-code key, which has its own cancel that also deletes the account it provisioned.
 *   v1.14.0 — 2026-10-02 — POST /:id/workspace-access/decision moves from requireRole('agent') to
 *     requireScope('organism:invite'), the word grant, revoke and the MCP decide path already ask. The
 *     role gate let any agent decide whatever its scopes, and refused an app's own token (role app)
 *     even with the word, so the kit's workspaceTeam Approve and Decline failed in every app.
 *   v1.13.0 — 2026-09-30 — POST /:id/invitations/email takes `locale` (en | fi | es) for the email's
 *     language and answers `email_locale`, the language it went out in.
 *   v1.12.0 — 2026-09-29 — The workspace list's lastEvent passes the caller's classification reader
 *     (show) after its per-record read check, as GET /workspace/activity does since V1: an event
 *     about an item the caller may not see is not the list's last event (TARGET-082 V4).
 *   v1.11.1 — 2026-09-26 — The grantee's account in the grant and revoke doors comes from
 *     localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never
 *     names the local namesake (secaudit 2026-09, F-1).
 *   v1.11.0 — 2026-09-25 — The access decision (grant or revoke, the record, the notification) and
 *     requestStatus move to services/workspace-access-decision.ts unchanged, so the MCP decide path
 *     records and tells the requester as this route does.
 *   v1.10.0 — 2026-09-24 — The discovery list's enrichment reads each workspace's manifest and apps
 *     records through services/workspace-meta.ts, the copy that counts, not the first the scan held.
 *   v1.9.0 — 2026-08-23 — SECURITY (audit AI-triage, invariant 15): the four email-invitation doors
 *     move from requireRoleOrScope('agent', 'organism:invite') to requireScope('organism:invite').
 *     The role path ran first, so ANY agent passed and the scope word was decorative on the HTTP
 *     door while the MCP surface filtered tools on the same word — enforced where the owner reads,
 *     ignored where the write happens. Owner sessions still bypass scopes; an app session with the
 *     owner-granted scope still passes (the v1.4.0 intent); an agent without the word now gets 403.
 *   v1.1.0 — 2026-08-18 — Registration-mode gate (open|invite|closed): the code-key mint provisions via:'invitation' and maps RegistrationClosedError to 403 on a fully closed node.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/organisms.ts (max-file-lines)
 *   v1.1.0 — 2026-07-15 — Discovery list marks a workspace 'granted' for org managers (creator/admin),
 *     matching their automatic read access (isOrgManager).
 *   v1.2.0 — 2026-07-16 — Discovery access-probe batches every workspace-manifest read into ONE cross-owner
 *     key-IN query (readWsManifests + canReadWsManifest) instead of one canReadWs scan per workspace (N×M).
 *   v1.3.0 — 2026-07-16 — ?all=1 rosters ALL workspaces for an org creator/admin (was caller-owned only);
 *     PATCH email invitation (edit pending orgRole/workspaces); grant-apply loops moved to the shared
 *     applyInvitationWorkspaceGrants core (services/invitations.ts).
 *   v1.4.0 — 2026-07-18 — Email-invitation routes (create/list/edit/cancel) accept an app session (H-2)
 *     holding the owner-granted organism:invite scope via requireRoleOrScope — a published app (the
 *     Experience Center admin pane) invites customers with tier grants in-app. requireOrgAdmin still
 *     gates every path to the organism's creator/admin; agent/owner role callers are unchanged.
 *   v1.5.0 — 2026-07-18 — SECURITY (invite-hijack): the accept path now recipient-binds a signed-in
 *     session — its verified email must match inv.emailHash or 403 EMAIL_MISMATCH (invite NOT consumed);
 *     accept/GET refuse non-'link' invites (defence in depth). Additive: an inviter-pinned, allowlisted
 *     return_url lands the accepter back in the inviting app after join; GET returns a `viewer` verdict
 *     so the page warns about a mismatch before the button.
 *   v1.6.0 — 2026-08-11 — the email-invite cancel route calls cancelEmailInvitation() instead of
 *     flipping the record itself, so it and aimeat_organism_invitation_email_cancel share one write
 *     (August 2026 MCP audit step 8).
 *   v1.8.0 — 2026-08-15 — An access request's status is WRITTEN when it is decided, not computed from
 *     the grant table. The old expression had two values (`roles.has(requester) ? 'approved' :
 *     'pending'`) while the flow has four, so "denied" was indistinguishable from "never asked": a
 *     denied request returned to the reviewer's panel as pending for good, and denying it again did
 *     nothing. Found on a request denied 2026-07-11 and still pending a month later.
 *   v1.7.0 — 2026-08-11 — SECURITY (H-28): the code-invite mint authorizes what it hands out. An org
 *     role of 'admin' needs the organism's creator/admin; every per-workspace grant goes through the
 *     same requireWsManager check the email twin has always made, now in one shared
 *     authorizeWorkspaceGrants() used by all three invite doors.
 */
import type { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { fromNodeMachine } from '../../auth/loopback-pass.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { usageLimitOptions } from '../../config/usage-limits.js';
import { resolveIdentity, isSameOwner, localAccountName } from '../../utils/gaii.js';
import { accountNameRefusal, accountNameTaken } from '../../services/account-name/account-name.js';
import { authorizeRead } from '../../services/access-guard.js';
import { accountsNow } from '../../services/account/late-write.js';
import { emitChange } from '../../services/event-bus.js';
import { notify } from '../../services/notify.js';
import { organismLink } from '../../services/notifications/links.js';
import { hashPassword } from '../../services/sign-in/password.js';
import { provisionOwner, registrationRefusal, RegistrationClosedError } from '../../services/owner/provisioning.js';
import { nodeContext } from '../../services/node/context.js';
import { isOrganismOwner } from '../../services/place/owners.js';
import { memberLimitReached, organismFullSentence } from '../../services/organism-seat/member-limit.js';
import { inMemberListOrder } from '../../services/organism-record/member-list-lock.js';
import { countWorkspaceInstances, latestWorkspaceEvent, aggregateParticipants } from '../../services/workspace/operations/enrichment.js';
import { isOrgManager } from '../../services/place/access.js';
import { workspaceMetaReader } from '../../services/place/meta-read.js';
import { workspaceRegistrations } from '../../services/place/meta-read.js';
import { readerFor } from '../../services/classification/reader.js';
import { memoryTarget } from '../../services/classification/labels.js';
import { decideAccessRequest, requestStatus } from '../../services/workspace/operations/access-decision.js';
import { requestWorkspaceAccess } from '../../services/workspace/operations/access-request.js';
import { listWorkspaceAccessRequests, mayManageAccessRequests } from '../../services/organism-read/workspace-access-requests.js';
import { pendingEmailInvitationsFor } from '../../services/organism-read/manager.js';
import { servedDomain } from '../../services/app-domains-record/registry.js';
import { createEmailInvitation, previewEmailInvitation } from '../../services/invitation/email.js';
import { codeKeyTokenHash, codeSignsInAlone } from '../../services/owner/code-key-lookup.js';
import { cancelEmailInvitation, updateEmailInvitation, invitePublic, resolveInvitationReturnTarget, inviteEmailHash, normalizeOrgRole, normalizeWorkspaceGrants, applyInvitationWorkspaceGrants, membershipAfterGrant, InvitationError, INVITE_CODE_QUOTA_PER_MEMBER, INVITE_DEFAULT_EXPIRY_DAYS, INVITE_MAX_EXPIRY_DAYS } from '../../services/invitations.js';
import type { InvitationRecord, InvitationWorkspaceGrant } from '../../storage/repositories/invitation.repository.js';
import type { OrganismHelpers } from './shared.js';
import { eraseOwner } from '../../services/owner/erasure.js';
import { isValidEmail } from '../../utils/email-validator.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { newPasswordRefusal } from '../../services/sign-in/sign-in-policy.js';
import { sendMail } from '../../services/mail-gate.js';
import { mailRefusalStatus, takeInviteEmailOnNode } from '../../services/account/limits.js';
import { accountMadeBy, withdrawCodeKey, restoreCodeKey } from '../../services/owner/key-credentials.js';
import { readInvitedName, remoteNameRefusal } from '../../utils/login-identifier.js';

/**
 * Where a code key's mail may send its reader: an emailed invitation's return address (the node or an
 * app's subdomain), or an app's own domain the node serves now (services/app-domains-record/registry.ts),
 * over https. null for anything else.
 */
function keyLandingTarget(raw: unknown, config: AimeatConfig): string | null {
  const target = resolveInvitationReturnTarget(raw, config);
  if (target) return target;
  if (typeof raw !== 'string' || !URL.canParse(raw.trim())) return null;
  const url = new URL(raw.trim());
  // A page on the node's own origin, scheme and port included, whatever host form the node runs on.
  if (URL.canParse(config.baseUrl) && url.origin === new URL(config.baseUrl).origin) return url.toString();
  return url.protocol === 'https:' && servedDomain(url.hostname.toLowerCase()) ? url.toString() : null;
}

export function registerOrganismWorkspaceAccessRoutes(router: Router, config: AimeatConfig, storage: Storage, H: OrganismHelpers): void {
  const {
    memberRole, bareOwner, canReadWsManifest, readWsManifests, findWsEntry,
    memberRolesForWs, setWorkspaceRole, revokeWorkspaceRole,
    requireWsManager, requireOrgAdmin, refuseOrgAdmin, requireMember, requireOrgMember, codeInviteGuards,
  } = H;

  /**
   * Normalize the per-workspace grants an invitation asks for, and authorize EACH one against the
   * caller. An invitation may only hand out access its sender could hand out directly, and
   * requireWsManager is where that rule is written: the workspace's own creator, or an org
   * creator/admin. The grant itself is later written on the workspace CREATOR's behalf
   * (applyInvitationWorkspaceGrants), which is precisely why the sender has to be checked here — the
   * consent that comes out of it carries no trace of who asked for it.
   *
   * Returns the normalized grants, or null when one was refused: requireWsManager has already sent
   * that response (404 for a workspace that does not exist, 403 for one the caller does not manage).
   */
  const authorizeWorkspaceGrants = async (
    req: Request, res: Response, id: string, raw: unknown,
  ): Promise<InvitationWorkspaceGrant[] | null> => {
    const grants = normalizeWorkspaceGrants(raw);
    for (const g of grants) {
      if (!(await requireWsManager(req, res, id, g.ws))) return null;
    }
    return grants;
  };

  /* ── GET /v1/organisms/:id/workspaces — discover every workspace in the org (membership-gated,
   * names + creator + your access status). Discovery is open to members; content stays gated. ── */
  router.get('/v1/organisms/:id/workspaces', requireAuth(), requireRestScope('organism:read'), async (req, res) => {
    const id = req.params.id as string;
    // The organism and the membership rule: services/organism-read/member.ts, which aimeat_workspace_list asks too.
    const member = await requireMember(req, res, id);
    if (!member) return;
    const { organism } = member;
    const callerGaii = resolveIdentity(req.auth!, config.nodeId);
    const ownerName = req.auth!.owner as string;
    // An org manager (creator/admin) reads every workspace under the organism → mark them 'granted'
    // without a per-workspace canReadWs probe (resolved once, not per row).
    const manager = await isOrgManager(storage, id, ownerName);
    // `include` so an archived organism's registry (cascade-archived with it) still lists workspaces.
    // Each workspace from the registry copy that counts (workspaceRegistrations): the first copy in
    // store order named a demoted admin the creator, who then saw it as theirs (secaudit2026nov23, item 8).
    const regs = await workspaceRegistrations(storage, id, { nodeId: config.nodeId });
    const seen = new Map<string, { id: string; name: string; created_by: string; created_at?: string; access: 'owner' | 'granted' | 'none'; archived: boolean }>();
    for (const [wsId, { entry: w, creator: createdBy }] of regs) {
      // access resolved in a second pass: owner rows are known now; the rest need a manifest probe,
      // batched into ONE cross-owner read below instead of one canReadWs scan per workspace.
      seen.set(wsId, { id: wsId, name: w.name ?? wsId, created_by: createdBy, created_at: w.createdAt, access: createdBy === ownerName ? 'owner' : 'none', archived: w.archived === true });
    }
    // Non-owner workspaces: a manager reads all (→ 'granted'); everyone else gets a real read-authz probe.
    // Batch the probes' manifest reads into ONE key-IN query, then decide each from its pre-fetched
    // manifest (authorizeRead/eco checks unchanged — identical semantics to per-ws canReadWs).
    const toProbe = manager ? [] : [...seen.values()].filter(w => w.access === 'none').map(w => w.id);
    if (manager) {
      for (const w of seen.values()) if (w.access === 'none') w.access = 'granted';
    } else if (toProbe.length) {
      const manifests = await readWsManifests(id, toProbe);
      for (const wsId of toProbe) {
        if (await canReadWsManifest(callerGaii, `organism.${id}.w.${wsId}.meta.manifest`, manifests.get(wsId) ?? null)) {
          seen.get(wsId)!.access = 'granted';
        }
      }
    }

    // ?include=enrichment — fold the per-workspace getWorkspace+activity+participants fan-out (3N
    // requests, each re-scanning the same prefix) into this ONE response. The three projections keep
    // their EXACT per-endpoint semantics: recs/docs over all records in a readable workspace (= what
    // GET /workspace returns when canReadWs passed); lastEvent over the per-record read-authorized
    // subset (= GET /workspace/activity); participants over the raw bucket (= GET /workspace/participants,
    // counts only — no agent names). Single scan of organism.{id}.w.; a per-ws fallback keeps counts
    // exact above the cap.
    const include = String(req.query.include ?? '').split(',').map(s => s.trim());
    const wantEnrichment = include.includes('enrichment');
    let result: Array<Record<string, unknown>> = [...seen.values()];
    if (wantEnrichment) {
      const ENRICH_SCAN_CAP = 20000;
      const wRoot = `organism.${id}.w.`;
      const buckets = new Map<string, MemoryRecord[]>();
      let perWsScan = false;
      const scan = await storage.listAllMemory({ prefix: wRoot, limit: ENRICH_SCAN_CAP });
      if (scan.total > ENRICH_SCAN_CAP) {
        perWsScan = true;   // org too large for one scan → scoped per-ws scans below (still 1 HTTP request)
      } else {
        for (const r of scan.items) {
          const wsId = r.key.slice(wRoot.length).split('.')[0];
          if (!wsId) continue;
          let arr = buckets.get(wsId);
          if (!arr) { arr = []; buckets.set(wsId, arr); }
          arr.push(r);
        }
      }
      // pending publish-review counts per workspace (folds the frontend's separate listApprovals call in).
      const reviewByWs: Record<string, number> = {};
      for (const a of await storage.listPendingApprovals(id, { status: 'pending' })) {
        const w = (a.arguments as { ws?: string } | undefined)?.ws;
        if (w) reviewByWs[w] = (reviewByWs[w] ?? 0) + 1;
      }
      const enriched: Array<Record<string, unknown>> = [];
      const metaReader = workspaceMetaReader(storage, id, config.nodeId);
      const reader = readerFor({ storage, config }, req.auth);
      for (const w of seen.values()) {
        if (w.access === 'none') { enriched.push({ ...w }); continue; }
        const root = `organism.${id}.w.${w.id}`;
        const bucket = perWsScan
          ? (await storage.listAllMemory({ prefix: `${root}.`, limit: 10000 })).items
          : (buckets.get(w.id) ?? []);
        const manifestRec = await metaReader.pick(w.id, 'meta.manifest', bucket);
        const manifest = (manifestRec?.value as Record<string, unknown> | undefined) ?? null;
        const appsRec = await metaReader.pick(w.id, 'meta.apps', bucket);
        // Per-record read-authorization for lastEvent (cross-owner only; same-owner short-circuits) —
        // identical to GET /workspace/activity.
        const readable: MemoryRecord[] = [];
        for (const r of bucket) {
          if (r.ownerGaii !== callerGaii && !isSameOwner(r.ownerGaii, callerGaii)) {
            const d = await authorizeRead(storage, config, { ownerGaii: r.ownerGaii, accessorGaii: callerGaii, resourceKey: r.key, visibility: r.visibility, groupId: r.groupId, action: 'read' });
            if (!d.allowed) continue;
          }
          readable.push(r);
        }
        // The classification reader (TARGET-082), as in GET /workspace/activity: the last event names
        // an item (its space and id), so it comes only from items this caller may see.
        const shown = await reader.show(readable, r => memoryTarget(r.ownerGaii, r.key));
        const { recs, docs } = countWorkspaceInstances(bucket, manifest, root);
        enriched.push({
          ...w,
          enrichment: {
            hasManifest: !!manifestRec,
            recs, docs,
            lastEvent: latestWorkspaceEvent(shown, manifest, root),
            participants: aggregateParticipants(bucket, { root, members: organism.members ?? [], creator: w.created_by, viewerOwner: ownerName, nodeId: config.nodeId }),
            pendingReviews: reviewByWs[w.id] ?? 0,
            apps: ((appsRec?.value as { apps?: unknown[] } | undefined)?.apps) ?? [],
          },
        });
      }
      result = enriched;
    }
    res.json(success(config.nodeId, { workspaces: result }));
  });

  /* ── POST /v1/organisms/:id/workspace-access — request access to a workspace. Records the request
   * and grants the requester's OWN contributions to the organism, so once approved their additions
   * are visible to the creator + other members. Body: { ws, message? }. ── */
  router.post('/v1/organisms/:id/workspace-access', requireAuth(), requireRestScope('organism:invite'), rateLimit(usageLimitOptions(config, 'workspaceWrites', { factor: 0.25 }), undefined, 'workspace.access-request'), async (req, res) => {
    const id = req.params.id as string;
    const { ws } = req.body ?? {};
    const organism = await storage.getOrganism(id);
    if (!organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found')); return; }
    if (!(await memberRole(req, organism, id))) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism')); return; }
    if (!ws || typeof ws !== 'string') { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ws is required')); return; }
    const entry = await findWsEntry(id, ws);
    if (!entry) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Workspace not found')); return; }
    // The message cut, the record, the consent, the pending dedupe and the notice to the deciders:
    // services/workspace/operations/access-request.ts, which aimeat_workspace_access request runs too. The
    // record holder is this session's identity, as it was here (an agent's own GAII).
    const callerGaii = resolveIdentity(req.auth!, config.nodeId);
    const r = await requestWorkspaceAccess({ storage, config }, {
      orgId: id, ws, entry: { createdBy: entry.createdBy ?? bareOwner(entry.ownerGaii), ...(entry.name ? { name: entry.name } : {}) },
      requester: req.auth!.owner as string, holderGaii: callerGaii, principal: callerGaii, message: req.body?.message,
    });
    if (!r.ok) {
      if (r.code === 'NOT_FOUND') { res.status(404).json(error(config.nodeId, 'NOT_FOUND', r.message)); return; }
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', r.message)); return;
    }
    res.status(201).json(success(config.nodeId, r.answer));
  });

  // requestStatus (what a request record says about itself) and the decision itself live in
  // services/workspace/operations/access-decision.ts, which the MCP aimeat_workspace_access decide path calls too.

  /* ── GET /v1/organisms/:id/workspace-access?ws= — the workspace creator (or org admin) lists the
   * pending/decided access requests for a workspace they own. ── */
  router.get('/v1/organisms/:id/workspace-access', requireAuth(), requireRestScope('organism:invite'), async (req, res) => {
    const id = req.params.id as string;
    const ws = typeof req.query.ws === 'string' ? req.query.ws : undefined;
    const organism = await storage.getOrganism(id);
    if (!organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found')); return; }
    const role = await memberRole(req, organism, id);
    if (!role) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism')); return; }

    // ?all=1 (no ws) — access rosters in one request (replaces the Members tab's per-workspace
    // getWorkspaceAccess fan-out). An org creator/admin manages EVERY workspace (requireWsManager
    // grants them any single ws), so they get every workspace's roster; a plain member still gets
    // only the workspaces they created.
    if (!ws && (req.query.all === '1' || req.query.all === 'true')) {
      const ownerName = req.auth!.owner as string;
      // The creator of each workspace from the registry copy that counts, as findWsEntry decides it
      // for one workspace (secaudit2026nov23, item 8).
      const regs = await workspaceRegistrations(storage, id, { archived: 'exclude', nodeId: config.nodeId });
      const manageable: Array<{ id: string; name: string; createdBy: string }> = [];
      for (const [wsId, { entry: w, creator: createdBy }] of regs) {
        if (mayManageAccessRequests(role, createdBy, ownerName)) manageable.push({ id: wsId, name: w.name ?? wsId, createdBy });
      }
      const workspaces = await Promise.all(manageable.map(async (w) => {
        // Grants are OWNED by each workspace's creator — resolve roles via that creator, not the caller.
        const roles = await memberRolesForWs(`${w.createdBy}@${config.nodeId}`, id, w.id);
        const items = await listWorkspaceAccessRequests(storage, id, w.id);
        const requests = items.map(r => {
          const v = r.value as { requester?: string; message?: string; createdAt?: string; status?: string };
          const requester = v.requester ?? bareOwner(r.ownerGaii);
          return { requester, message: v.message ?? '', created_at: v.createdAt, status: requestStatus(v, requester, roles), role: roles.get(requester)?.role ?? null };
        });
        return { ws: w.id, name: w.name, created_by: w.createdBy, requests, members: [...roles.values()].map(m => ({ owner: m.owner, role: m.role, source: m.source ?? null, granted_by: m.grantedBy ?? null })) };
      }));
      res.json(success(config.nodeId, { workspaces }));
      return;
    }

    if (!ws) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ws is required')); return; }
    const entry = await findWsEntry(id, ws);
    if (!entry) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Workspace not found')); return; }
    const ownerName = req.auth!.owner as string;
    const createdBy = entry.createdBy ?? bareOwner(entry.ownerGaii);
    if (!mayManageAccessRequests(role, createdBy, ownerName)) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the workspace creator or an org admin can see access requests')); return;
    }
    const creatorGhii = `${createdBy}@${config.nodeId}`;
    const roles = await memberRolesForWs(creatorGhii, id, ws);   // owner → 'viewer' | 'contributor'
    const items = await listWorkspaceAccessRequests(storage, id, ws);
    const requests = items.map(r => {
      const v = r.value as { requester?: string; message?: string; createdAt?: string; status?: string };
      const requester = v.requester ?? bareOwner(r.ownerGaii);
      return { requester, message: v.message ?? '', created_at: v.createdAt, status: requestStatus(v, requester, roles), role: roles.get(requester)?.role ?? null };
    });
    const members = [...roles.values()].map(m => ({ owner: m.owner, role: m.role, source: m.source ?? null, granted_by: m.grantedBy ?? null, granted_at: m.grantedAt ?? null }));
    res.json(success(config.nodeId, { ws, requests, members }));
  });

  /* ── POST /v1/organisms/:id/workspace-access/decision — the workspace creator approves or denies a
   * request. Approve → grant the requester read access to the workspace's content. Body:
   * { ws, requester, decision: 'approve' | 'deny' }. ── */
  router.post('/v1/organisms/:id/workspace-access/decision', requireAuth(), requireScope('organism:invite'), async (req, res) => {
    const id = req.params.id as string;
    const { ws, requester, decision } = req.body ?? {};
    const organism = await storage.getOrganism(id);
    if (!organism) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found')); return; }
    const role = await memberRole(req, organism, id);
    if (!role) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not an active member of this organism')); return; }
    if (!ws || !requester || (decision !== 'approve' && decision !== 'deny')) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'ws, requester and decision (approve|deny) are required')); return;
    }
    const entry = await findWsEntry(id, ws);
    if (!entry) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Workspace not found')); return; }
    const ownerName = req.auth!.owner as string;
    const createdBy = entry.createdBy ?? bareOwner(entry.ownerGaii);
    if (!mayManageAccessRequests(role, createdBy, ownerName)) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the workspace creator or an org admin can decide access')); return;
    }
    // Grant or revoke, write the decision on the request record, tell the requester: the same
    // function the MCP aimeat_workspace_access decide path calls (services/workspace/operations/access-decision.ts).
    const decided = await decideAccessRequest({ storage, config }, {
      orgId: id, ws, wsName: entry.name ?? ws, creator: createdBy, requester, decision,
      role: req.body?.role === 'viewer' ? 'viewer' : 'contributor', decidedBy: ownerName,
    });
    res.json(success(config.nodeId, { ...decided, ws, requester }));
  });

  /* ── POST /v1/organisms/:id/workspace-access/grant — creator/admin DIRECTLY adds a member with a role
   * (no prior request). Body: { ws, grantee, role: 'viewer' | 'contributor' }. grantee may be an owner
   * name, GHII, or GAII — the grant applies to that OWNER (so all their agents inherit it). ── */
  router.post('/v1/organisms/:id/workspace-access/grant', requireAuth(), requireScope('organism:invite'), async (req, res) => {
    const id = req.params.id as string;
    const { ws, grantee, role } = req.body ?? {};
    if (!grantee || typeof grantee !== 'string' || (role !== 'viewer' && role !== 'contributor')) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', "grantee and role ('viewer' | 'contributor') are required")); return;
    }
    const createdBy = await requireWsManager(req, res, id, ws);
    if (!createdBy) return;
    const granteeOwnerName = localAccountName(grantee);
    if (granteeOwnerName === createdBy) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'The creator already has full access to their workspace', undefined, { reason: 'workspace_creator' })); return; }
    await setWorkspaceRole(`${createdBy}@${config.nodeId}`, id, ws as string, grantee, role, 'grant', req.auth!.owner as string);
    await notify(storage, `${granteeOwnerName}@${config.nodeId}`, {
      type: 'workspace_access_granted', title: `You were added to "${ws}" as ${role}`, link: organismLink(id, ws as string),
      i18n: { key: 'workspace_access_granted', vars: { ws: String(ws), role } },
    });
    emitChange('notifications');
    // A role is read only by an active member of the organism: say where the grantee stands, and
    // invite an account outside it when the granter may (the MCP grant tool calls the same function).
    const standing = await membershipAfterGrant(storage, config, {
      orgId: id, grantee, granter: req.auth!.owner as string, grants: [{ ws: ws as string, role }],
    });
    res.json(success(config.nodeId, { ws, grantee: granteeOwnerName, role, ...standing }));
  });

  /* ── POST /v1/organisms/:id/workspace-access/revoke — creator/admin removes a member's access.
   * Body: { ws, grantee }. ── */
  router.post('/v1/organisms/:id/workspace-access/revoke', requireAuth(), requireScope('organism:invite'), async (req, res) => {
    const id = req.params.id as string;
    const { ws, grantee } = req.body ?? {};
    if (!grantee || typeof grantee !== 'string') { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'grantee is required')); return; }
    const createdBy = await requireWsManager(req, res, id, ws);
    if (!createdBy) return;
    const revoked = await revokeWorkspaceRole(`${createdBy}@${config.nodeId}`, id, ws as string, grantee);
    res.json(success(config.nodeId, { ws, grantee: localAccountName(grantee), revoked }));
  });

  /* ══ Email invitations — invite people NOT yet in the system into this organism (+ workspaces) ══
   * A creator/admin invites an external email; a single-use, time-limited token goes out in an
   * emailed link. On accept the recipient registers a brand-new account (or uses their session) and
   * is joined to the organism + the selected workspaces with the chosen roles. Invites expire and
   * are cancellable before use. The token's raw value lives only in the link; only its hash is stored.
   * Distinct from the name-based /:id/invitations flow above, which targets already-registered owners.
   * The invite-creation core lives in services/invitations.ts (shared with the MCP tools); the accept
   * side stays here — it is session-bound and reuses this router's workspace-role helpers. */

  /* POST /v1/organisms/:id/invitations/email — invite an external email (creator/admin only).
   * createEmailInvitation() counts the inviter's account allowance, which the MCP tool shares
   * (services/account/limits.ts; C5), and holds the per-organism pending cap against accumulating
   * spam invites. */
  router.post('/v1/organisms/:id/invitations/email', requireAuth(), requireScope('organism:invite'), async (req, res) => {
    const callerGhii = req.auth!.owner as string;
    const id = req.params.id as string;
    const organism = await requireOrgAdmin(req, res, id);
    if (!organism) return;

    const { email, orgRole, workspaces, message, expiresInDays, return_url, locale, dry_run, sign_in, home, external_days } = req.body ?? {};
    // A dry_run that is not a boolean is refused before anything: read as left out, it would send the
    // invitation the caller asked only to see.
    if (dry_run !== undefined && typeof dry_run !== 'boolean') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'dry_run is true or false. Nothing was sent.'));
      return;
    }

    // Normalize + authorize each selected workspace grant (the inviter must be able to manage it).
    const wsGrants = await authorizeWorkspaceGrants(req, res, id, workspaces);
    if (!wsGrants) return;

    try {
      const input = {
        organism,
        inviterGhii: callerGhii,
        email,
        orgRole: normalizeOrgRole(orgRole),
        workspaces: wsGrants,
        message,
        expiresInDays,
        returnUrl: return_url, // allowlisted in createEmailInvitation (node origin / app subdomains only)
        locale, // en | fi | es; validated in createEmailInvitation
        // The person's sign-in way and outsider's days (federation phase D.1); checked in createEmailInvitation.
        signIn: sign_in, home, externalDays: external_days,
      };
      // dry_run: what would be sent, with the same checks, writing and sending nothing
      // (services/invitation/email.ts previewEmailInvitation).
      if (dry_run === true) {
        res.json(success(config.nodeId, { status: 'preview', sent: false, preview: await previewEmailInvitation(storage, config, input) }));
        return;
      }
      const { invitation, acceptUrl, emailSent, emailLocale, languageNote } = await createEmailInvitation(storage, config, input);
      res.status(201).json(success(config.nodeId, {
        invitation: invitePublic(invitation),
        email_sent: emailSent,
        email_locale: emailLocale,
        ...(languageNote ? { language_note: languageNote } : {}),
        // Returned to the authorized inviter so they can share the link manually (essential when SMTP is off).
        accept_url: acceptUrl,
      }));
    } catch (e) {
      if (e instanceof InvitationError) { res.status(e.status).json(error(config.nodeId, e.code, e.message)); return; }
      throw e;
    }
  });

  /* GET /v1/organisms/:id/invitations/email — list pending email invitations (creator/admin) */
  router.get('/v1/organisms/:id/invitations/email', requireAuth(), requireScope('organism:invite'), async (req, res) => {
    const id = req.params.id as string;
    // The manager rule and the read are services/organism-read/manager.ts, which
    // aimeat_organism_invitations_email asks too.
    const out = await pendingEmailInvitationsFor(storage, id, { owner: req.auth!.owner as string });
    if (!out.ok) { refuseOrgAdmin(res, out.code); return; }
    const invitations = out.invitations;
    res.json(success(config.nodeId, { invitations, total: invitations.length }));
  });

  /* PATCH /v1/organisms/:id/invitations/email/:invId — edit a PENDING email invite's role/workspace
   * grants (rights stay editable until accepted, mirroring the name-invite PATCH). Body: { orgRole?, workspaces? } */
  router.patch('/v1/organisms/:id/invitations/email/:invId', requireAuth(), requireScope('organism:invite'), async (req, res) => {
    const id = req.params.id as string;
    const invId = req.params.invId as string;
    const organism = await requireOrgAdmin(req, res, id);
    if (!organism) return;
    const inv = await storage.getInvitation(invId);
    // A provisioned-code key's grants were applied at mint; its cancel revokes the grants the record
    // names, so editing them here would leave the applied ones behind.
    if (!inv || inv.organismId !== id || inv.type === 'code') { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Invitation not found')); return; }
    if (inv.status !== 'pending') { res.status(409).json(error(config.nodeId, 'INVALID_STATE', `Invitation is already ${inv.status}`)); return; }
    const { orgRole, workspaces } = req.body ?? {};
    if (orgRole === undefined && workspaces === undefined) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Provide "orgRole" and/or "workspaces" to update')); return;
    }
    const wsGrants = workspaces !== undefined ? await authorizeWorkspaceGrants(req, res, id, workspaces) : undefined;
    if (wsGrants === null) return;
    try {
      // The admin who edits becomes the invitation's sender (services/invitations.ts updateEmailInvitation).
      const updated = await updateEmailInvitation(storage, {
        organismId: id, invitationId: invId, editorGhii: req.auth!.owner as string, orgRole, workspaces: wsGrants,
      });
      res.json(success(config.nodeId, { invitation: invitePublic(updated) }));
    } catch (e) {
      if (e instanceof InvitationError) { res.status(e.status).json(error(config.nodeId, e.code, e.message)); return; }
      throw e;
    }
  });

  /* POST /v1/organisms/:id/invitations/email/:invId/cancel — cancel a pending email invite (creator/admin) */
  router.post('/v1/organisms/:id/invitations/email/:invId/cancel', requireAuth(), requireScope('organism:invite'), async (req, res) => {
    const id = req.params.id as string;
    const invId = req.params.invId as string;
    const organism = await requireOrgAdmin(req, res, id);
    if (!organism) return;
    try {
      // Shared with aimeat_organism_invitation_email_cancel (services/invitations.ts).
      await cancelEmailInvitation(storage, { organismId: id, invitationId: invId });
    } catch (e) {
      if (e instanceof InvitationError) { res.status(e.status).json(error(config.nodeId, e.code, e.message)); return; }
      throw e;
    }
    res.json(success(config.nodeId, { status: 'cancelled' }));
  });

  /* ══ Provisioned-code invitations ("keys") — a second invitation TYPE whose account is created at
   * MINT time and whose emailed code IS the account password. The recipient logs in with the code on
   * the client (no magic-link accept step). Since 2026-10-06 only an OWNER of the organism mints one
   * (secaudit 2026-10 follow-up, A1): a key makes an account on the node, and the per-member quota
   * that let keyholders pass keys on is no longer reached by the mint. Cancellable while un-activated →
   * deletes the account + frees the slot. The routes take the organism:invite scope via
   * requireExternalPrincipal, so they work from an H-2 app origin (role 'app'); listing and cancelling
   * stay open to the member who minted a key. Each workspace grant is authorized against the minter.
   * Service-specific naming/format/email copy stays in the CLIENT: the caller supplies username +
   * code (its password) + a localized message + landing_url. */

  /* POST /v1/organisms/:id/invitations/code — mint a key (provisions an account, emails the code). */
  router.post('/v1/organisms/:id/invitations/code', ...codeInviteGuards, rateLimit(usageLimitOptions(config, 'inviteCode')), async (req, res) => {
    const id = req.params.id as string;
    const inviter = req.auth!.owner as string;
    const gate = await requireOrgMember(req, res, id);
    if (!gate) return;
    const { organism } = gate;
    // Only an owner of the organism mints a key: a key makes an ACCOUNT on this node, not only a
    // membership, and a member could make accounts in the node's name for anybody (Jouni, 2026-10-06;
    // secaudit 2026-10 follow-up, A1). An owner mints without the per-inviter quota.
    if (!isOrganismOwner(organism, inviter)) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only an owner of this organism can make a key, because a key makes a new account.'));
      return;
    }
    // Before the name is looked up: a node that makes no account this way does not tell which exist.
    const modeRefusal = registrationRefusal(config, 'invitation');
    if (modeRefusal) { res.status(403).json(error(config.nodeId, 'REGISTRATION_CLOSED', modeRefusal)); return; }

    const { email, username, code, display_name, locale, message, landing_url, workspaces, org_role, expires_in_days } = req.body ?? {};

    // A key may not hand out more than the person minting it holds: every workspace it grants is
    // authorized against the minter, because the grant is written on the workspace creator's behalf
    // and looks legitimate afterwards. The check runs BEFORE the account is provisioned, so a refused
    // key leaves no orphan owner behind. An owner may grant the admin role.
    const orgRole = normalizeOrgRole(org_role);
    const wsGrants = await authorizeWorkspaceGrants(req, res, id, workspaces);
    if (!wsGrants) return;

    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!cleanEmail || !isValidEmail(cleanEmail)) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'A valid "email" is required')); return; }
    if (!code || typeof code !== 'string' || code.length < 8) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'A "code" (min 8 chars) is required')); return; }
    // A code key's code is the new account's password: refused with the password sign-in policy off
    // or for operators only (services/sign-in/sign-in-policy.ts). The guest account is never an operator.
    const noPassword = newPasswordRefusal(config, false);
    if (noPassword) { res.status(noPassword.status).json(error(config.nodeId, noPassword.code, noPassword.message)); return; }
    const { name: uname, remoteNode } = readInvitedName(typeof username === 'string' ? username : '', config.nodeId);
    if (remoteNode) {
      const remote = remoteNameRefusal(uname, remoteNode);
      res.status(400).json(error(config.nodeId, remote.code, remote.message));
      return;
    }
    const nameErr = accountNameRefusal(config, uname);
    if (nameErr) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', nameErr)); return; }

    if (await accountNameTaken(storage, config, uname)) { res.status(409).json(error(config.nodeId, 'NAME_TAKEN', `Username "${uname}" is already registered`)); return; }
    // An address another account has verified stays that account's, and the answer here does not tell the
    // minter that it has one: the key's account holds the address unverified, as every key's does.
    // A key makes its person a member at once, so a full organism refuses it before anything is made
    // (services/organism-seat/member-limit.ts).
    const full = await memberLimitReached(storage, organism);
    if (full) { res.status(409).json(error(config.nodeId, 'CAPACITY_FULL', organismFullSentence(organism.name, full))); return; }
    // Where the mail's button goes: the node itself or one of its apps (keyLandingTarget). Any other
    // address gives way to the node's own, as the address an omitted landing_url gets: the mail comes
    // from the node and carries its name and a real key, so a button to a page of the minter's
    // choosing was the node's own phishing mail (unit review 2026-12-10, F-e078e63c11). The key is
    // still made, so no caller that names its own page loses the key.
    const landingUrl = keyLandingTarget(landing_url, config) ?? config.baseUrl;

    // The key mail takes a turn of the account's emailed-invitation allowance
    // (rate_limits.invite_email), the count an email invitation takes: the owner and their agents
    // share it, and the operator sets the number. The mail goes out in the node's name to an address
    // the minter chose, and before this one account could send about 4 300 of them a day (unit
    // review 2026-12-10, F-30ce4964ae). Taken before anything is written, so a refused key leaves no
    // account behind; a node that sends no mail counts nothing.
    const emailSvc = nodeContext().email;
    const mailTurn = emailSvc?.enabled ? await takeInviteEmailOnNode(`${inviter}@${config.nodeId}`) : null;
    if (mailTurn && !mailTurn.ok) {
      res.status(mailRefusalStatus(mailTurn)).json(error(config.nodeId, mailTurn.code, mailTurn.message));
      return;
    }

    // Provision the guest account: the code IS the password (hashed → a minted high-entropy credential,
    // so the strength validator is intentionally skipped). The address is NOT verified by the key: the
    // minter chose it and is handed nothing that proves the recipient reads it, so a key could claim
    // somebody else's address (secaudit 2026-10 follow-up, A1, as APP-2 decided for the invitation
    // link). It is the account's notification address, and the recipient confirms it at first sign-in.
    const passwordHash = await hashPassword(code);
    // Read after the account is made: the key's entry acts on an account registered at or before the
    // invitation's time (services/owner/key-credentials.ts accountMadeBy).
    let nowIso = '';
    try {
      // The account and its membership in the member-list order, where the limit is asked once more: two
      // keys at once would both see the last place free. A refused one makes no account.
      const late = await inMemberListOrder(storage, config, id, async () => {
        const current = await storage.getOrganism(id);
        const nowFull = current && await memberLimitReached(storage, current);
        if (!current) return { status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
        if (nowFull) return { status: 409, code: 'CAPACITY_FULL', message: organismFullSentence(current.name, nowFull) };
        await provisionOwner(storage, config, {
          // An owner-minted code key is the 'invitation' road: open in 'invite' mode, refused only
          // when the node is fully closed (the backstop below turns that into a clean 403).
          via: 'invitation',
          fromLoopback: fromNodeMachine(req),
          username: uname,
          displayName: (typeof display_name === 'string' && display_name.trim()) ? display_name.trim() : uname,
          passwordHash,
          locale: typeof locale === 'string' ? locale : undefined,
          enableMagicLink: false,
        });
        nowIso = new Date().toISOString();
        // Join the organism: the membership row and the organism's lists together.
        await (await accountsNow(storage, null, [uname])).write(async () => {
          await storage.createMembership({ id: uuidv4(), organismId: id, ghii: uname, role: orgRole, status: 'active', invitedBy: inviter, joinedAt: nowIso });
          await storage.addOrganismMemberName(id, uname, { admin: orgRole === 'admin' });
        });
        return null;
      });
      if (late) { res.status(late.status).json(error(config.nodeId, late.code, late.message)); return; }
    } catch (e) {
      if (e instanceof RegistrationClosedError) {
        res.status(403).json(error(config.nodeId, e.code, e.message));
        return;
      }
      throw e;
    }
    emitChange('ghii');
    // The address, kept unverified as the account's notification address. No verification code goes
    // out now: a code lives fifteen minutes and the recipient signs in with the key whenever they
    // read the mail. On a node that requires a confirmed address, that sign-in answers
    // EMAIL_NOT_VERIFIED with has_email, the sign-in window (sdk-libs/auth/modal.js) opens the email
    // completion with the address filled in, and POST /v1/ghii/login/attach-email sends the code then,
    // taking the key as the password (e2e-login-attach-email). Elsewhere the person verifies it from
    // their own account (POST /v1/ghii/email/verify).
    await storage.updateGHII(`${uname}@${config.nodeId}`, { notificationEmail: cleanEmail });

    // Grant the selected workspaces (creator-owned viewer/contributor consents — shared core). The
    // grants were authorized against the minter at the top of this handler.
    const grantedWs = await applyInvitationWorkspaceGrants(storage, config, { orgId: id, grants: wsGrants, grantee: uname, invitedBy: inviter });

    // Record the invitation (type 'code'; the provisioned account is the artifact). For a code of 20
    // characters or more its token hash is the key's keyed hash, so the holder signs in in the node's
    // own window with the key alone; a shorter code gets a random hash and signs in with the username
    // (services/owner/code-key-lookup.ts). The accept route refuses type 'code', so it opens nothing else.
    const keyAlone = codeSignsInAlone(code);
    // expiresAt is retained for the record but NOT auto-swept: a code key is reclaimed only by an
    // explicit cancel (see the expiry job, which skips type='code').
    const days = Number.isFinite(Number(expires_in_days)) ? Math.min(INVITE_MAX_EXPIRY_DAYS, Math.max(1, Math.floor(Number(expires_in_days)))) : INVITE_DEFAULT_EXPIRY_DAYS;
    const invitation: InvitationRecord = {
      id: uuidv4(),
      tokenHash: codeKeyTokenHash(config, code),
      organismId: id,
      orgRole,
      type: 'code',
      meta: null,
      workspaces: wsGrants,
      email: cleanEmail,
      emailHash: inviteEmailHash(cleanEmail),
      invitedBy: inviter,
      provisionedOwner: uname,
      message: (typeof message === 'string' && message.trim()) ? message.trim().slice(0, 1000) : null,
      status: 'pending',
      createdAt: nowIso,
      expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
      acceptedAt: null,
      acceptedBy: null,
      returnUrl: null, // code invites provision an account directly — no accept-page redirect
    };
    await storage.createInvitation(invitation);

    // Email the code + landing link (best-effort; a disabled transport returns false).
    let emailSent = false;
    if (emailSvc?.enabled && mailTurn?.ok) {
      emailSent = await sendMail(emailSvc, { kind: 'third-party', to: cleanEmail, count: { turn: mailTurn } }, { form: 'key-invite', args: {
        code,
        // A code that does not sign in alone needs the username beside it, and the holder has no other
        // place to learn it.
        username: keyAlone ? null : uname,
        landingUrl,
        orgName: organism.name,
        inviterName: inviter,
        message: invitation.message,
      }, locale: typeof locale === 'string' ? locale : undefined }) === 'sent';
    }

    emitChange('organisms');
    res.status(201).json(success(config.nodeId, { invitation: invitePublic(invitation), email_sent: emailSent, key_alone: keyAlone, workspaces: grantedWs }));
  });

  /* GET /v1/organisms/:id/invitations/code — the caller's own keys (creator/admin may pass ?all=1). */
  router.get('/v1/organisms/:id/invitations/code', ...codeInviteGuards, async (req, res) => {
    const id = req.params.id as string;
    const inviter = req.auth!.owner as string;
    const gate = await requireOrgMember(req, res, id);
    if (!gate) return;
    const all = req.query.all === '1' && gate.unlimited;
    const rows = (await storage.listInvitationsByOrganism(id, { status: 'pending' })).filter(v => v.type === 'code' && (all || v.invitedBy === inviter));
    const items: Array<{ id: string; email: string; display: string | null; status: string; activated: boolean; created_at: string; expires_at: string }> = [];
    for (const v of rows) {
      // Activation is derived, not stored: the provisioned account has logged in at least once. Only
      // the account the key made counts: after its erasure the name may belong to someone else, whose
      // sign-ins are not this key's (secaudit2026nov08 round 14).
      let activated = false;
      if (v.provisionedOwner) {
        const g = await storage.getGHII(`${v.provisionedOwner}@${config.nodeId}`);
        activated = !!g?.lastLoginAt && accountMadeBy(g, v);
      }
      items.push({
        id: v.id, email: v.email,
        display: v.provisionedOwner ? v.provisionedOwner.toUpperCase() : null,
        status: v.status, activated,
        created_at: v.createdAt, expires_at: v.expiresAt,
      });
    }
    const used = await storage.countInvitationsByInviter(inviter, { type: 'code', statuses: ['pending'] });
    res.json(success(config.nodeId, { items, total: items.length, quota: { used, limit: gate.unlimited ? 'unlimited' : INVITE_CODE_QUOTA_PER_MEMBER } }));
  });

  /* POST /v1/organisms/:id/invitations/code/:invId/cancel — cancel while un-activated (inviter or admin). */
  router.post('/v1/organisms/:id/invitations/code/:invId/cancel', ...codeInviteGuards, async (req, res) => {
    const id = req.params.id as string;
    const invId = req.params.invId as string;
    const inviter = req.auth!.owner as string;
    const gate = await requireOrgMember(req, res, id);
    if (!gate) return;
    const inv = await storage.getInvitation(invId);
    if (!inv || inv.organismId !== id || inv.type !== 'code') { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Key not found')); return; }
    if (inv.invitedBy !== inviter && !gate.unlimited) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the inviter or an org admin can cancel this key')); return; }
    if (inv.status !== 'pending') { res.status(409).json(error(config.nodeId, 'INVALID_STATE', `Key is already ${inv.status}`)); return; }

    // Refuse if the account has already been used (activated) — a live keyholder cannot be cancelled.
    // The account must be the one this key made. The invitation names it by its bare name, which is
    // released when the account is erased: a later holder of the name is somebody else's account, and
    // cancelling the key closes it without touching that account (secaudit2026nov08 round 14).
    const keyAccount = inv.provisionedOwner ? await storage.getGHII(`${inv.provisionedOwner}@${config.nodeId}`) : null;
    const ownAccount = !!inv.provisionedOwner && !!keyAccount && accountMadeBy(keyAccount, inv);
    const used = () => res.status(409).json(error(config.nodeId, 'ALREADY_ACTIVATED', 'This key has already been used — it can no longer be cancelled'));
    if (ownAccount && keyAccount?.lastLoginAt) { used(); return; }
    // The key is taken before the account is removed, in the conditional write a first sign-in takes
    // it with: a sign-in that took it first keeps its account and its password, and this cancel answers
    // that the key was used (security review portion 61a, coherence C1).
    if (!(await withdrawCodeKey(storage, invId, ownAccount))) {
      const now = await storage.getInvitation(invId);
      if (now?.acceptedBy) used();
      else res.status(409).json(error(config.nodeId, 'INVALID_STATE', `Key is already ${now?.status ?? 'gone'}`));
      return;
    }
    if (ownAccount && inv.provisionedOwner) {
      try {
        // Tear down the provisioned account: revoke ws grants, drop membership + roster, delete the account.
        for (const g2 of inv.workspaces) {
          const entry = await findWsEntry(id, g2.ws);
          if (!entry) continue;
          const createdBy = entry.createdBy ?? bareOwner(entry.ownerGaii);
          await revokeWorkspaceRole(`${createdBy}@${config.nodeId}`, id, g2.ws, inv.provisionedOwner);
        }
        const m = await storage.getMembership(id, inv.provisionedOwner);
        if (m) await storage.deleteMembership(m.id);
        await storage.removeOrganismMemberName(id, inv.provisionedOwner);
        // The one way an account is deleted (services/owner/erasure.ts): its memory, consents, sessions,
        // grants and audit rows go with it, which the storage cascade alone does not reach (secaudit
        // 2026-10, C7).
        await eraseOwner(storage, config.nodeId, inv.provisionedOwner, config);
      } catch (err) {
        // The account still stands, so the key is pending again and the cancel can be asked again.
        if (await storage.getGHII(`${inv.provisionedOwner}@${config.nodeId}`)) await restoreCodeKey(storage, invId);
        throw err;
      }
      emitChange('ghii');
    }
    emitChange('organisms');
    res.json(success(config.nodeId, { status: 'cancelled' }));
  });

}
