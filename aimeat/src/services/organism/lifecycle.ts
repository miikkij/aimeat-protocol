/**
 * @file src/services/organism/lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism lifecycle WRITES (create, update, join, leave) as one implementation
 *   for every surface. Until the August 2026 MCP audit these existed twice: once in
 *   src/routes/organisms/crud.ts (POST /v1/organisms, PUT /v1/organisms/:id, POST /:id/join,
 *   POST /:id/leave) and once in src/mcp/organisms.ts (aimeat_organism_create / _update / _join /
 *   _leave), each assembling its own record and calling storage directly.
 *
 *   What the second copy cost, measured on the code that was deleted: an organism created over MCP
 *   wrote no structure snapshot and never reached the public landing feed; a join request made over
 *   MCP notified nobody, so it sat in a list until an admin happened to look; neither MCP write
 *   emitted `organisms` on the change bus, so open SPA tabs kept showing the old roster; and the two
 *   copies stamped the discussion board with different owners. Four side effects, one capability,
 *   and every one of them was invisible from the surface that had them.
 *
 *   The split: this file owns validation, the record shape, id and timestamp generation and the side
 *   effects. Each surface keeps its own gate (who may call) and its own rendering: HTTP renders the
 *   envelope, MCP renders text. A refusal is therefore RETURNED here, never written to a response.
 * @structure
 *   - OrganismRefusal + refuse() — the returned refusal both surfaces render themselves
 *   - createOrganismRecord() — board + organism + creator membership, feed and timeline side effects
 *   - updateOrganismRecord() — validated field updates + the README memory key
 *   - joinOrganism() — direct join or join request, with the approver notifications
 *   - leaveOrganism() — membership removal + roster/admin sync + the departed member's agents and
 *     workspace roles (revokeDepartedMemberAccess)
 *   - releaseOrganismLinks() — before a delete: detach the organism's MCP servers, unlink its SSO
 *     connections
 *   - deleteOrganismRecords() — the organism with every record that belongs to it
 * @usage
 *   const r = await createOrganismRecord({ storage, config }, ownerName, { name, visibility });
 *   if (!r.ok) { res.status(r.status).json(error(config.nodeId, r.code, r.message)); return; }
 * @version-history
 *   2026-12-30 — Creating an organism refuses a max_members the update refuses, in the same words
 *     (memberLimitInput, organism-seat/member-limit.ts; security review portion 98).
 *   2026-12-29 — A deleted organism, and a member who leaves, end the follows there (services/workspace-follow/store.ts).
 *   2026-12-28 — An outsider does not join an open organism without an invitation, EXTERNAL_ACCOUNT (Core FED-57).
 *   2026-12-28 — A shape's level stays private where the node's organism default is private, and a create
 *     or a raise to `listed` asks the publish gate as `public` does (security review portion 87).
 *   2026-12-26 — A location has a size: each place name at most a name's length and the whole at most 1000
 *     characters, for a new or grown value (security review portion 78).
 *   2026-12-26 — A create, an update and a delete refresh the directory (services/catalogue/directory.ts), and a
 *     location's city, area and country are text (security review portion 63, F-b578c66600, F-32d4d91399).
 *   2026-12-26 — An organism has at most 50 interests, on create and update (security review U8, F-882020c832);
 *     a longer stored list may come back when it does not grow, and an import keeps it (`restoredInterests`).
 *   2026-12-25 — An organism with its board and its creator's seat, and a join, are stored only while the
 *     person's account stands (security review portion 58, C1).
 *   2026-12-24 — A deleted team takes with it which apps it used (services/team-record/tools-store.ts).
 *   2026-12-24 — A deleted team takes with it what its members' AIs proposed to it and when each member
 *     was written to (services/team-record/proposals-store.ts, start-store.ts). The unit it belonged to and the teams in it
 *     are told apart from it (services/team/unit-links.ts).
 *   2026-12-23 — An open join is seated by seatMember in the member-list order, so two joins at once cannot
 *     take the last place together (security review portion 37, change-prover).
 *   2026-12-23 — Deleting an organism removes its customer due diligence settings (security review portion 44, C13).
 *   2026-12-16 — An outsider's account makes no organism, EXTERNAL_ACCOUNT (federation phase D.1).
 *   2026-12-14 — Joining an open organism and leaving one change its member list by that one name, as
 *     the list is now (storage addOrganismMemberName, removeOrganismMemberName), so a member change
 *     made at the same moment is not lost.
 *   2026-12-12 — A member list raised to anyone asks what the organism's own level asks, on create as
 *     on update: the label's cap (409 LABEL_CAPS_AUDIENCE) and the publish gate. Held back, the list
 *     keeps its level and the request asks for it, with the organism's own request when both are held
 *     (rosterRaise, fileOrganismAsks; unit review 2026-12-10, F-2e3968a51c, F-dd805dccdc).
 *   2026-12-08 — An organism's apps: a leaver's bound apps go into custody 'organism', and a delete
 *     unbinds every bound app first (services/app/organism-binding/hooks.ts; app space phase 3b).
 *   2026-12-05 — deleteOrganismRecords removes what the organism holds under its own namespace beside
 *     its memory: the workspace role grants and the files it took over.
 *   2026-12-05 — leaveOrganism gives the organism what the leaver wrote into its workspaces, before
 *     the membership goes (services/workspace/place-held.ts).
 *   2026-12-05 — deleteOrganismRecords removes the installed workflows of the organism's workspaces, their
 *     index entries and the members' consents to them (services/workflow-team/team-teardown.ts); given the node's
 *     settings, it also outdates the members' requests to allow a step that still wait.
 *   2026-12-03 — updateOrganismRecord takes agentPolicy, the organism's AI rules, set before the first
 *     write; an agent's change that waits for a person refuses the whole update with its details
 *     (services/place/agent-policy-set.ts).
 *   2026-11-29 — updateOrganismRecord takes joinApps (services/organism/operations/app-join.ts joinAppsUpdate).
 *     joinOrganism takes the app a join came through: a request names it, and the joiner's and the
 *     creator's feeds say it.
 *   2026-11-13 — deleteOrganismRecords: the delete sequence of DELETE /v1/organisms/:id, moved from
 *     routes/organisms/crud.ts. Its storage delete is ordered against the classification audit's
 *     writes, so an audit row that is being written during the delete does not outlive the organism.
 *   2026-11-12 — joinOrganism asks membershipRefusal and files through fileJoinRequest
 *     (services/organism-join-requests/requests.ts): one open request per person, and a wait after a declined
 *     one. updateOrganismRecord takes accessRequests ('on' | 'off').
 *   2026-11-11 — releaseOrganismLinks unlinks the SSO connections with one scoped update
 *     (storage.unlinkSsoConnectionsOfOrganism) and no longer reads every connection of the node.
 *   2026-11-11 — releaseOrganismLinks: an organism delete detaches the organism's own remote MCP
 *     servers with their personal sign-ins and unlinks the SSO connections that joined people to it.
 *   2026-10-18 — Create and update refuse a visibility wider than the organism's label allows with
 *     409 LABEL_CAPS_AUDIENCE, before the publish gate (plan doc-mvdipuyqraas, L3.5).
 *   2026-10-18 — A created or renamed organism's name and description meet the detection rules
 *     written for organisms (classifyContainerAfterWrite; plan doc-mvdipuyqraas, L1.6).
 *   2026-10-18 — The organism's board is at `organism:<id>` for a listed or private organism (was
 *     'shared' with an empty roster, which refused the members), and update moves it with the
 *     organism's visibility (services/organism-board.ts; plan doc-mvcn6c7e4e5q, V3.5).
 *   2026-10-18 — A create that names no visibility, from no shape that names one, takes
 *     visibility.organism_default (code default public; plan doc-mvcn6c7e4e5q, V5.4), before the gate.
 *   2026-10-18 — Create and update take `publishGate`, the door's caller (plan doc-mvcn6c7e4e5q, V4):
 *     making an organism public (a create's default included) by an agent without publish:public, or
 *     an app grant when the gate covers apps, makes it private (create) or keeps its level (update),
 *     and the answer carries `publishRequest`, the request the owner approves.
 *   2026-10-15 — The organism_joined, organism_member_joined and organism_left account events are stored under the full identity (accountGhii), which the account feed reads by (feature-list audit #44).
 *   2026-10-15 — createOrganismRecord with a shape answers `workspacesNotCreated` beside `workspaces`:
 *     each workspace of the shape that failed, with its reason (feature-list audit #56).
 *   2026-10-12 — leaveOrganism() takes the leaver's agents off the organism and their workspace roles
 *     away (revokeDepartedMemberAccess), so aimeat_organism_leave does what POST /:id/leave did
 *     (wish-data-ownership-code-defects-leave-over-mcp-keeps-access-app-).
 *   2026-10-02 — resolveShape() answers { shape, error }; the refusal reads `error`.
 *   2026-10-01 — createOrganismRecord takes a starting `shape` (data/organism-shapes.ts) and its
 *     `lang`: the shape's type, policy and visibility unless given, and its workspaces afterwards
 *     (services/organism-shape-apply.ts). An unknown shape is refused before anything is written.
 *   2026-09-28 — updateOrganismRecord takes agentAccess; widening it back to "all" needs the person in person.
 *   v1.1.1 — 2026-09-26 — The joiner's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-08-29 — The type is free text (1 to 40 characters, trimmed) on create and update; the
 *     five names that used to be the whole list are presets the settings offer with a translation.
 *   v1.0.0 — 2026-08-11 — Initial: extracted from routes/organisms/crud.ts + mcp/organisms.ts
 *     (August 2026 MCP audit step 8). Collapses four differences between the copies: the board owner
 *     (now always the creator's GHII), the join-request notifications and the change-bus emits (were
 *     REST-only), the timeline + public-feed side effects of create (were REST-only), and update's
 *     enum handling (REST stored anything, MCP dropped invalid values silently; both now refuse).
 */
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord, JoinRequestRecord } from '../../storage/interface.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { emitChange } from '../event-bus.js';
import { notifyDirectoryChange } from '../catalogue/directory.js';
import { recordPublicActivity } from '../activity/public-activity.js';
import { recordAccountEvent } from '../account/events.js';
import { accountsNow } from '../account/late-write.js';
import { updateOrganismStructure } from '../structure/snapshot.js';
import { shapeVisibility } from '../../data/organism-shapes.js';
import { resolveShape, applyOrganismShape, type ShapedWorkspace, type ShapedWorkspaceFailure } from './operations/shape-apply.js';
import { getOrganismReadme, setOrganismReadme } from './operations/readme.js';
import { MEMBER_VISIBILITY_VALUES, memberVisibilityOf } from './operations/privacy.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { isOrganismOwner } from '../place/owners.js';
import { inMemberListOrder } from '../organism-record/member-list-lock.js';
import { seatMember } from '../organism-seat/seat-member.js';
import { AGENT_ACCESS_VALUES, agentAccessOf, type AgentAccess } from '../place/agent-access.js';
import { ACCESS_REQUESTS_VALUES, membershipRefusal, fileJoinRequest, type AccessRequests } from '../organism-join-requests/requests.js';
import { revokeDepartedMemberAccess } from '../invitations.js';
import { placeKeepsDepartedContent } from '../workspace/place-held.js';
import { organismNamespace } from '../place/own-namespace.js';
import { joinAppsUpdate } from './operations/app-join.js';
import { parseAgentPolicyInput, setOrganismAgentPolicy } from '../place/agent-policy-set.js';
import type { JoinRequestVia } from '../../storage/types/organisms-federation.js';
import { isRaiseToShown } from '../publishing/publish-gate.js';
import { publishAskOf, type PublishAsk } from '../publish-requests/ask.js';
import { fileAskForDoor, type DoorAsk, type PublishGateInput } from '../publish-requests/door.js';
import { organismVisibilityDefault } from '../content-defaults.js';
import { organismBoardVisibility, followOrganismVisibility } from './internal/board.js';
import { classifyContainerAfterWrite } from '../classification/classify-on-write.js';
import { organismTarget } from '../classification/containers.js';
import { audienceCapOf, audienceOfOrganism, capByOf, capRefusalOf } from '../classification/audience-cap.js';
import { detachMcpServer } from '../mcp-client/registry-settings.js';
import { removeWithClassificationAudit } from '../classification/audit.js';
import { purgeExceptions } from '../classification/exceptions.js';
import { removeComplianceDocs } from '../compliance-record/docs.js';
import { deleteKycSettings } from '../kyc/store.js';
import { dropWorkspaceWorkflows } from '../workflow-team/team-teardown.js';
import { forgetTeamProposals } from '../team-record/proposals-store.js';
import { forgetTeamStart } from '../team-record/start-store.js';
import { readTeamRecord } from '../team-record/record.js';
import { forgetTeamLinks } from '../team-record/forget-links.js';
import { forgetHandovers } from '../team-record/forget-handovers.js';
import { forgetTeamTools } from '../team-record/tools-store.js';
import { forgetAiPermission } from '../ai-permission-record/record.js';
import { dropFollowsOfMember, dropFollowsUnder } from '../workspace-follow/store.js';
import { onResponsibleDeparted, releaseAppsOfOrganism } from '../app/organism-binding/hooks.js';
import { isExternalAccount } from '../account/external.js';
import { MEMBER_LIMIT_DEFAULT, MEMBER_LIMIT_REFUSAL, memberLimitInput } from '../organism-seat/member-limit.js';

