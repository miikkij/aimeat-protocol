/**
 * @file src/routes/organisms/crud.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Organism CRUD + lifecycle routes: create, list, the "waiting for you" aggregate,
 *   detail, update, delete, join and leave. Extracted from src/routes/organisms.ts to satisfy
 *   max-file-lines.
 * @version-history
 *   2026-11-29 — POST /:id/join and /:id/leave take an app session holding organism:join, for its own
 *     person and only on an organism that named the app (services/organism/app-join.ts). PUT takes
 *     join_apps, the apps the organism names.
 *   2026-11-26 — GET /v1/organisms/waiting calls services/organism-read/waiting.ts organismWaitingFor,
 *     where its read moved unchanged; the list of everything that waits for a person reads the same
 *     service. The answer is unchanged.
 *   2026-11-21 — GET /v1/organisms/:id carries the organism's own `objectives` for a member, with
 *     level, serves, until and their KPIs (services/structure/organism-objectives.ts).
 *   2026-11-20 — GET /v1/organisms/:id carries `value_per_member` for a member while the creators see
 *     the value report per member (services/value/per-member.ts).
 *   2026-11-20 — GET /v1/organisms/:id carries the organism's directive for a member and its answer
 *     counts for a creator or admin (services/organism/directives.ts).
 *   2026-11-19 — DELETE /v1/organisms/:id answers 409 KYC_RECORDS_RETAINED while the organism keeps customer due diligence records (AMLR art. 77).
 *   2026-11-15 — DELETE /v1/organisms/:id asks the team approval gate (services/team/action-gate.ts, T7).
 *   2026-11-14 — GET /v1/organisms and GET /v1/organisms/:id carry `team_names` ({ names, language })
 *     for an organism set up as a team (services/team/record.ts teamNamesFor), so a page names the
 *     team in its reader's language.
 *   2026-11-14 — POST /v1/organisms/:id/join asks services/organism-read/member.ts organismToJoin: a
 *     private organism answers an agent outside it 404, as aimeat_organism_join answers it (developer
 *     approval 2026-11-14); the person in person joins as before.
 *   2026-11-14 — GET /v1/organisms/:id reads through services/organism-read/member.ts organismShownTo,
 *     which aimeat_organism_get and the organism resource ask too; the answers are unchanged
 *     (structure programme 2026-11, unit 2b phase B).
 *   2026-11-13 — PUT /v1/organisms/:id asks services/organism-read/manager.ts organismForManager, the
 *     read and the rule aimeat_organism_update asks; the answers are unchanged (structure programme
 *     2026-11, unit 2b). buildOrganismList's query and its rules moved unchanged to
 *     services/organism-read/list.ts listedOrganisms, which the MCP organism list calls for the browse.
 *     POST /:id/leave calls services/organism-read/leave.ts leaveOrganismAs.
 *   2026-11-13 — SECURITY: GET /v1/organisms?member= leaves out, for an agent, an organism that does not
 *     admit it, as aimeat_organism_list and GET /v1/organisms/waiting do (organismsAdmitting,
 *     services/organism-agent-access.ts; structure programme 2026-11, unit 7).
 *   2026-11-13 — DELETE calls deleteOrganismRecords (services/organism-lifecycle.ts), which holds the
 *     delete sequence that stood here.
 *   2026-11-11 — DELETE detaches the organism's own remote MCP servers (with their personal sign-ins)
 *     and unlinks every SSO connection that joined people to it; both outlived the organism.
 *   2026-12-03 — PUT takes agent_policy, the organism's AI rules (services/organism/agent-policy-set.ts);
 *     an agent's change that waits for a person answers 403 AGENT_APPROVAL_REQUIRED with its details.
 *   2026-11-12 — PUT takes access_requests ('on' | 'off'): whether a person an app or page of the
 *     organism refused may ask for access (services/organism-join-requests/requests.ts).
 *   2026-11-10 — PUT lets only the account holder in person widen agent_access back to "all"
 *     (isOwnerInPerson). isOwnerPrincipal also admitted a session holding account:security, which an
 *     agent can hold.
 *   2026-11-04 — No per-organism read for a storage without listPendingApprovalsForOrgs: it is required
 *     on Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-10-27 — POST /v1/organisms and PUT /v1/organisms/:id check their bodies with validateBody
 *     (models/write-body-schemas.ts): a too-long or junk value is a 400 naming the field.
 *   2026-10-25 — GET /v1/organisms/waiting leaves out an organism that does not admit the calling
 *     agent (agentAccess 'listed'), as aimeat_organism_list does (secaudit2026oct22).
 *   2026-10-23 — Deleting an organism deletes its compliance documents (plan doc-mvlftkh9zmc9).
 *   2026-10-21 — The member filter's self test asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-18 — POST /v1/organisms and PUT /v1/organisms/:id ask the publish gate: a public organism
 *     by an agent without publish:public is made private (or keeps its level) and the answer is 202
 *     with `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 — SECURITY: GET /v1/organisms lists only 'public' and 'listed' organisms to a caller
 *     who is not the member asked about or an operator. ?visibility=private went to storage as the
 *     caller wrote it, and answered every private organism's name, description, creator, owners and
 *     admins to the anonymous internet (probed on aimeat.io and orgnode.example). The shared
 *     anonymous identity no longer counts as the member it names.
 *   2026-10-16 — DELETE /v1/organisms/:id asks memory:purge beside organism:write, as the workspace
 *     wipe does: it removes every record keyed under the organism for good, and deleting an organism
 *     is explicit and separately consented (invariant 8 as ruled by the developer on 2026-10-16).
 *   2026-10-15 — POST /v1/organisms with a shape answers `workspaces_not_created` beside `workspaces` (feature-list audit #56).
 *   v1.16.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): organism:read on GET /v1/organisms/waiting. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.15.0 — 2026-10-12 — POST /:id/leave no longer calls revokeDepartedMemberAccess itself:
 *     leaveOrganism() does, so aimeat_organism_leave takes the agents and workspace roles away too.
 *   v1.14.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.13.0 -- 2026-10-01 -- POST takes `shape` and `lang` and answers the workspaces the shape made;
 *     GET /v1/organisms/shapes lists the starting shapes (guided journey P5).
 *   v1.12.0 -- 2026-09-30 -- DELETE removes the organism's classification exceptions too.
 *   v1.11.0 -- 2026-09-30 -- DELETE purges the organism's unflushed classification audit rows.
 *   v1.10.0 -- 2026-09-29 -- TARGET-082 V4: GET /v1/organisms/:id reads the README through
 *     showOrganismReadme with the caller's ContentReader.
 *   2026-09-28 — PUT takes agent_access (which members' agents the organism admits).
 *   v1.9.1 -- 2026-09-26 -- The member filter's account comes from localAccountName (utils/gaii.ts),
 *     which keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.9.0 -- 2026-09-06 -- Review item 2.7: the four doors that change or destroy an organism
 *     carry the permission word the door that CREATES one has always carried. PUT, DELETE and
 *     leave take organism:write; join takes social:write, which is what aimeat_organism_join
 *     publishes. They were requireRole('agent') alone, which every agent satisfies.
 *   v1.7.0 — 2026-08-14 — SECURITY: POST /v1/organisms is gated by requireScope('organism:write').
 *     requireRoleOrScope('agent', …) admitted every agent by role before it read a scope, so the word
 *     removed aimeat_organism_create from the agent's MCP surface and let the same agent create
 *     organisms over HTTP. Owner and operator sessions are unaffected (requireScope bypasses them).
 *   v1.6.0 — 2026-08-11 — SECURITY (H-29): leaving an organism also detaches the leaver's agents from
 *     organism.agentGaiis and revokes their workspace-role consents (revokeDepartedMemberAccess) —
 *     the membership row went away while both of those kept working.
 *   v1.5.0 — 2026-08-11 — create/update/join/leave call services/organism-lifecycle.ts, the one copy
 *     of those writes shared with the MCP organism tools (August 2026 MCP audit step 8). The routes
 *     keep their gate and their envelope; the record build, the validation and the side effects moved.
 *   v1.4.0 — 2026-07-23 — buildOrganismList no longer forces perPage=20: a member-scoped list (the owner's own
 *     organisms, e.g. the /tab "mine" list and /waiting) returns ALL matches so old organisms stop dropping into
 *     Discover once the owner belongs to 20+. Discovery (no member filter) still page-caps at the storage default.
 *   v1.3.0 — 2026-07-16 — Add GET /v1/organisms/tab composite (my orgs + counts + public + list-order prefs);
 *     extracted buildOrganismList shared with GET /v1/organisms (redaction chain unchanged, Rule 10 preserved).
 *   v1.2.0 — 2026-07-16 — /waiting batches pending approvals (listPendingApprovalsForOrgs) + ws-name lookups
 *     (workspaceNamesByOrg) across all member orgs, instead of a per-org query loop.
 *   v1.1.0 — 2026-07-16 — ?include=counts uses workspaceCountsByOrg (ONE batched registry read) instead of
 *     a listAllMemory scan per organism.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/organisms.ts (max-file-lines)
 */