export interface OrganismDeps {
  storage: Storage;
  config: AimeatConfig;
}

/** A refusal the caller renders in its own shape: HTTP maps status + code, MCP prints the message. */
export interface OrganismRefusal {
  ok: false;
  status: number;
  code: string;
  message: string;
  /** Set when an agent's change waits for a person: the approval and where it is decided. */
  details?: Record<string, unknown>;
}

function refuse(status: number, code: string, message: string): OrganismRefusal {
  return { ok: false, status, code, message };
}

/**
 * The full identity (GHII) of an account name as membership rows key it. The account feed is read
 * by the owner's GHII (routes/account-events.ts), so an event stored under the bare name never shows.
 * A visitor from another node is already named by its home GHII and is returned whole.
 */
function accountGhii(account: string, nodeId: string): string {
  return account.includes('@') ? account : `${account}@${nodeId}`;
}

// The five presets the settings offer; a type is free text since 2026-08-29, and these only name
// the choices that come with a translation.
const ORGANISM_TYPES: OrganismRecord['type'][] = ['community', 'team', 'club', 'cooperative', 'project'];
const ORGANISM_TYPE_MAX = 40;
/** The most interests an organism has. Every organism list reads them, for everybody who may see it. */
export const ORGANISM_INTERESTS_MAX = 50;
/** The most interests an import brings back: far over what any organism has, and still a bound on what one bundle stores. */
export const RESTORED_INTERESTS_MAX = 1000;
/**
 * Why a list of interests is not stored, or null. Both surfaces and the create and the update ask here.
 * The limits are for a new or a grown list: `stored` is the one the organism has.
 */
function interestsRefusal(list: unknown, stored: readonly string[] = []): OrganismRefusal | null {
  if (!Array.isArray(list) || list.some(i => typeof i !== 'string')) return refuse(400, 'INVALID_INPUT', 'interests must be an array of strings');
  if (list.length > Math.max(ORGANISM_INTERESTS_MAX, stored.length) || list.some(i => i.length > INPUT_LIMITS.name && !stored.includes(i))) {
    return refuse(400, 'INVALID_INPUT', `interests takes at most ${ORGANISM_INTERESTS_MAX} words of at most ${INPUT_LIMITS.name} characters each. Keep the ones that describe the organism best.`);
  }
  return null;
}
const JOIN_POLICIES: OrganismRecord['joinPolicy'][] = ['open', 'approval_required', 'invite_only'];
const VISIBILITIES: OrganismRecord['visibility'][] = ['public', 'listed', 'private'];

/** Accept a known enum value, fall back to the default for anything else (creation is tolerant: both
 *  copies defaulted rather than refused, and a tool that fails on a typo is worse than one that
 *  creates a community). Update is strict; see updateOrganismRecord. */
function pickEnum<T extends string>(allowed: T[], value: unknown, fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

const PLACE_FIELDS = ['city', 'area', 'country'] as const;
/** The most characters of JSON a location takes: three place names, the coordinates and room for a field more. Every organism list sends it. */
export const ORGANISM_PLACE_MAX = 1000;
/**
 * The refusal of a location whose city, area or country is given and is not text, or that is too long;
 * null when it may be stored. The limits are for a new or a grown value: `stored` is the one the organism has.
 */
function placeRefusal(location: unknown, stored?: OrganismRecord['location']): OrganismRefusal | null {
  if (typeof location !== 'object' || location === null) return null;
  const place = location as Record<string, unknown>;
  const wrong = PLACE_FIELDS.find(f => place[f] !== undefined && place[f] !== null && typeof place[f] !== 'string');
  if (wrong) return refuse(400, 'INVALID_INPUT', `location.${wrong} must be a string`);
  const had = (stored ?? {}) as Record<string, unknown>;
  const length = (v: unknown): number => (typeof v === 'string' ? v.length : 0);
  const long = PLACE_FIELDS.find(f => length(place[f]) > Math.max(INPUT_LIMITS.name, length(had[f])));
  if (long) return refuse(400, 'INVALID_INPUT', `location.${long} takes at most ${INPUT_LIMITS.name} characters.`);
  if (JSON.stringify(place).length > Math.max(ORGANISM_PLACE_MAX, JSON.stringify(had).length)) {
    return refuse(400, 'INVALID_INPUT', `location takes at most ${ORGANISM_PLACE_MAX} characters in all. Give the city, the area, the country and the coordinates, and put the rest in the description.`);
  }
  return null;
}

export interface CreateOrganismInput {
  name?: unknown;
  description?: unknown;
  type?: unknown;
  location?: unknown;
  interests?: unknown;
  /** The interests are an exported organism's (services/organism-transfer/import.ts), which read and bounded them. Never from a request. */
  restoredInterests?: boolean;
  joinPolicy?: unknown;
  maxMembers?: unknown;
  visibility?: unknown;
  memberVisibility?: unknown;
  /** A starting shape (data/organism-shapes.ts): its type, policy and workspaces, unless given. */
  shape?: unknown;
  /** The language a shape's workspace names and readme are written in: en, fi or es. */
  lang?: unknown;
  /** The door's caller: a public organism by one the node asks the owner about is made private. */
  publishGate?: PublishGateInput;
}

/** May this caller show the organism to anyone (`public` or `listed`), asked before the first write (services/publishing/publish-gate.ts). */
function organismPublishAsk(
  deps: OrganismDeps, gate: PublishGateInput | undefined, from: string | undefined, to: string | undefined,
): Extract<PublishAsk, { kind: 'ask' | 'refused' }> | null {
  if (!gate || !isRaiseToShown(from, to)) return null;
  const ask = publishAskOf(deps, gate.caller, gate.app);
  return ask.kind === 'allowed' ? null : ask;
}

/**
 * The organism's label caps its own level (plan doc-mvdipuyqraas, L3.5): null, or the 409 to answer.
 * Asked at the doors (a `gate`), before the publish gate and before the first write.
 */
async function organismCapRefusal(
  deps: OrganismDeps, gate: PublishGateInput | undefined, id: string, from: string | undefined, to: string | undefined,
): Promise<OrganismRefusal | null> {
  if (!gate) return null;
  return capRefusalOf(await audienceCapOf(deps, organismTarget(id), audienceOfOrganism(to), {
    from: from === undefined ? null : audienceOfOrganism(from), by: capByOf(gate.caller), where: 'organism visibility',
  }));
}

/** File the request to raise the organism to `to`, once it exists at `from` (plan doc-mvcn6c7e4e5q, V4). */
async function fileOrganismAsk(
  deps: OrganismDeps, gate: PublishGateInput, ask: Extract<PublishAsk, { kind: 'ask' }>, id: string,
  { from, to }: { from: string; to: 'public' | 'listed' }, withRoster: boolean,
): Promise<DoorAsk> {
  const current = await deps.storage.getOrganism(id);
  if (!current) return {};
  // `listed` is the organism in the directory anyone reads, so that is what the request says.
  const what = to === 'listed' ? `the directory entry of the organism ${current.name}` : `the organism ${current.name}`;
  return fileAskForDoor(deps, gate, ask.requester, {
    kind: 'organism',
    // updatedAt is the organism's version: an approval of an organism edited since is outdated.
    // `member_list` asks for the member list shown to anyone too, approved with the same press.
    target: { organism_id: id, updated_at: current.updatedAt, ...(withRoster ? { member_list: 'public' } : {}) },
    title: withRoster ? `${what} and its member list` : what, name: current.name,
    change: { field: 'visibility', from, to },
  }, from);
}

/**
 * A member list raised to anyone (unit review 2026-12-10, F-2e3968a51c, F-dd805dccdc). The node counts
 * it as the organism shown to anyone, so the organism's label caps it and the publish gate asks about
 * it before the first write. Null when nothing is raised or the caller may raise it alone; the ask
 * when the list is to be held back; or the refusal to answer.
 */
async function rosterRaise(
  deps: OrganismDeps, gate: PublishGateInput | undefined, id: string,
  from: OrganismRecord['memberVisibility'], to: OrganismRecord['memberVisibility'],
): Promise<OrganismRefusal | { ok: true; ask: Extract<PublishAsk, { kind: 'ask' }> } | null> {
  if (to !== 'public' || from === 'public') return null;
  const capped = await organismCapRefusal(deps, gate, id, undefined, 'public');
  if (capped) return capped;
  const ask = organismPublishAsk(deps, gate, from ?? DEFAULT_ROSTER, 'public');
  if (!ask) return null;
  if (ask.kind === 'refused') return refuse(ask.status, ask.code, ask.message);
  return { ok: true, ask };
}

/** The member list's level when none is set (privacy.ts memberVisibilityOf). */
const DEFAULT_ROSTER = 'authenticated';

/**
 * File what a create or an update held back: the organism raised to the level that was asked (with its
 * member list, when that was held too) as one request, or the member list alone. A request for the
 * member list alone binds the list's level, not the organism's version, so another edit does not
 * outdate it.
 */
async function fileOrganismAsks(
  deps: OrganismDeps, gate: PublishGateInput | undefined, ask: Extract<PublishAsk, { kind: 'ask' | 'refused' }> | null,
  roster: { ok: true; ask: Extract<PublishAsk, { kind: 'ask' }> } | null, id: string,
  level: { from: string; asked: unknown }, rosterFrom: string,
): Promise<DoorAsk> {
  if (!gate) return {};
  if (ask?.kind === 'ask') return fileOrganismAsk(deps, gate, ask, id, { from: level.from, to: level.asked === 'listed' ? 'listed' : 'public' }, !!roster);
  if (!roster) return {};
  const current = await deps.storage.getOrganism(id);
  if (!current) return {};
  return fileAskForDoor(deps, gate, roster.ask.requester, {
    kind: 'organism',
    target: { organism_id: id, member_list: 'public' },
    title: `the member list of the organism ${current.name}`, name: current.name,
    change: { field: 'member_visibility', from: rosterFrom, to: 'public' },
  }, rosterFrom);
}

/**
 * Create an organism: its discussion board, the record itself and the creator's membership row.
 * `creatorOwner` is the BARE owner name. Membership rows, members[], admins[] and creatorGhii are
 * all keyed that way, and comparing a full GHII against them finds nothing.
 */
export async function createOrganismRecord(
  deps: OrganismDeps,
  creatorOwner: string,
  input: CreateOrganismInput,
): Promise<OrganismRefusal | ({ ok: true; organism: OrganismRecord; workspaces?: ShapedWorkspace[]; workspacesNotCreated?: ShapedWorkspaceFailure[] } & DoorAsk)> {
  const { storage, config } = deps;

  const account = await accountsNow(storage, creatorOwner);
  // An outsider works in the organisms they were invited to and makes none of their own (federation
  // phase D.1, account/external.ts).
  if (await isExternalAccount(storage, creatorOwner)) {
    return refuse(403, 'EXTERNAL_ACCOUNT', 'An outsider\'s account works in the organisms it was invited to and makes no organism of its own.');
  }

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length < 2) return refuse(400, 'INVALID_INPUT', 'Name is required (min 2 characters)');
  // Refuse an unknown shape before anything is written.
  const { shape, error: shapeError } = resolveShape(input.shape);
  if (shapeError) return refuse(400, 'INVALID_INPUT', shapeError);
  const badPlace = placeRefusal(input.location);
  if (badPlace) return badPlace;
  // Anything but a list has always meant no interests here; a list is held to its limits.
  const interestsRefused = Array.isArray(input.interests) && !input.restoredInterests ? interestsRefusal(input.interests) : null;
  if (interestsRefused) return interestsRefused;
  const maxMembers = input.maxMembers == null || input.maxMembers === '' ? MEMBER_LIMIT_DEFAULT : memberLimitInput(input.maxMembers);
  if (maxMembers === null) return refuse(400, 'INVALID_INPUT', MEMBER_LIMIT_REFUSAL);

  const description = typeof input.description === 'string' ? input.description : '';
  // The type is the owner's own word (the presets are suggestions the UI translates); empty means
  // the shape's type, or the first preset, and anything longer than a label is cut to one.
  const type = typeof input.type === 'string' && input.type.trim() ? input.type.trim().slice(0, ORGANISM_TYPE_MAX) : (shape?.type ?? 'community');
  const joinPolicy = pickEnum(JOIN_POLICIES, input.joinPolicy, shape?.joinPolicy ?? 'open');
  // No visibility named: the shape's level, held to a node default of private, or the node's starting
  // level (plan V5.4).
  const nodeDefault = organismVisibilityDefault(config);
  const wanted = pickEnum(VISIBILITIES, input.visibility, shape ? shapeVisibility(shape, nodeDefault) : nodeDefault);
  // The publish gate (plan doc-mvcn6c7e4e5q, V4): the default may be public, so a create that names no
  // visibility asks too. Asked by a caller the node asks the owner about, the organism and its board
  // are made private, and the request is filed once the organism exists.
  const id = uuidv4();
  // A new organism carries the default label, whose cap holds its level (plan doc-mvdipuyqraas, L3.5).
  const capped = await organismCapRefusal(deps, input.publishGate, id, undefined, wanted);
  if (capped) return capped;
  const ask = organismPublishAsk(deps, input.publishGate, undefined, wanted);
  if (ask?.kind === 'refused') return refuse(ask.status, ask.code, ask.message);
  const visibility = ask ? 'private' : wanted;
  // Roster privacy tier; unset = 'authenticated' (see services/organism/operations/privacy.ts).
  let memberVisibility = MEMBER_VISIBILITY_VALUES.includes(input.memberVisibility as OrganismRecord['memberVisibility'] & string)
    ? (input.memberVisibility as OrganismRecord['memberVisibility'])
    : undefined;
  // A member list shown to anyone is the organism shown to anyone: the same cap and the same gate as
  // the update asks (unit review 2026-12-10, F-2e3968a51c, F-dd805dccdc). Held back, the list starts
  // at the default level and the request asks for it.
  const roster = await rosterRaise(deps, input.publishGate, id, undefined, memberVisibility);
  if (roster && !roster.ok) return roster;
  if (roster) memberVisibility = undefined;

  const now = new Date().toISOString();
  const boardId = `org-${id}`;

  // The board belongs to the organism's CREATOR, not to whichever principal made the call.
  // routes/boards.ts compares board.ownerGaii by equality for update and delete, so a board stamped
  // with an agent GAII locks the human creator out of the board of their own organism.
  const organism = await account.write(async () => {
    await storage.createBoard({
      id: boardId,
      name: `${name} — Discussion`,
      description: `Discussion board for ${name}`,
      // A listed or private organism's board is read by its active members (services/organism/internal/board.ts).
      visibility: organismBoardVisibility(id, visibility),
      ownerGaii: `${creatorOwner}@${config.nodeId}`,
      allowedGaiis: [],
      createdAt: now,
    });

    const made = await storage.createOrganism({
      id,
      name,
      description,
      type,
      location: (input.location && typeof input.location === 'object' ? input.location : {}) as OrganismRecord['location'],
      interests: Array.isArray(input.interests) ? (input.interests as string[]) : [],
      // creatorGhii is the deprecated mirror of owners[0]; createdBy is the fact that never moves.
      creatorGhii: creatorOwner,
      createdBy: creatorOwner,
      owners: [creatorOwner],
      admins: [creatorOwner],
      members: [creatorOwner],
      agentGaiis: [],
      boardId,
      joinPolicy,
      maxMembers,
      visibility,
      memberVisibility,
      moderationConfig: {
        flagsEnabled: true,
        autoHideThreshold: 3,
        appealsEnabled: true,
      },
      memoryNamespace: `organism.${id}`,
      createdAt: now,
      updatedAt: now,
    });

    await storage.createMembership({
      id: uuidv4(),
      organismId: id,
      ghii: creatorOwner,
      role: 'creator',
      status: 'active',
      joinedAt: now,
    });
    return made;
  });

  emitChange('organisms');
  notifyDirectoryChange();
  // Timeline and landing feed are best-effort: the organism exists either way, and neither is worth
  // failing the call for. Both used to hang off the REST route alone.
  void updateOrganismStructure(storage, config, id, { event: 'organism created', actor: creatorOwner })
    .catch(err => { logger.warn('createOrganismRecord: timeline is best-effort', { error: String(err) }); });
  // Only public organisms are discoverable, so only they announce.
  if (visibility === 'public') {
    void recordPublicActivity(storage, config, {
      category: 'organisms',
      actor: creatorOwner,
      summary: `Organism "${name}" created`,
      detail: description,
      link: `/v1/organisms/${id}`,
    }).catch(err => { logger.warn('createOrganismRecord: feed is best-effort', { error: String(err) }); });
  }

  let shaped: { workspaces: ShapedWorkspace[]; workspacesNotCreated: ShapedWorkspaceFailure[] } | null = null;
  if (shape) {
    const lang = typeof input.lang === 'string' ? input.lang.slice(0, 2) : 'en';
    const { made, notCreated } = await applyOrganismShape(deps, id, creatorOwner, shape, lang);
    if (made.length) emitChange('organisms');
    shaped = { workspaces: made, workspacesNotCreated: notCreated };
  }
  const asked = await fileOrganismAsks(deps, input.publishGate, ask, roster, id, { from: visibility, asked: wanted }, DEFAULT_ROSTER);
  // The detection rules written for organisms read its name and description (off the request path).
  classifyContainerAfterWrite(deps, organismTarget(id), organism.name, organism.description);
  return { ok: true, organism, ...(shaped ?? {}), ...asked };
}