import { retainedUntil } from '../../services/kyc/store.js';
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import { validateBody } from '../../models/schemas.js';
import { OrganismCreateBody, OrganismUpdateBody } from '../../models/write-body-schemas.js';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireRole, requireScope, optionalAuth } from '../../auth/middleware.js';
import { emitChange } from '../../services/event-bus.js';
import { canSeeMembers, redactOrganism, rosterCallerFromAuth } from '../../services/organism/privacy.js';
import { showOrganismReadme } from '../../services/organism/readme.js';
import { teamNamesFor } from '../../services/team/record.js';
import { readerFor } from '../../services/classification/reader.js';
import { createOrganismRecord, updateOrganismRecord, joinOrganism, deleteOrganismRecords } from '../../services/organism/lifecycle.js';
import { publicShapes } from '../../data/organism-shapes.js';
import type { OrganismHelpers } from './shared.js';
import { isOrganismOwner } from '../../services/organism/ownership.js';
import { organismForManager } from '../../services/organism-read/manager.js';
import { listedOrganisms } from '../../services/organism-read/list.js';
import { leaveOrganismAs } from '../../services/organism-read/leave.js';
import { organismShownTo, organismToJoin } from '../../services/organism-read/member.js';
import { APP_JOIN_SCOPE, appSessionRef, appJoinTarget } from '../../services/organism/app-join.js';
import { appOrAgent } from '../../auth/app-or-agent.js';
import type { JoinRequestVia } from '../../storage/types/organisms-federation.js';
import { organismWaitingFor } from '../../services/organism-read/waiting.js';
import { isOwnerInPerson, resolveIdentity } from '../../utils/gaii.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { callerOf } from '../../middleware/caller.js';
import { teamDeleteGate } from '../../services/team/action-gate.js';
import { directiveFields } from '../../services/organism/directives.js';
import { agentPolicyFields, organismPolicySettings } from '../../services/organism/agent-policy.js';
import { perMemberFields } from '../../services/value/per-member.js';
import { objectiveFields } from '../../services/structure/organism-objectives.js';