export interface UpdateOrganismInput {
  name?: unknown;
  description?: unknown;
  type?: unknown;
  location?: unknown;
  interests?: unknown;
  joinPolicy?: unknown;
  maxMembers?: unknown;
  visibility?: unknown;
  memberVisibility?: unknown;
  agentAccess?: unknown;
  /** 'on' | 'off': whether a person an app or page of this organism refused may ask for access. */
  accessRequests?: unknown;
  /** The apps that may bring their signed-in person in, each "owner/filename" (services/organism/operations/app-join.ts). */
  joinApps?: unknown;
  readme?: unknown;
  /** The organism's AI rules, `{ level, always_ask, rules }` (services/place/agent-policy-set.ts). */
  agentPolicy?: unknown;
  /** The caller is the person in person (isOwnerPrincipal), not an agent: needed to widen agentAccess. */
  callerIsPerson?: boolean;
  /** The door's caller: making the organism public by one the node asks the owner about keeps its level. */
  publishGate?: PublishGateInput;
}

/**
 * Apply an update to an existing organism, plus the free-form README (a markdown body stored as the
 * creator-owned memory key `organism.{id}.meta.readme`, not a record column).
 *
 * Update is STRICT where create is tolerant: a create with a mistyped visibility still produces a
 * usable organism, but an update that silently ignores the field leaves the caller believing a
 * change happened. Anything present and unrecognised is refused.
 */
export async function updateOrganismRecord(
  deps: OrganismDeps,
  organism: OrganismRecord,
  input: UpdateOrganismInput,
): Promise<OrganismRefusal | ({ ok: true; organism: OrganismRecord; readme: string; readmeSet: boolean; agentPolicy?: Record<string, unknown> } & DoorAsk)> {
  const { storage, config } = deps;
  const updates: Partial<OrganismRecord> = { updatedAt: new Date().toISOString() };

  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.trim().length < 2) {
      return refuse(400, 'INVALID_INPUT', 'Name must be a string of at least 2 characters');
    }
    updates.name = input.name.trim();
  }
  if (input.description !== undefined) {
    if (typeof input.description !== 'string') return refuse(400, 'INVALID_INPUT', 'description must be a string');
    updates.description = input.description;
  }
  if (input.type !== undefined) {
    const type = typeof input.type === 'string' ? input.type.trim() : '';
    if (!type || type.length > ORGANISM_TYPE_MAX) {
      return refuse(400, 'INVALID_INPUT', `type must be a word of 1 to ${ORGANISM_TYPE_MAX} characters (the presets are ${ORGANISM_TYPES.join(', ')})`);
    }
    updates.type = type;
  }
  if (input.location !== undefined) {
    if (typeof input.location !== 'object' || input.location === null || Array.isArray(input.location)) {
      return refuse(400, 'INVALID_INPUT', 'location must be an object');
    }
    const badPlace = placeRefusal(input.location, organism.location);
    if (badPlace) return badPlace;
    updates.location = input.location as OrganismRecord['location'];
  }
  if (input.interests !== undefined) {
    const refused = interestsRefusal(input.interests, organism.interests);
    if (refused) return refused;
    updates.interests = input.interests as string[];
  }
  if (input.joinPolicy !== undefined) {
    if (!JOIN_POLICIES.includes(input.joinPolicy as OrganismRecord['joinPolicy'])) {
      return refuse(400, 'INVALID_INPUT', `join_policy must be one of: ${JOIN_POLICIES.join(', ')}`);
    }
    updates.joinPolicy = input.joinPolicy as OrganismRecord['joinPolicy'];
  }
  if (input.visibility !== undefined) {
    if (!VISIBILITIES.includes(input.visibility as OrganismRecord['visibility'])) {
      return refuse(400, 'INVALID_INPUT', `visibility must be one of: ${VISIBILITIES.join(', ')}`);
    }
    updates.visibility = input.visibility as OrganismRecord['visibility'];
  }
  if (input.memberVisibility !== undefined) {
    if (!MEMBER_VISIBILITY_VALUES.includes(input.memberVisibility as OrganismRecord['memberVisibility'] & string)) {
      return refuse(400, 'INVALID_INPUT', `member_visibility must be one of: ${MEMBER_VISIBILITY_VALUES.join(', ')}`);
    }
    updates.memberVisibility = input.memberVisibility as OrganismRecord['memberVisibility'];
  }
  if (input.agentAccess !== undefined) {
    if (!AGENT_ACCESS_VALUES.includes(input.agentAccess as AgentAccess)) {
      return refuse(400, 'INVALID_INPUT', `agent_access must be one of: ${AGENT_ACCESS_VALUES.join(', ')}`);
    }
    // Narrowing is open to any manager, an agent included. Widening lets every member's agent in, so
    // an agent that is kept out could otherwise let itself back in: only the person does it.
    if (input.agentAccess === 'all' && agentAccessOf(organism) === 'listed' && !input.callerIsPerson) {
      return refuse(403, 'ACCESS_DENIED', 'Only the owner, signed in, can let every member\'s agent into this organism again. An agent can only narrow it. The setting is on the organism\'s Settings page.');
    }
    updates.agentAccess = input.agentAccess as AgentAccess;
  }
  if (input.accessRequests !== undefined) {
    if (!ACCESS_REQUESTS_VALUES.includes(input.accessRequests as AccessRequests)) {
      return refuse(400, 'INVALID_INPUT', `access_requests must be one of: ${ACCESS_REQUESTS_VALUES.join(', ')}`);
    }
    updates.accessRequests = input.accessRequests as AccessRequests;
  }
  if (input.joinApps !== undefined) {
    // Each entry an app the node knows, kept as the node names it: an app ref the organism names is
    // compared with the app a session belongs to, so a misspelt or stale entry must not stand.
    const apps = await joinAppsUpdate(storage, input.joinApps);
    if (!apps.ok) return refuse(apps.status, apps.code, apps.message);
    updates.joinApps = apps.joinApps;
  }
  if (input.maxMembers !== undefined) {
    const limit = memberLimitInput(input.maxMembers);
    if (limit === null) return refuse(400, 'INVALID_INPUT', MEMBER_LIMIT_REFUSAL);
    updates.maxMembers = limit;
  }
  if (input.readme !== undefined && typeof input.readme !== 'string') {
    return refuse(400, 'INVALID_INPUT', 'readme must be a string');
  }
  // The organism's AI rules, before the first write: an agent's change that waits for a person
  // (services/place/agent-policy-set.ts) refuses the whole update, so nothing half-applies.
  let agentPolicy: Record<string, unknown> | undefined;
  if (input.agentPolicy !== undefined) {
    const parsed = parseAgentPolicyInput(input.agentPolicy);
    if (!parsed.ok) return refuse(400, 'INVALID_INPUT', parsed.message);
    const who = input.publishGate?.caller;
    if (!who) return refuse(400, 'INVALID_INPUT', 'agent_policy needs the caller of the update.');
    const set = await setOrganismAgentPolicy(deps, organism.id, { principal: who.principal, roles: [...who.roles], owner: who.owner }, parsed.input);
    if (!set.ok) return { ok: false, status: set.status, code: set.code, message: set.message, ...(set.details ? { details: set.details } : {}) };
    agentPolicy = set.policy;
  }
  // The publish gate (plan doc-mvcn6c7e4e5q, V4), before the first write: asked by a caller the node
  // asks the owner about, the rest of the change applies and the organism keeps the level it had.
  // The organism's label caps its level (plan doc-mvdipuyqraas, L3.5), before the publish gate.
  if (updates.visibility !== undefined) {
    const capped = await organismCapRefusal(deps, input.publishGate, organism.id, organism.visibility, updates.visibility);
    if (capped) return capped;
  }
  // A member list shown to anyone is the organism shown to anyone, as the exposure report counts it:
  // its label's cap and the publish gate, as for the organism's own level (F-2e3968a51c).
  const roster = await rosterRaise(deps, input.publishGate, organism.id, organism.memberVisibility, updates.memberVisibility);
  if (roster && !roster.ok) return roster;
  const ask = organismPublishAsk(deps, input.publishGate, organism.visibility, updates.visibility);
  if (ask?.kind === 'refused') return refuse(ask.status, ask.code, ask.message);
  if (ask) delete updates.visibility;
  if (roster) delete updates.memberVisibility;

  // The README stays owned by the organism's creator so it does not fork into a second copy under
  // whichever admin edited it last.
  const readmeSet = typeof input.readme === 'string';
  if (readmeSet) await setOrganismReadme(storage, config, organism.id, input.readme as string, organism.creatorGhii);

  const updated = await storage.updateOrganism(organism.id, updates);
  // The organism's board follows a visibility change, unless its keeper set its level by hand.
  await followOrganismVisibility(storage, organism, updates.visibility);
  const readme = await getOrganismReadme(storage, organism.id);
  emitChange('organisms');
  notifyDirectoryChange();
  const asked = await fileOrganismAsks(deps, input.publishGate, ask, roster, organism.id, { from: organism.visibility, asked: input.visibility }, memberVisibilityOf(organism));
  const now = updated ?? { ...organism, ...updates };
  if (updates.name !== undefined || updates.description !== undefined) classifyContainerAfterWrite(deps, organismTarget(organism.id), now.name, now.description);
  return { ok: true, organism: now, readme, readmeSet, ...asked, ...(agentPolicy ? { agentPolicy } : {}) };
}