export function registerOrganismCrudRoutes(router: Router, config: AimeatConfig, storage: Storage, H: OrganismHelpers): void {
  const { workspaceCountsByOrg } = H;

  /* ── POST /v1/organisms — Create a new organism.
   *
   * THE GATE, and why it is requireScope rather than requireRoleOrScope('agent', …). The role path
   * of that helper runs before it looks at any scope, so every agent passed whether or not its owner
   * had ticked organism:write. Measured on a running node: an agent holding seven explicit scopes
   * without the word could not see aimeat_organism_create on its MCP surface at all, because the
   * tool surface filters on the same word, and that agent still got 201 Created from this route. The
   * permission was real where the owner reads it and decorative where the write happens, which is
   * security DNA invariant 15. The other two organism write doors carried the same gate and moved
   * with it: POST /v1/organisms/:id/workspaces and POST /v1/organisms/:id/comments.
   *
   * requireScope keeps the owner-session bypass, so a person acting in their own session is
   * untouched (and an operator session carries the owner role, so it bypasses too). An agent, an
   * ecosystem app (GEAI) and a published app each need organism:write — the last two already did,
   * because neither carries the 'agent' role.
   *
   * NOBODY LOSES A CAPABILITY. organism:write has been in GRANDFATHERED_SCOPES since 2026-08-10
   * (services/scope/vocabulary-migration.ts), so every agent with a recorded scope list is handed
   * the word at boot, and a '*' agent is covered by the wildcard at this door. ── */
  router.post('/v1/organisms', requireAuth(), requireScope('organism:write'), validateBody(OrganismCreateBody, config.nodeId), async (req, res) => {
    const ghii = req.auth!.owner as string;
    const { name, description, type, location, interests, join_policy, max_members, visibility, member_visibility, shape, lang } = req.body ?? {};

    // The record, the board, the creator membership and the feed/timeline side effects live in
    // services/organism/lifecycle.ts, shared with aimeat_organism_create.
    const result = await createOrganismRecord({ storage, config }, ghii, {
      name, description, type, location, interests,
      joinPolicy: join_policy, maxMembers: max_members, visibility, memberVisibility: member_visibility,
      shape, lang,
      // A public organism asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4).
      publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth?.app ? { app: req.auth.app } : {}) },
    });
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }

    // A shaped create names the workspaces it could not make, so a 201 never hides a missing one.
    // 202 when the organism was made private and making it public waits for the owner.
    res.status(result.publishRequest ? 202 : 201).json(success(config.nodeId, {
      organism: result.organism,
      ...(result.workspaces ? { workspaces: result.workspaces, workspaces_not_created: result.workspacesNotCreated ?? [] } : {}),
      ...(result.publishRequest ? { publish_request: result.publishRequest } : {}),
      ...(result.warnings ? { warnings: result.warnings } : {}),
    }, [
      { description: 'View organism', method: 'GET', url: `/v1/organisms/${result.organism.id}` },
      { description: 'List members', method: 'GET', url: `/v1/organisms/${result.organism.id}/members` },
    ]));
  });

  /* ── GET /v1/organisms — List organisms ── */
  // Shared list builder for GET /v1/organisms and the /v1/organisms/tab composite — applies the member
  // privacy rule (a member's private orgs are enumerable only by the member or an operator), the optional
  // ?include=counts workspace count, and the per-organism roster redaction. Semantics identical to the
  // original inline handler (Rule 10 preserved: same selfOrOperator gate + rosterCallerFromAuth +
  // canSeeMembers + redactOrganism).
  async function buildOrganismList(
    auth: Express.Request['auth'],
    params: { type?: string; city?: string; interest?: string; visibility?: string; member?: string; page?: number; perPage?: number; include?: string },
  ): Promise<{ organisms: unknown[]; total: number }> {
    // Which organisms this caller is listed (the browse rule, the member rule, the operator's reach
    // and the agent-access filter): services/organism-read/list.ts, which aimeat_organism_list and
    // the aimeat://organisms resource list call for the browse.
    const listed = await listedOrganisms({ storage, config }, auth, params);

    // ?include=counts — attach workspace_count per org via ONE batched registry read.
    const include = String(params.include ?? '').split(',').map(s => s.trim());
    let payload: unknown[] = listed;
    if (include.includes('counts')) {
      const counts = await workspaceCountsByOrg(listed.map(o => o.id));
      payload = listed.map(o => ({ ...o, workspace_count: counts.get(o.id) ?? 0 }));
    }

    // Roster privacy: per-organism memberVisibility decides whether THIS caller gets the members[]/
    // agentGaiis fields. member_count is pre-redaction (a count is not an identity). The shared anonymous
    // identity is treated as unauthenticated (rosterCallerFromAuth).
    const listCaller = await rosterCallerFromAuth(storage, auth);
    // A team's names in every language, so the page shows each reader the name in theirs.
    const teamNames = await teamNamesFor(storage, listed);
    payload = await Promise.all((payload as Array<OrganismRecord & { workspace_count?: number }>).map(async (o) => {
      const canSee = await canSeeMembers(storage, o, listCaller);
      const team = teamNames.get(o.id);
      return { ...redactOrganism(o, canSee), member_count: o.members.length, members_hidden: !canSee, ...(team ? { team_names: team } : {}) };
    }));

    return { organisms: payload, total: payload.length };
  }

  router.get('/v1/organisms', optionalAuth(), async (req, res) => {
    // Express parses `?member[]=x` and `?member[k]=v` into an array/object, so the old `as string`
    // cast lied and buildOrganismList's `member.split()` threw a 500 on a crafted query from any
    // unauthenticated caller (CodeQL js/type-confusion, AI-triage 2026-08-23). Take the single
    // string form of each filter and drop anything that is not a plain string.
    const qstr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
    const result = await buildOrganismList(req.auth, {
      type: qstr(req.query.type), city: qstr(req.query.city), interest: qstr(req.query.interest),
      visibility: qstr(req.query.visibility), member: qstr(req.query.member),
      page: qstr(req.query.page) ? Number(qstr(req.query.page)) : undefined,
      perPage: qstr(req.query.per_page) ? Number(qstr(req.query.per_page)) : undefined,
      include: qstr(req.query.include),
    });
    res.json(success(config.nodeId, result));
  });

  // GET /v1/organisms/tab — the Organisms tab mount in ONE call: the owner's organisms (with workspace
  // counts) + the public discovery list + the saved list-order prefs. Folds the two GET /v1/organisms
  // reads (member+counts, public) + GET /v1/memory/organisms.ui. Owner. MUST be registered before the
  // /v1/organisms/:id captures (a literal 'tab' would otherwise match :id).
  router.get('/v1/organisms/tab', requireAuth(), requireRole('owner'), async (req, res) => {
    const owner = req.auth!.owner as string;
    const ownerGhii = `${owner}@${config.nodeId}`;
    const [mine, pub, uiRec] = await Promise.all([
      buildOrganismList(req.auth, { member: owner, include: 'counts' }),
      buildOrganismList(req.auth, { visibility: 'public' }),
      storage.getMemory(ownerGhii, 'organisms.ui'),
    ]);
    res.json(success(config.nodeId, {
      mine: mine.organisms,
      public: pub.organisms,
      uiPrefs: uiRec?.value ?? null,
    }));
  });

  /* ── GET /v1/organisms/waiting — everything across the caller's member organisms that needs their
   * decision, aggregated server-side: pending publish reviews (per workspace), pending join-requests
   * (orgs they manage), and incoming invitations. Replaces the home "Waiting for you" widget's per-org
   * 2–3N fan-out (listApprovals + listJoinRequests + listWorkspaces × O orgs). MUST be registered
   * before GET /:id so ':id' doesn't capture 'waiting'. ── */
  router.get('/v1/organisms/waiting', requireAuth(), requireRestScope('organism:read'), requireRole('agent'), async (req, res) => {
    // The read is services/organism-read/waiting.ts, which the list of everything that waits for a
    // person (services/home/waiting.ts) asks too. Flat `items`: review | join | invite.
    const items = await organismWaitingFor({ storage, config }, { owner: req.auth!.owner as string, principal: resolveIdentity(req.auth!, config.nodeId) });
    res.json(success(config.nodeId, { items }));
  });

  /* ── GET /v1/organisms/:id — Get organism detail ── */
  /* ── GET /v1/organisms/shapes?lang= — the starting shapes a new organism can take, with the
   * workspaces, spaces and schemas each one makes, in the asked language. Public data: it describes
   * what a create call would build, and nothing of anyone's. Registered before /:id. ── */
  router.get('/v1/organisms/shapes', (req, res) => {
    const lang = typeof req.query.lang === 'string' ? req.query.lang.slice(0, 2) : 'en';
    res.json(success(config.nodeId, { shapes: publicShapes(lang) }));
  });

  router.get('/v1/organisms/:id', optionalAuth(), async (req, res) => {
    const id = req.params.id as string;
    // The organism, the visibility rule (a private organism is there only for an active member) and
    // its active members: services/organism-read/member.ts, which aimeat_organism_get and the
    // organism resource ask too. A hidden organism answers as one that does not exist.
    const shown = await organismShownTo(storage, id, { owner: req.auth?.owner });
    if (!shown.ok) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      return;
    }
    const { organism, members } = shown;
    const readme = await showOrganismReadme(storage, readerFor({ storage, config }, req.auth), id);

    // Roster privacy (memberVisibility): redact members[]/agentGaiis for callers below the tier.
    // your_membership keeps "am I a member / what's my role" answerable for the SPA even when the
    // roster arrays are hidden; member_count stays (a count is not an identity). The shared
    // anonymous identity is treated as unauthenticated (rosterCallerFromAuth).
    const detailCaller = await rosterCallerFromAuth(storage, req.auth);
    const canSeeRoster = await canSeeMembers(storage, organism, detailCaller);
    const yourMembership = detailCaller.ownerName ? await storage.getMembership(id, detailCaller.ownerName) : null;
    const team = (await teamNamesFor(storage, [organism])).get(organism.id);

    res.json(success(config.nodeId, {
      organism: redactOrganism(organism, canSeeRoster),
      ...(team ? { team_names: team } : {}),
      member_count: members.length,
      readme,
      members_hidden: !canSeeRoster,
      your_membership: yourMembership ? { role: yourMembership.role, status: yourMembership.status } : null,
      // What the organism's creators ask a member's AI to do (services/organism/directives.ts).
      ...await directiveFields({ storage, config }, detailCaller.ownerName ?? undefined, id),
      // The organism's AI rules and which acts wait for a person, for an active member only
      // (services/organism/agent-policy.ts).
      ...(yourMembership?.status === 'active' ? await agentPolicyFields({ storage, config }, id) : {}),
      // The organism's own AI rules as its settings page edits them (services/organism/agent-policy.ts).
      ...(yourMembership?.status === 'active' ? await organismPolicySettings({ storage, config }, id) : {}),
      // Whether the creators see the value report per member, and this member's own numbers (services/value/per-member.ts).
      ...await perMemberFields({ storage, config }, detailCaller.ownerName ?? undefined, id),
      // The organism's own objectives, for a member (services/structure/organism-objectives.ts).
      ...await objectiveFields({ storage, config }, detailCaller.ownerName ?? undefined, id,
        req.auth ? resolveIdentity(req.auth, config.nodeId) : undefined, readerFor({ storage, config }, req.auth)),
    }));
  });

  /* ── PUT /v1/organisms/:id — Update organism ── */
  // INVARIANT 15: the word is enforced on every door or it does not exist. `organism:write` was on
  // the create door and on aimeat_organism_update, and absent here, so an agent granted only
  // memory:read could rename its owner's organism, rewrite the README and flip visibility to
  // public. Same word as the MCP tool that calls the same service.
  router.put('/v1/organisms/:id', requireAuth(), requireRole('agent'), requireScope('organism:write'), validateBody(OrganismUpdateBody, config.nodeId), async (req, res) => {
    const ghii = req.auth!.owner as string;
    const id = req.params.id as string;

    // Only creator or admin can update. The read and the rule: services/organism-read/manager.ts,
    // which aimeat_organism_update asks too.
    const gate = await organismForManager(storage, id, { owner: ghii });
    if (!gate.ok) {
      if (gate.code === 'NOT_FOUND') res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      else res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only creator or admin can update'));
      return;
    }
    const organism = gate.organism;

    const { name, description, type, location, interests, join_policy, max_members, visibility, readme, member_visibility, agent_access, access_requests, join_apps, agent_policy } = req.body ?? {};

    // Field validation, the update itself and the README memory key live in
    // services/organism/lifecycle.ts, shared with aimeat_organism_update.
    const result = await updateOrganismRecord({ storage, config }, organism, {
      name, description, type, location, interests, readme, agentPolicy: agent_policy,
      joinPolicy: join_policy, maxMembers: max_members, visibility, memberVisibility: member_visibility,
      agentAccess: agent_access, callerIsPerson: isOwnerInPerson(req.auth),
      accessRequests: access_requests,
      joinApps: join_apps,
      // Making it public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4).
      publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth?.app ? { app: req.auth.app } : {}) },
    });
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message, result.status, result.details));
      return;
    }
    // 202 when the rest applied and making it public waits for the owner.
    res.status(result.publishRequest ? 202 : 200).json(success(config.nodeId, {
      organism: result.organism, readme: result.readme,
      ...(result.agentPolicy ? { agent_policy: result.agentPolicy } : {}),
      ...(result.publishRequest ? { publish_request: result.publishRequest } : {}),
      ...(result.warnings ? { warnings: result.warnings } : {}),
    }));
  });

  /* ── DELETE /v1/organisms/:id — Delete organism ── */
  // Deleting is strictly more than updating, and it carried strictly less.
  // memory:purge beside organism:write, as DELETE /v1/organisms/:id/workspace asks: every record
  // keyed under the organism goes for good, every member's included, and nothing goes to the
  // deleted-memory bin. organism:write alone also renames, archives and leaves, so it is not a
  // separate consent to destroy (security-development-dna.md, invariant 8; Jouni, 2026-10-16).
  router.delete('/v1/organisms/:id', requireAuth(), requireRole('agent'), requireScope('organism:write', 'memory:purge'), async (req, res) => {
    const ghii = req.auth!.owner as string;
    const id = req.params.id as string;

    const organism = await storage.getOrganism(id);
    if (!organism) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
      return;
    }

    if (!isOrganismOwner(organism, ghii)) {
      res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Only the creator can delete'));
      return;
    }

    // An AI's delete of a whole team waits for a lead (services/team/action-gate.ts, T7).
    const held = await teamDeleteGate({ storage, config }, callerOf(req, config.nodeId, storage), [`organism.${id}.*`], 'delete the whole team');
    if (held) { res.status(held.status).json(error(config.nodeId, held.code, held.message, held.status, held.details)); return; }

    // Customer due diligence records the law keeps (AMLR art. 77) outlive the organism's own wish to
    // go: they are the firm's, kept five years after each relationship ends (services/kyc/store.ts).
    const kept = await retainedUntil(storage, config.nodeId, id);
    if (kept) {
      res.status(409).json(error(config.nodeId, 'KYC_RECORDS_RETAINED',
        `Archive this organism instead: it keeps customer records the anti-money-laundering law holds ${kept.until ? `until ${kept.until}` : 'for five years after each relationship ends'}, and they go on their own then.`,
        409, { cards: kept.cards, suspicions: kept.reports, until: kept.until, archive: `POST /v1/organisms/${id}/archive` }));
      return;
    }

    // The organism and every record that belongs to it (services/organism/lifecycle.ts).
    await deleteOrganismRecords(storage, config.nodeId, id, config);
    res.json(success(config.nodeId, { deleted: true }));
    emitChange('organisms');
  });

  /* ── POST /v1/organisms/:id/join — Join an organism ── */
  // `social:write` rather than organism:write, because that is the word aimeat_organism_join
  // publishes; the two doors reach the same service and must ask the same question.
  // An app session joins its own person with organism:join, into an organism that named the app
  // (services/organism/app-join.ts); every other caller meets the agent role and social:write as before.
  router.post('/v1/organisms/:id/join', requireAuth(), appOrAgent(APP_JOIN_SCOPE, requireRole('agent'), requireScope('social:write')), async (req, res) => {
    const ghii = req.auth!.owner as string;
    const id = req.params.id as string;
    const { message } = req.body ?? {};

    let organism: OrganismRecord;
    let via: JoinRequestVia | undefined;
    const appRef = appSessionRef(req.auth);
    if (appRef) {
      const target = await appJoinTarget(storage, config, req.auth!, appRef, id);
      if (!target.ok) { res.status(target.status).json(error(config.nodeId, target.code, target.message)); return; }
      organism = target.organism;
      via = target.via;
    } else {
      // The organism, and a private one answers an agent outside it as one that does not exist, so an
      // id alone opens no private organism to an agent: services/organism-read/member.ts, which
      // aimeat_organism_join asks too (developer approval 2026-11-14). The person in person joins as before.
      const target = await organismToJoin(storage, id, { owner: ghii, inPerson: isOwnerInPerson(req.auth) });
      if (!target.ok) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Organism not found'));
        return;
      }
      organism = target.organism;
    }

    // Membership checks, capacity, the policy branch and the approver notifications live in
    // services/organism/lifecycle.ts, shared with aimeat_organism_join.
    const result = await joinOrganism({ storage, config }, organism, ghii, message, via);
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }
    if (result.outcome === 'joined') {
      res.status(201).json(success(config.nodeId, { membership: result.membership, status: 'joined' }));
      return;
    }
    res.status(202).json(success(config.nodeId, { join_request: result.joinRequest, status: 'pending' }));
  });

  /* ── POST /v1/organisms/:id/leave — Leave an organism ── */
  // An app session takes its own person out with organism:join, only of an organism that named the app.
  router.post('/v1/organisms/:id/leave', requireAuth(), appOrAgent(APP_JOIN_SCOPE, requireRole('agent'), requireScope('organism:write')), async (req, res) => {
    const ghii = req.auth!.owner as string;
    const id = req.params.id as string;
    const appRef = appSessionRef(req.auth);
    if (appRef) {
      const target = await appJoinTarget(storage, config, req.auth!, appRef, id);
      if (!target.ok) { res.status(target.status).json(error(config.nodeId, target.code, target.message)); return; }
    }

    // The organism read, then the membership removal, the roster/admin sync and the departed member's
    // agents and workspace roles (revokeDepartedMemberAccess, services/organism/lifecycle.ts):
    // services/organism-read/leave.ts, shared with aimeat_organism_leave.
    const result = await leaveOrganismAs({ storage, config }, id, { owner: ghii });
    if (!result.ok) {
      res.status(result.status).json(error(config.nodeId, result.code, result.message));
      return;
    }
    res.json(success(config.nodeId, { left: true }));
  });
}