export type JoinOrganismResult =
  | { ok: true; outcome: 'joined'; membership: OrganismMembershipRecord }
  | { ok: true; outcome: 'pending'; joinRequest: JoinRequestRecord };

/**
 * Join an organism, or ask to. An `open` organism activates the membership immediately; an
 * `approval_required` one records a join request and tells the creator plus every admin, with the
 * approve/reject actions on the notification itself; an `invite_only` one refuses.
 *
 * `joinerOwner` is the bare owner name (the key membership rows use). `via` is the app the join came
 * through (services/organism/operations/app-join.ts): a request names it, and both feeds say it.
 */
export async function joinOrganism(
  deps: OrganismDeps,
  organism: OrganismRecord,
  joinerOwner: string,
  message?: unknown,
  via?: JoinRequestVia,
): Promise<OrganismRefusal | JoinOrganismResult> {
  const { storage, config } = deps;
  const id = organism.id;

  const account = await accountsNow(storage, joinerOwner);
  // Blocked, already a member, already invited, or full: the same answers an access request gets.
  const refused = await membershipRefusal(storage, organism, joinerOwner);
  if (refused) return refused;

  const now = new Date().toISOString();

  if (organism.joinPolicy === 'open') {
    // An outsider is held to the organisms they were invited to (Core FED-57). A request below stays
    // open to them: an owner of the organism decides it, as they decide an invitation.
    if (await isExternalAccount(storage, joinerOwner)) {
      return refuse(403, 'EXTERNAL_ACCOUNT', 'An outsider\'s account works in the organisms it was invited to. Ask an owner of this organism for an invitation.');
    }
    // Seated in the member-list order, where the block, the invitation and the member limit are asked
    // again: two joins at once took the last place together (organism-seat/seat-member.ts).
    const seated = await inMemberListOrder(storage, config, id, async () => {
      const late = await membershipRefusal(storage, organism, joinerOwner);
      if (late) return late;
      const seat = await account.write(() => seatMember(storage, { organismId: id, member: joinerOwner, role: 'member', now }));
      if (seat.ok) return seat;
      return seat.code === 'NOT_FOUND' ? refuse(404, 'NOT_FOUND', 'Organism not found')
        : await membershipRefusal(storage, organism, joinerOwner) ?? refuse(409, 'CAPACITY_FULL', 'Organism has reached maximum members');
    });
    if (!seated.ok) return seated;
    const { membership } = seated;
    emitChange('organisms');
    // Two feeds, because two people had something happen. The joiner joined; the creator gained a
    // member, which is news on THEIR account and would otherwise reach them only if they went and
    // looked at the roster.
    const joinerGhii = accountGhii(joinerOwner, config.nodeId);
    void recordAccountEvent(storage, {
      ownerGhii: joinerGhii, kind: 'organism_joined', actorGaii: joinerGhii,
      subject: id, link: `/v1/organism/${encodeURIComponent(id)}`,
      data: { name: organism.name || id, ...(via ? { app: via.label, app_ref: via.ref } : {}) },
    }, config);
    if (organism.createdBy && organism.createdBy !== joinerOwner) {
      void recordAccountEvent(storage, {
        ownerGhii: accountGhii(organism.createdBy, config.nodeId), kind: 'organism_member_joined', actorGaii: joinerGhii,
        subject: id, link: `/v1/organism/${encodeURIComponent(id)}`,
        data: { name: organism.name || id, who: localAccountName(joinerOwner), ...(via ? { app: via.label, app_ref: via.ref } : {}) },
      }, config);
    }
    return { ok: true, outcome: 'joined', membership };
  }

  if (organism.joinPolicy === 'approval_required') {
    // The record, the one-open-request rule, the wait after a declined request and the approvers'
    // notices are services/organism-join-requests/requests.ts, which an access request files through too.
    const filed = await fileJoinRequest(deps, organism, joinerOwner, { message, ...(via ? { via } : {}) });
    if (!filed.ok) return filed;
    return { ok: true, outcome: 'pending', joinRequest: filed.joinRequest };
  }

  return refuse(403, 'INVITE_ONLY', 'This organism requires an invitation to join');
}

/**
 * Leave an organism: delete the membership row and drop the leaver from members[] (and admins[] when
 * they held it). The creator cannot leave: they delete the organism instead, so an organism is never
 * left without someone who can manage it.
 */
export async function leaveOrganism(
  deps: OrganismDeps,
  organism: OrganismRecord,
  leaverOwner: string,
): Promise<OrganismRefusal | { ok: true }> {
  const { storage, config } = deps;
  const id = organism.id;

  if (isOrganismOwner(organism, leaverOwner)) {
    return refuse(400, 'CREATOR_CANNOT_LEAVE', 'Creator cannot leave. Delete the organism instead.');
  }

  const membership = await storage.getMembership(id, leaverOwner);
  if (!membership || membership.status !== 'active') {
    return refuse(404, 'NOT_MEMBER', 'You are not a member');
  }

  // What the leaver wrote into the organism's workspaces stays the organism's: the rows move to the
  // organism's own namespace while the membership still says who they are here
  // (services/workspace/place-held.ts). Held by the leaver, they went with the account at an erasure.
  await placeKeepsDepartedContent(deps, id, leaverOwner);
  await storage.deleteMembership(membership.id);

  // The leaver's name off the lists as they are now, never the lists read before: written from the
  // organism the caller read, a member who joined meanwhile was dropped (organism.repository.ts).
  await storage.removeOrganismMemberName(id, leaverOwner);
  // Two grants outlive the membership row and both behave like membership: the leaver's agents stay
  // listed on the organism, where every membership gate reads them as members in their own right,
  // and the workspace-role consents granted to the leaver are owned by each workspace's creator.
  // Someone who walked out keeps neither, whichever surface they left through. This call stood in the
  // REST leave route only, so aimeat_organism_leave left both behind.
  await revokeDepartedMemberAccess(storage, config, { organism, departing: leaverOwner });
  // What they follow in the organism's workspaces ends with the membership.
  await dropFollowsOfMember(storage, config.nodeId, organism.id, leaverOwner);
  // The apps the leaver answered for stay the organism's and wait for a new responsible person.
  await onResponsibleDeparted({ storage, config }, organism, leaverOwner);
  emitChange('organisms');
  // The leaver's own record only. Someone leaving is not something the organism's creator needs
  // interrupting for, and a feed that reports every departure on somebody else's account turns
  // into a roster diff nobody asked for.
  const leaverGhii = accountGhii(leaverOwner, config.nodeId);
  void recordAccountEvent(storage, {
    ownerGhii: leaverGhii, kind: 'organism_left', actorGaii: leaverGhii,
    subject: id, data: { name: organism.name || id },
  }, config);
  return { ok: true };
}

/**
 * What an organism delete releases outside the organism's own tables, called before
 * storage.deleteOrganism. Its own remote MCP servers are detached as an owner's detach does (the
 * pool closed first, then the row and every personal sign-in to it): with the organism gone nobody
 * could see or remove them, and a stored credential would outlive the organism. An SSO connection
 * that joined people to it stops doing so; the connection itself is the node's sign-in, which the
 * operator keeps or removes, so only its link to the organism goes. Returns the counts.
 */
export async function releaseOrganismLinks(
  storage: Storage, organismId: string,
): Promise<{ mcpServers: number; ssoConnections: number }> {
  let mcpServers = 0;
  for (const server of await storage.listMcpServers({ organismId })) {
    if (server.organismId !== organismId) continue;
    await detachMcpServer(storage, server);
    mcpServers++;
  }
  const ssoConnections = await storage.unlinkSsoConnectionsOfOrganism(organismId);
  return { mcpServers, ssoConnections };
}

/**
 * Delete an organism with every record that belongs to it, inside its own tables and outside them.
 * The caller has already decided that this caller may delete it.
 */
export async function deleteOrganismRecords(storage: Storage, nodeId: string, organismId: string, config?: AimeatConfig): Promise<void> {
  // Its apps stay with people: each bound app is unbound and kept by its responsible person, before
  // the roster that names the organism's owners goes (services/app/organism-binding/hooks.ts).
  const organism = await storage.getOrganism(organismId);
  if (organism) {
    await releaseAppsOfOrganism({ storage, config: config ?? ({ nodeId } as AimeatConfig) }, organism, `system@${nodeId}`, 'deleted');
  }
  // Its own MCP servers (with their sign-ins) and its SSO links go first: nothing could reach them
  // once the organism is gone.
  await releaseOrganismLinks(storage, organismId);
  // Its workspaces' workflows: their installed copies live in the publishers' own keyspaces, which
  // the cascade does not reach, and would go on running (services/workflow-team/team-teardown.ts).
  // The route passes the node's settings; a caller below HTTP that has only the node id gets the same
  // removal, and settling a waiting request then reads nothing of the settings but the node id.
  await dropWorkspaceWorkflows({ storage, config: config ?? ({ nodeId } as AimeatConfig) }, organismId, null);
  // Which unit the team belongs to and which teams belong to it: read before the cascade takes the record.
  const team = await readTeamRecord(storage, organismId);
  // The cascade deletes the organism's classification audit rows. A row of the organism that waits
  // in memory, or is being written while the cascade runs, would come back after it, so the delete
  // is ordered against the audit's writes (services/classification/audit.ts).
  await removeWithClassificationAudit({ scope: `organism:${organismId}` }, () => storage.deleteOrganism(organismId));
  notifyDirectoryChange();
  // What the organism holds under its own namespace outside the memory keys the cascade removes
  // (services/place/own-namespace.ts): the workspace role grants filed under it, and the files
  // its records referenced, which it took over when their uploader left or was erased. Neither has
  // an account whose erasure would ever remove it.
  const own = organismNamespace(organismId);
  for (const c of await storage.listConsents(own, {})) await storage.deleteConsent(c.id);
  for (const f of await storage.listStorageFiles(own)) await storage.deleteStorageFile(own, f.key);
  // What its members' AIs proposed to it, waiting in each member's service namespace.
  await forgetTeamProposals(storage, organismId, `system@${nodeId}`);
  await forgetTeamStart(storage, organismId, `system@${nodeId}`);
  await forgetTeamTools(storage, organismId);
  await forgetAiPermission(storage, organismId);
  // What people follow in its workspaces, kept in each follower's service namespace.
  await dropFollowsUnder(storage, organismId);
  if (team) {
    await forgetTeamLinks(storage, config ?? ({ nodeId } as AimeatConfig), organismId, team);
    await forgetHandovers(storage, config ?? ({ nodeId } as AimeatConfig), organismId, team);
  }
  // Its classification exceptions are records of system@<node>, which the cascade does not reach.
  await purgeExceptions(storage, nodeId, { organism: organismId });
  // Its compliance documents (plan doc-mvlftkh9zmc9) are records of system@<node> too.
  await removeComplianceDocs(storage, nodeId, { kind: 'organism', organismId });
  // Its customer due diligence settings name its officers and staff (security review portion 44, C13).
  await deleteKycSettings(storage, nodeId, organismId);
}
