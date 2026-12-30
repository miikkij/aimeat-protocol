/**
 * @file organisms.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT Organisms Service — organism CRUD, membership, join requests, and the
 *   manifest-driven workspace (a "project" is just an organism with a meta.manifest): apply a
 *   template, generate a workspace with AI, read the workspace, write/publish drafts, and
 *   resolve gate approvals.
 * @usage import * as orgService from '/js/services/organisms.js';
 *
 *   A read that forgives a failure (answers [], {}, null or '') is for drawing only. A write that
 *   replaces a whole record reads it with the strict name first (`listWorkspacesStrict`,
 *   `getConfigStrict`, …, in organisms.records.js) through readForWrite (/js/load-state.js), so a
 *   failed read stops the write (docs/pitfalls.md section 84).
 * @version-history
 *   v1.22.0 — 2026-12-30 — closeIntakeForm(): a workspace's public form is switched off.
 *   v1.21.0 — 2026-12-29 — A share answer keeps the imported pages it names (imported_items; security review portion 92, B-3).
 *   v1.20.0 — 2026-12-28 — getShapes() answers { shapes, defaultVisibility } (security review portion 87).
 *   v1.19.0 — 2026-12-24 — A share answer keeps the pages it names as held for their risk marks (held_items).
 *   v1.18.1 — 2026-12-23 — The overview chart's own words come from the locale files, without emoji.
 *   v1.18.0 — 2026-12-06 — createWorkspace registers through POST /v1/organisms/:id/workspaces (held by
 *     the organism, as provisioning holds one) and deleteWorkspace leaves the registry to the server,
 *     which takes the workspace out of every copy; the browser writes no registry copy any more.
 *   v1.17.0 — 2026-12-05 — setGroupsSettings(): how an organism's groups follow the identity provider's directory.
 *   v1.16.0 — 2026-12-05 — listGroups(), saveGroup() and deleteGroup(): the groups of an organism.
 *   v1.15.0 — 2026-12-05 — listWorkspaceRows() and getWorkspaceRowStats(): a row space's rows a page
 *     at a time and its count, for the workspace page's row list (the existing row routes).
 *   v1.14.0 — 2026-11-26 — getWaiting() is removed: its one caller, the Settings overview, draws the
 *     home's waiting list (GET /v1/home/waiting). The route GET /v1/organisms/waiting stays.
 *   v1.13.3 — 2026-10-27 — Re-exports fetchStorageTabUrl, the inert fetch a document's file link opens (secaudit2026oct26).
 *   v1.13.2 — 2026-10-25 — decideWorkspaceAccess sends a role choice as `approve` with `role`; the
 *     participants panel's Add as contributor and as viewer answered 400 and kept their buttons.
 *   v1.13.1 — 2026-10-18 — The share's access keeps 'organism' (the workspace's own members, V3.4), which it read as 'open'.
 *   v1.13.0 — 2026-10-16 — writeDraft takes the person's `aiProvenance` declaration.
 *   v1.12.0 — 2026-10-16 — The share carries `until`, its end dates.
 *   v1.11.0 — 2026-10-16 — The registry, config, colour and source reads and writes move to
 *     organisms.records.js (max-file-lines) with a strict read beside each forgiving one, re-exported
 *     here. createWorkspace and deleteWorkspace read the registry strictly: a failed read stops the
 *     action and writes nothing (QA audit F6-01, F6-04).
 *   v1.10.0 — 2026-10-01 — PROJECT_OBJECT_TYPES and PROJECT_SCHEMAS are no longer re-exported: the
 *     project template lives on the server as the `project` shape. getShapes() lists the shapes.
 *   v1.9.0 — 2026-09-25 — addSpace and saveSections move to organisms.member-changes.js, which calls the
 *     node's member change doors instead of writing the workspace's meta records itself; re-exported
 *     here with the rule and the suggestions. getAllSections is kept for a caller without the
 *     workspace read, which now carries the sections.
 *   v1.8.0 — 2026-07-16 — Name-invites carry role + workspace grants; addMemberDirect (direct add),
 *     updateInvitation/cancelInvitation (pending name-invites), updateEmailInvitation.
 *   v1.7.0 — 2026-07-13 — Split for max-file-lines: extracted the workspace generator/validation
 *     (organisms.workspace-gen.js), AI access/contract prompts (organisms.prompts.js), Mermaid
 *     charts (organisms.charts.js), image/storage helpers (organisms.images.js), and shared leaf
 *     helpers wsRoot/isMemorySpace/isDocSpace/getObjectSchema (organisms.shared.js). Pure move +
 *     re-export — every previously-exported symbol still resolves from this module.
 *   v1.6.0 — 2026-07-02 — Workspace generator prompt + agent connect prompt teach rich document
 *     markdown: mermaid diagrams and aimeat-memory LIVE data blocks (embed a memory key; fresh on
 *     every open) so AI-authored documentspaces/documents use live embeds instead of static tables.
 *   v1.5.0 — 2026-06-24 — uploadFile(orgId, file): generic blob upload (any document/image) to an
 *     organism's private storage, returning {key,url,mime} — used by the Secretary doc/image intake.
 *   v1.4.0 — 2026-06-23 — Optional color tags: getAllColors()/saveColors() read/write the per-item
 *     color map at …w.{ws}.meta.colors.{type} (mirrors getAllSections/saveSections).
 *   v1.3.0 — 2026-06-22 — Batch endpoints: discoverWorkspaces({include:'enrichment'}) folds the
 *     per-workspace fan-out; new getWaiting() (home widget) and listCommentsBatch() (workspace comments).
 *   v1.2.1 — 2026-06-21 — Decode HTML entities in workspace names on read (listWorkspaces +
 *     discoverWorkspaces) so legacy double-escaped registry names (e.g. "STT &amp; Voice") render
 *     as plain text in the list + breadcrumb.
 *   v1.2.0 — 2026-06-16 — Generator prompt: each objectType gets a one-line "description" and a
 *     matching "type.<name>.desc" i18n key, so generated workspaces are self-describing (the
 *     workspace UI shows the description under each space's title).
 *   v1.1.0 — 2026-06-10 — Generator prompt: per-property "description", "readOnly": true for
 *     agent-filled result fields (never required), "x-default": "currentUser" for requester
 *     fields, and a manifest "i18n" block (en + request language) with flat "{ns}.{field}",
 *     "{ns}.{field}.hint" and "type.{name}" labels the workspace UI renders.
 */
import { api, apiGet, apiPost, apiPut, apiPatch, apiDelete } from '/js/api.js';
import { decodeEntities } from '/js/utils.js';
import { wsRoot, isMemorySpace, isDocSpace } from './organisms.shared.js';
import { mlbl, chartWord } from './organisms.charts.js';
import { swallowed } from '/js/swallowed.js';
import { getSession, getStoredGhii } from '/js/services/auth.js';
import { listWorkspaces, getWorkspaceSources } from './organisms.records.js';

// ── Re-exports of pieces extracted to sibling modules (pure extraction, max-file-lines) ──
export { wsRoot, isMemorySpace, isDocSpace, getObjectSchema } from './organisms.shared.js';
export {
  getManifestArchitectPrompt, generatorSystemPrompt,
  buildGeneratorPrompt, parseGenerated, generateRaw, validateGenerated, buildFixPrompt,
  applyGeneratedWorkspace, applyProjectTemplate,
} from './organisms.workspace-gen.js';
export { buildParticipantsMermaid, buildEditFlowMermaid } from './organisms.charts.js';
export { buildAccessPrompt, buildContractAgentPrompt } from './organisms.prompts.js';
export {
  blobToDataUrl, uploadImage, uploadFile, fetchStorageObjectUrl, fetchStorageTabUrl, listStorageVisibilities,
  setImageVisibility, extractStorageImages, applyImageVisibilityUrls,
} from './organisms.images.js';
// A member's change to a workspace goes through the node's member change doors (a space, the
// sections, the rule, the suggestions); addSpace and saveSections moved there on 2026-09-25.
export {
  addSpace, addWorkspaceSpaces, saveSections, setMemberChangeRule, listSuggestions, decideSuggestion, changeOutcome,
} from './organisms.member-changes.js';
// The whole-record meta reads (forgiving and strict) and the writes built on the strict ones.
export {
  listWorkspaces, listWorkspacesStrict, getConfig, getConfigStrict, setPublishGate,
  getAllColors, getAllColorsStrict, saveColors, saveItemColor, getWorkspaceSources, getWorkspaceSourcesStrict,
  saveWorkspaceSources, addWorkspaceSources, removeWorkspaceSource,
} from './organisms.records.js';

/** List organisms. */
export async function listOrganisms(opts = {}) {
  const params = new URLSearchParams();
  if (opts.type) params.set('type', opts.type);
  if (opts.city) params.set('city', opts.city);
  if (opts.interest) params.set('interest', opts.interest);
  if (opts.visibility) params.set('visibility', opts.visibility);
  if (opts.member) params.set('member', opts.member);
  if (opts.include) params.set('include', opts.include);   // 'counts' → each org gains workspace_count
  return apiGet(`/v1/organisms?${params.toString()}`);
}

/**
 * Composite mount for the Organisms tab: the owner's organisms (with workspace counts) + the public
 * discovery list + saved list-order prefs in ONE call. Returns { mine, public, uiPrefs } or null on error
 * so the caller can fall back to the individual reads.
 */
export async function getOrganismsTab() {
  try {
    const data = await apiGet('/v1/organisms/tab');
    const d = data?.data;
    if (!d) return null;
    return { mine: d.mine || [], public: d.public || [], uiPrefs: d.uiPrefs ?? null };
  } catch (err) { swallowed('organisms: getOrganismsTab', err); return null; }
}

/** Get organism detail. */
export async function getOrganism(id) {
  return apiGet(`/v1/organisms/${encodeURIComponent(id)}`);
}

/** The starting shapes a new organism can take, named in `lang`, and the level the node gives one that
 *  names none ('' from a node that does not say it). */
export async function getShapes(lang) {
  const r = await apiGet(`/v1/organisms/shapes?lang=${encodeURIComponent(lang || 'en')}`);
  return { shapes: r?.data?.shapes || [], defaultVisibility: r?.data?.default_visibility || '' };
}

/** Create a new organism. `data.shape` and `data.lang` start it from a shape with its workspaces. */
export async function createOrganism(data) {
  return apiPost('/v1/organisms', data);
}

/** Update organism. */
export async function updateOrganism(id, data) {
  return api(`/v1/organisms/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

/** Delete organism. */
export async function deleteOrganism(id) {
  return apiDelete(`/v1/organisms/${encodeURIComponent(id)}`);
}

/** Join an organism. */
export async function joinOrganism(id, message) {
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/join`, { message });
}

/** Leave an organism. */
export async function leaveOrganism(id) {
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/leave`, {});
}

/** The groups of an organism: named sets of its members, each with the members who are active now. */
export async function listGroups(id) {
  return apiGet(`/v1/organisms/${encodeURIComponent(id)}/groups`);
}

/** Create or replace one group: { name, description?, members: [account names] }. A creator or an admin. */
export async function saveGroup(id, groupId, body) {
  return apiPut(`/v1/organisms/${encodeURIComponent(id)}/groups/${encodeURIComponent(groupId)}`, body);
}

/** Delete one group. A creator or an admin. */
export async function deleteGroup(id, groupId) {
  return apiDelete(`/v1/organisms/${encodeURIComponent(id)}/groups/${encodeURIComponent(groupId)}`);
}

/** How the groups follow the identity provider's directory: { directory_mode?, dismiss_suggestion?, restore_suggestion? }. A creator or an admin. */
export async function setGroupsSettings(id, body) {
  return apiPatch(`/v1/organisms/${encodeURIComponent(id)}/groups`, body);
}

/** List members. Optional status filter ('active' | 'banned' | 'invited' | 'pending'). */
export async function listMembers(id, status) {
  const q = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiGet(`/v1/organisms/${encodeURIComponent(id)}/members${q}`);
}

/** List join requests (admin only). */
export async function listJoinRequests(id) {
  return apiGet(`/v1/organisms/${encodeURIComponent(id)}/join-requests`);
}

/** Review join request (approve/reject). */
export async function reviewJoinRequest(organismId, requestId, decision) {
  return apiPost(`/v1/organisms/${encodeURIComponent(organismId)}/join-requests/${encodeURIComponent(requestId)}/review`, { decision });
}

/** Agent activity aggregated across every readable workspace in ONE request (organism Agents tab).
 *  Returns { agentName: { count, lastAt, workspaces:[names] } } (replaces per-workspace activity fetches). */
export async function getAgentsActivity(orgId) {
  try {
    const resp = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/agents/activity`);
    return resp?.data?.agents || {};
  } catch (err) { swallowed('organisms: getAgentsActivity', err); return {}; }
}

/** List the comment thread on a workspace object (record or document). */
export async function listComments(orgId, ws, space, instanceId) {
  const params = new URLSearchParams({ ws, space, instance_id: instanceId });
  return apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/comments?${params.toString()}`);
}

/** Composite key the comments-batch response is keyed by (NUL-joined, never collides with any id). */
export const commentBatchKey = (ws, space, instanceId) => `${ws}\u0000${space}\u0000${instanceId}`;

/** Fetch comment threads for MANY workspace objects in one POST (body, not URL params, so a long
 *  target list never bloats the URL). Returns the raw `{ "ws\0space\0id": {comments,total} }` map. */
export async function listCommentsBatch(orgId, instances) {
  try {
    const resp = await apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/comments/batch`, { instances });
    return (resp?.data?.comments) || {};
  } catch (err) { swallowed('organisms: listCommentsBatch', err); return {}; }
}

/** Add a comment to a workspace object. anchor: { section?|quote? }; parentId for a threaded reply. */
export async function addComment(orgId, { ws, space, instanceId, body, anchor, parentId }) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/comments`, { ws, space, instance_id: instanceId, body, anchor, parent_id: parentId });
}

/** Delete a comment (author or creator/admin). */
export async function deleteComment(orgId, commentId, ws, space, instanceId) {
  const params = new URLSearchParams({ ws, space, instance_id: instanceId });
  return apiDelete(`/v1/organisms/${encodeURIComponent(orgId)}/comments/${encodeURIComponent(commentId)}?${params.toString()}`);
}

/** Search records + documents across the organism's readable workspaces. Optional ws filter. */
export async function searchOrganism(id, q, ws) {
  const params = new URLSearchParams({ q });
  if (ws) params.set('ws', ws);
  return apiGet(`/v1/organisms/${encodeURIComponent(id)}/search?${params.toString()}`);
}

// Who holds this organism and who may act in it: owners, admins, removal and bans. Pure
// extraction to a sibling (max-file-lines); re-exported so every caller keeps its import.
export {
  removeMember, unbanMember, transferOwnership, addOwner, removeOwner, addAdmin, removeAdmin,
} from '/js/services/organism-roles.js';

/** Invite an owner by bare name, optionally with an org role + invite-time workspace grants
 *  ({ role: 'member'|'admin', workspaces: [{ws, role: 'viewer'|'contributor'}] }). Creator/admin only. */
export async function inviteMember(id, invitee, opts = {}) {
  const body = { invitee };
  if (opts.role) body.role = opts.role;
  if (Array.isArray(opts.workspaces) && opts.workspaces.length) body.workspaces = opts.workspaces;
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/invitations`, body);
}

/** DIRECT ADD: make an existing local owner an ACTIVE member immediately (role + workspace grants
 *  applied, no accept round-trip; the member is notified and can leave). Creator/admin only. */
export async function addMemberDirect(id, ghii, opts = {}) {
  const body = { ghii };
  if (opts.role) body.role = opts.role;
  if (Array.isArray(opts.workspaces) && opts.workspaces.length) body.workspaces = opts.workspaces;
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/members`, body);
}

/** Edit a PENDING name invitation's role/workspace grants. Creator/admin only. */
export async function updateInvitation(id, invitee, updates) {
  return apiPatch(`/v1/organisms/${encodeURIComponent(id)}/invitations/${encodeURIComponent(invitee)}`, updates);
}

/** Withdraw a PENDING name invitation. Creator/admin only. */
export async function cancelInvitation(id, invitee) {
  return apiDelete(`/v1/organisms/${encodeURIComponent(id)}/invitations/${encodeURIComponent(invitee)}`);
}

/** Edit a PENDING email invitation's role/workspace grants. Creator/admin only. */
export async function updateEmailInvitation(id, invId, updates) {
  return apiPatch(`/v1/organisms/${encodeURIComponent(id)}/invitations/email/${encodeURIComponent(invId)}`, updates);
}

/** List outstanding (pending) invitations for an organism. Creator/admin only. */
export async function listInvitations(id) {
  return apiGet(`/v1/organisms/${encodeURIComponent(id)}/invitations`);
}

/** The caller's own pending invitations across all organisms. */
export async function listMyInvitations() {
  return apiGet('/v1/organisms/invitations/mine');
}

/** Accept an invitation to an organism. */
export async function acceptInvitation(id) {
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/invitations/accept`, {});
}

/** Decline an invitation to an organism. */
export async function declineInvitation(id) {
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/invitations/decline`, {});
}

/** Invite an external EMAIL (person not yet on the node) into an organism + optional workspaces.
 *  Creator/admin only. payload: { email, orgRole?, workspaces?: [{ ws, role }], message?, expiresInDays? }.
 *  Returns { invitation, email_sent, accept_url } — accept_url is shareable if email is not configured. */
export async function inviteByEmail(id, payload) {
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/invitations/email`, payload);
}

/** List pending EMAIL invitations for an organism. Creator/admin only. */
export async function listEmailInvitations(id) {
  return apiGet(`/v1/organisms/${encodeURIComponent(id)}/invitations/email`);
}

/** Cancel a pending EMAIL invitation before it is used. Creator/admin only. */
export async function cancelEmailInvitation(id, invId) {
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/invitations/email/${encodeURIComponent(invId)}/cancel`, {});
}

/** Attach one of your own agents (GAII) to an organism you belong to. */
export async function attachAgent(id, agentGaii) {
  return apiPost(`/v1/organisms/${encodeURIComponent(id)}/agents`, { agent_gaii: agentGaii });
}

/** Detach an agent from an organism. Agent owner or organism admin. */
export async function detachAgent(id, agentGaii) {
  return apiDelete(`/v1/organisms/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentGaii)}`);
}

/** Archive / unarchive organism content (creator/admin). `target` = { level, ws?, namespace?, key? }.
 *  Archived content is read-only and hidden from AI materials (overview/read/search) but stays in the
 *  archive search; archiving a container cascades, unarchiving uses smart restore. */
export async function archiveContent(orgId, target) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/archive`, target);
}
export async function unarchiveContent(orgId, target) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/unarchive`, target);
}

/** Delete a workspace entirely — removes all organism.{id}.* memory + its schema locks. The
 *  organism stays (returns to "no workspace yet"). Deliberate typed-confirmation lives in the UI. */
export async function deleteWorkspace(orgId, wsId) {
  // The server deletes the content and takes the workspace out of every registry copy that lists it,
  // the organism's own included; the browser rewrote only its own copy, so a workspace the organism
  // held stayed listed after its delete.
  return apiDelete(`/v1/organisms/${encodeURIComponent(orgId)}/workspace?ws=${encodeURIComponent(wsId)}`);
}

/** Participants of a workspace — node → owner → agents, derived from record traces + membership.
 *  Agent names are revealed only for the caller's own agents (others come back anonymized). */
export async function getWorkspaceParticipants(orgId, wsId) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/participants?ws=${encodeURIComponent(wsId)}`);
    return r?.data || { nodes: [], viewerOwner: '' };
  } catch { return { nodes: [], viewerOwner: '' }; }
}

/** Activity feed for a workspace (who did what / where / draft-edit vs publish / when). */
export async function getWorkspaceActivity(orgId, wsId) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/activity?ws=${encodeURIComponent(wsId)}`);
    return r?.data || { events: [], total: 0 };
  } catch { return { events: [], total: 0 }; }
}

/**
 * One page of a row space's rows, newest first (GET /v1/organisms/:id/workspace/rows/:space).
 * `cursor` is the previous page's answer and reads the next page; `changedSince` (ISO time) reads
 * only the rows written or replaced after it. Answers { rows, cursor }, cursor null on the last page.
 * Throws when the node refuses, so the page can say so instead of showing an empty space.
 * @param {string} orgId
 * @param {string} wsId
 * @param {string} space
 * @param {{ limit?: number, cursor?: string|null, changedSince?: string }} [opts]
 * @returns {Promise<{ rows: any[], cursor: string|null }>}
 */
export async function listWorkspaceRows(orgId, wsId, space, { limit, cursor, changedSince } = {}) {
  const q = new URLSearchParams({ ws: wsId });
  if (limit) q.set('limit', String(limit));
  if (cursor) q.set('cursor', cursor);
  if (changedSince) q.set('changed_since', changedSince);
  const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/rows/${encodeURIComponent(space)}?${q}`);
  return { rows: Array.isArray(r?.data?.rows) ? r.data.rows : [], cursor: r?.data?.cursor || null };
}

/** What a row space holds without reading a row: { rows, bytes, oldest, newest, lastWriteAt }, or null. */
export async function getWorkspaceRowStats(orgId, wsId, space) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/rows/${encodeURIComponent(space)}/stats?ws=${encodeURIComponent(wsId)}`);
    return r?.data?.stats || null;
  } catch (err) { swallowed('organisms: getWorkspaceRowStats', err); return null; }
}

/** Read the manifest-driven workspace. Returns null if the workspace has no manifest yet. */
export async function getWorkspace(orgId, wsId, opts) {
  let url = `/v1/organisms/${encodeURIComponent(orgId)}/workspace?ws=${encodeURIComponent(wsId)}`;
  if (opts?.archived === 'only') url += '&archived=only';
  else if (opts?.includeArchived) url += '&includeArchived=true';
  const resp = await apiGet(url);
  return resp?.data || null;
}

/** OKF-style STRUCTURE OVERVIEW (Markdown) of the whole organism — every workspace's space
 *  breakdown + totals, deterministic, size-bounded. Returns '' on failure (caller shows a notice). */
export async function getOrganismOverview(orgId) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/overview`);
    return r?.data?.markdown || '';
  } catch (err) { swallowed('organisms: getOrganismOverview', err); return ''; }
}

/** OKF-style STRUCTURE OVERVIEW (Markdown) of ONE workspace — per space the most-recent entries
 *  (ids + titles) and totals. Returns '' on failure. */
export async function getWorkspaceOverview(orgId, wsId) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/overview?ws=${encodeURIComponent(wsId)}`);
    return r?.data?.markdown || '';
  } catch (err) { swallowed('organisms: getWorkspaceOverview', err); return ''; }
}

/** Full workspace overview payload in ONE call: the OKF markdown PLUS the measurability `objectives`
 *  (each KPI with its resolved `current` — computed from records where the source allows, else the
 *  declared value). Lets a caller render both the table-of-contents seed and the objectives card
 *  without two requests to the same endpoint. Returns safe empties on failure. */
export async function getWorkspaceOverviewFull(orgId, wsId) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/overview?ws=${encodeURIComponent(wsId)}`);
    return { markdown: r?.data?.markdown || '', objectives: Array.isArray(r?.data?.objectives) ? r.data.objectives : [], readable: r?.data?.readable !== false };
  } catch { return { markdown: '', objectives: [], readable: false }; }
}

/** Deterministic GRAPH of the whole organism (workspaces → spaces + counts/last-activity, members,
 *  agents) — the data behind the interactive mindmap. Returns null on failure. */
export async function getOrganismGraph(orgId) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/graph`);
    return r?.data?.graph || null;
  } catch (err) { swallowed('organisms: getOrganismGraph', err); return null; }
}

/** Deterministic GRAPH of ONE workspace (root = workspace, with its spaces). Returns null on failure. */
export async function getWorkspaceGraph(orgId, wsId) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/graph?ws=${encodeURIComponent(wsId)}`);
    return r?.data?.graph || null;
  } catch (err) { swallowed('organisms: getWorkspaceGraph', err); return null; }
}

/** Organism STRUCTURE TIMELINE: { current, history } — the trackable structure fingerprint's current
 *  value + archived prior versions (newest first). Returns { current: null, history: [] } on failure. */
export async function getStructureHistory(orgId) {
  try {
    const r = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/structure/history`);
    return r?.data || { current: null, history: [] };
  } catch { return { current: null, history: [] }; }
}

/** Save a workspace's free-form README (markdown). Creator/admin only (enforced server-side). */
export async function saveWorkspaceReadme(orgId, wsId, readme) {
  return apiPut(`/v1/organisms/${encodeURIComponent(orgId)}/workspace?ws=${encodeURIComponent(wsId)}`, { ws: wsId, readme });
}

/** Replace the workspace's pinned-apps list (FULL replace; [] clears). Each entry references a
 *  published app ({ owner, filename, label? }). Creator/admin only (enforced server-side). */
export async function saveWorkspaceApps(orgId, wsId, apps) {
  return apiPut(`/v1/organisms/${encodeURIComponent(orgId)}/workspace?ws=${encodeURIComponent(wsId)}`, { ws: wsId, apps });
}

/** Overwrite a workspace's manifest (e.g. edited name/summary/policy from Settings). */
export async function saveManifest(orgId, wsId, manifest) {
  return apiPost('/v1/memory', { key: `${wsRoot(orgId, wsId)}.meta.manifest`, value: manifest, visibility: 'private' });
}

/* ── Workspace registry (organism.{id}.meta.workspaces): listWorkspaces and listWorkspacesStrict live
 *    in organisms.records.js; the server alone writes the registry. ── */

/* ── Workspace access (per-workspace, creator-controlled, consent-backed) ──
 * Organism membership lets you DISCOVER every workspace (names + creator + your access status);
 * reading a workspace's content needs the creator's approval. ── */

/** Discover all workspaces in the org with your access status ('owner' | 'granted' | 'none').
 *  opts.include='enrichment' folds the per-workspace getWorkspace+activity+participants fan-out into
 *  one response: each readable row gains `enrichment:{hasManifest,recs,docs,lastEvent,participants,pendingReviews}`. */
export async function discoverWorkspacesStrict(orgId, opts = {}) {
  const qs = opts.include ? `?include=${encodeURIComponent(opts.include)}` : '';
  const resp = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspaces${qs}`);
  const list = Array.isArray(resp?.data?.workspaces) ? resp.data.workspaces : [];
  // Names are plain text; legacy import paths stored them HTML-escaped. Decode for display.
  return list.map(w => (w && w.name ? { ...w, name: decodeEntities(w.name) } : w));
}
/** The same list, [] when the read fails: for a picker that can live with none, never for the
 *  workspace list itself, which shows a failed read as one (discoverWorkspacesStrict). */
export async function discoverWorkspaces(orgId, opts = {}) {
  try { return await discoverWorkspacesStrict(orgId, opts); } catch (err) { swallowed('organisms: discoverWorkspaces', err); return []; }
}

/** Request access to a workspace you can see but not read. */
export async function requestWorkspaceAccess(orgId, ws, message) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/workspace-access`, { ws, message: message || '' });
}

/** List access requests for a workspace you created (creator/admin only). */
export async function listWorkspaceRequests(orgId, ws) {
  try {
    const resp = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace-access?ws=${encodeURIComponent(ws)}`);
    return Array.isArray(resp?.data?.requests) ? resp.data.requests : [];
  } catch (err) { swallowed('organisms: listWorkspaceRequests', err); return []; }
}

/** Approve or deny a member's access request to your workspace. decision: 'approve'|'deny'|'viewer'|'contributor'. */
/**
 * Approve or deny one access request. `decision` is 'approve' or 'deny'; the role words
 * 'contributor' and 'viewer' mean approve with that role (the route takes { decision, role }; until
 * 2026-10-25 the participants panel sent the role as the decision and every approval answered 400).
 */
export async function decideWorkspaceAccess(orgId, ws, requester, decision) {
  const role = decision === 'contributor' || decision === 'viewer' ? decision : undefined;
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/workspace-access/decision`,
    { ws, requester, decision: role ? 'approve' : decision, ...(role ? { role } : {}) });
}

/** Full access state for a workspace you manage: pending requests + current members with their roles. */
export async function getWorkspaceAccess(orgId, ws) {
  try {
    const resp = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace-access?ws=${encodeURIComponent(ws)}`);
    return { requests: Array.isArray(resp?.data?.requests) ? resp.data.requests : [], members: Array.isArray(resp?.data?.members) ? resp.data.members : [] };
  } catch { return { requests: [], members: [] }; }
}

/** Access rosters for ALL of my owned workspaces in one request (Members tab — replaces a per-owned-
 *  workspace getWorkspaceAccess fan-out). Returns [{ ws, name, members, requests }]. */
export async function getWorkspaceAccessAll(orgId) {
  try {
    const resp = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace-access?all=1`);
    return Array.isArray(resp?.data?.workspaces) ? resp.data.workspaces : [];
  } catch (err) { swallowed('organisms: getWorkspaceAccessAll', err); return []; }
}

/** Directly add (or re-role) a member: role 'viewer' (read) | 'contributor' (read+write). grantee = an
 *  owner name, GHII, or GAII — the grant applies to that owner (so all their agents inherit it). */
export async function grantWorkspaceRole(orgId, ws, grantee, role) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/workspace-access/grant`, { ws, grantee, role });
}

/** Remove a member's access to a workspace you manage. */
export async function revokeWorkspaceRole(orgId, ws, grantee) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/workspace-access/revoke`, { ws, grantee });
}

/* ── Contract engagements — the first-class (agent × contract × workspace) binding with an
 * active/retired lifecycle. Adopt writes `active`; Retire flips to `retired` (kept as history).
 * Distinct from the derived "active here" trace: the engagement is the deactivatable INTENT. ── */

/** List the contract engagements declared in a workspace (active + retired). Returns array. */
export async function getWorkspaceEngagements(orgId, ws) {
  try {
    const resp = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/engagements?ws=${encodeURIComponent(ws)}`);
    return Array.isArray(resp?.data?.engagements) ? resp.data.engagements : [];
  } catch (err) { swallowed('organisms: getWorkspaceEngagements', err); return []; }
}

/** Activate (adopt) a contract engagement for one of your agents. `agent` = full GAII. */
export async function activateEngagement(orgId, ws, agent, contract) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/engagements`, { ws, agent, contract });
}

/** Retire a contract engagement — the agent's loop then skips this workspace (real off-switch).
 *  Allowed for the agent's owner or the workspace creator. `agent` = full GAII. */
export async function retireEngagement(orgId, ws, agent, contract) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/engagements/retire`, { ws, agent, contract });
}

/* ── Public document-space sharing (meta.share) ──
 * Independent of the access roles above: this controls what PUBLISHED document-space pages are
 * readable by ANYONE with the public viewer link (no login). Creator/admin manages it. ── */

const normalizeShare = (s) => ({
  public: !!s.public, spaces: s.spaces || {}, docs: s.docs || {}, until: s.until || {},
  // 'organism' (V3.4): only the members of the workspace's own organism. Read as 'open' until
  // 2026-10-18, so a page shared with the members alone was said to open for anyone with the link.
  access: s.access === 'password' || s.access === 'account' || s.access === 'organism' ? s.access : 'open',
  has_password: !!s.has_password,
  // Only the answer to a change names them: the pages it opened that are held from AIs for their risk marks.
  held: Array.isArray(s.held_items) ? s.held_items : [],
  held_count: Number(s.held_count) || 0,
  // And the pages it opened to anyone that show content of a material with fewer readers.
  imported: Array.isArray(s.imported_items) ? s.imported_items : [],
  imported_count: Number(s.imported_count) || 0,
});

/** Current public-sharing state:
 *  { public, spaces: {name:bool}, docs: {"type/id":bool}, access: 'open'|'password'|'account'|'organism', has_password }. */
export async function getWorkspaceShare(orgId, ws) {
  try {
    const resp = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/share?ws=${encodeURIComponent(ws)}`);
    return normalizeShare(resp?.data?.share || {});
  } catch { return normalizeShare({}); }
}

/** Merge a patch ({ public?, spaces?, docs?, access?, password? }) into the workspace's public-sharing
 *  state. `password` string sets a new share password (the server stores only a scrypt hash and
 *  responses carry only has_password), null clears it, absent keeps the previous one. */
export async function setWorkspaceShare(orgId, ws, patch) {
  const resp = await apiPut(`/v1/organisms/${encodeURIComponent(orgId)}/workspace/share?ws=${encodeURIComponent(ws)}`, patch);
  const { held_items, held_count, imported_items, imported_count } = resp?.data || {};
  return normalizeShare({ ...(resp?.data?.share || {}), held_items, held_count, imported_items, imported_count });
}

/**
 * Switch a workspace's public form off: the form is defined again with its own settings and `enabled`
 * false, so it can be opened again later. The list names every setting that is not at its default.
 */
export async function closeIntakeForm(orgId, ws, formId) {
  const resp = await apiGet(`/v1/intake/forms?organism_id=${encodeURIComponent(orgId)}&ws=${encodeURIComponent(ws)}&form_id=${encodeURIComponent(formId)}`);
  const form = (resp?.data?.forms || []).find((f) => f.form_id === formId);
  if (!form) return null;
  return apiPost('/v1/intake/forms', { ...form, organism_id: orgId, ws, thread: form.thread_settings, enabled: false });
}

/** The public, no-login viewer URL for a workspace (whole space) or a single document. */
export function publicViewerUrl(orgId, ws, doc) {
  const base = `/v1/publicworkspaceviewer?org=${encodeURIComponent(orgId)}&ws=${encodeURIComponent(ws)}`;
  return doc ? `${base}&type=${encodeURIComponent(doc.type)}&id=${encodeURIComponent(doc.id)}` : base;
}

/** Create a new (empty) workspace: register it, return its { id, name }. The manifest is written
 *  later by setup/generate. */
export async function createWorkspace(orgId, name) {
  // The server registers it under the organism, as a workspace an AI provisions: who holds a workspace
  // does not depend on the way it was made, and no member's erasure removes it. The caller is named
  // as its creator. A failed request throws and nothing is registered.
  const resp = await apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/workspaces`, { name: String(name || '').trim() || 'Workspace' });
  const entry = resp?.data?.entry;
  if (!entry?.id) throw new Error(resp?.error?.message || 'The workspace was not created');
  return entry;
}

/** Chart 1 — organism dependency overview: who/what uses this organism. Async (aggregates members,
 *  agents, workspaces + their structure, and knowledge packages). Returns Mermaid source text. */
export async function buildOrganismOverviewMermaid(orgId) {
  const nodeId = (currentGhii().split('@')[1]) || '';
  const [orgResp, memResp, wsList] = await Promise.all([
    getOrganism(orgId).catch(err => { swallowed('organisms: nodeId', err); return null; }),
    listMembers(orgId).catch(err => { swallowed('organisms: nodeId', err); return null; }),
    listWorkspaces(orgId).catch(err => { swallowed('organisms: nodeId', err); return []; }),
  ]);
  const org = orgResp?.data?.organism || {};
  const members = memResp?.data?.members || [];
  const agents = org.agentGaiis || [];
  const wsData = [];
  for (const w of wsList) {
    const ws = await getWorkspace(orgId, w.id).catch(err => { swallowed('organisms: nodeId', err); return null; });
    const sources = await getWorkspaceSources(orgId, w.id).catch(err => { swallowed('organisms: nodeId', err); return []; });
    const types = (ws?.manifest?.objectTypes || []).filter(isMemorySpace)
      .map(o => `${o.name} (${chartWord(isDocSpace(o) ? 'documentSpace' : 'recordSpace')})`);
    const knowledge = sources.filter(s => s.type === 'knowledge').map(s => s.label || s.packageId);
    wsData.push({ name: w.name || w.id, types, knowledge });
  }

  const nodes = [`  ORG(["${mlbl(org.name || orgId)}"])`];
  const edges = [];
  const externalIds = new Set();

  if (members.length) {
    nodes.push(`  subgraph USERS["${chartWord('users')}"]`, '  direction TB');
    members.forEach((m, i) => {
      // External = a member whose GHII names a DIFFERENT node (federated). Local members are keyed by
      // the bare owner name (no @node), so only an explicit @other-node counts as external.
      const isExt = !!m.ghii && m.ghii.includes('@') && !!nodeId && !m.ghii.endsWith('@' + nodeId);
      if (isExt) externalIds.add('U' + i);
      nodes.push(`    U${i}["${mlbl(m.ghii)}${m.role ? ' · ' + mlbl(m.role) : ''}${isExt ? ` · ${chartWord('external')}` : ''}"]`);
    });
    nodes.push('  end');
    members.forEach((m, i) => edges.push(externalIds.has('U' + i) ? `  U${i} -. ${chartWord('consent')} .-> ORG` : `  U${i} --> ORG`));
  }
  if (agents.length) {
    nodes.push(`  subgraph AGENTS["${chartWord('agents')}"]`, '  direction TB');
    agents.forEach((a, i) => nodes.push(`    A${i}["${mlbl(a)}"]`));
    nodes.push('  end');
    agents.forEach((a, i) => edges.push(`  A${i} --> ORG`));
  }

  const kmap = new Map();   // knowledge label -> node id
  for (const w of wsData) for (const k of w.knowledge) if (!kmap.has(k)) kmap.set(k, 'K' + kmap.size);
  if (kmap.size) {
    nodes.push(`  subgraph KNOWLEDGE["${chartWord('knowledge')}"]`, '  direction TB');
    for (const [label, kid] of kmap) nodes.push(`    ${kid}["${mlbl(label)}"]`);
    nodes.push('  end');
  }
  if (wsData.length) {
    nodes.push(`  subgraph WORKSPACES["${chartWord('workspaces')}"]`, '  direction TB');
    wsData.forEach((w, i) => {
      nodes.push(`    W${i}["${mlbl(w.name)}"]`);
      if (w.types.length) nodes.push(`    W${i}S["${mlbl(w.types.join(' · '))}"]`);
    });
    nodes.push('  end');
    wsData.forEach((w, i) => {
      edges.push(`  ORG --> W${i}`);
      if (w.types.length) edges.push(`  W${i} --> W${i}S`);
      for (const k of w.knowledge) edges.push(`  W${i} -. ${chartWord('uses')} .-> ${kmap.get(k)}`);
    });
  }
  if (!members.length && !agents.length && !wsData.length) {
    edges.push(`  EMPTY["${chartWord('empty')}"] --> ORG`);
  }
  return ['graph LR', ...nodes, ...edges].join('\n');
}

/** Remove an object type from the manifest by name. Its data is left in memory (orphaned, not
 *  deleted) — re-adding the type surfaces it again; a full wipe is the workspace-delete path. */
export async function removeSpace(orgId, wsId, manifest, typeName) {
  return saveManifest(orgId, wsId, { ...manifest, objectTypes: (manifest.objectTypes || []).filter(o => o.name !== typeName) });
}

/**
 * Write/overwrite an object's draft (`…w.{wsId}.{namespace}.{id}.draft`). `aiProvenance`, when
 * given, is the person's declaration of how it was made (js/page-authorship.js).
 * @param {{ aiProvenance?: Record<string, unknown> }} [opts]
 */
export async function writeDraft(orgId, wsId, namespace, instanceId, value, opts = {}) {
  const { aiProvenance } = opts;
  return apiPost('/v1/memory', {
    key: `${wsRoot(orgId, wsId)}.${namespace}.${instanceId}.draft`, value, visibility: 'private',
    ...(aiProvenance ? { ai_provenance: aiProvenance } : {}),
  });
}

/** Publish a draft → new version + latest (or a pending approval if the publish gate is on). */
export async function publishDraft(orgId, wsId, namespace, instanceId) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/publish`, { ws: wsId, namespace, id: instanceId });
}

/** Reopen a published record for editing: server copies `.latest` → `.draft` (409 if a draft already
 *  exists). The published version stays live until the edited draft is re-published. */
export async function revertToDraft(orgId, wsId, namespace, instanceId) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/revert`, { ws: wsId, namespace, id: instanceId });
}

/** Delete one workspace object (record or document) — the bare record key, its draft, published
 *  .latest and all .version.N history. Returns the number of keys removed. Prefix `${base}` (no
 *  trailing dot) catches the bare un-suffixed key (which the workspace read surfaces as current);
 *  the per-row guard excludes sibling ids. limit=200 is the REST cap — re-run for a huge version
 *  history (idempotent). */
export async function deleteWorkspaceObject(orgId, wsId, namespace, id) {
  const base = `${wsRoot(orgId, wsId)}.${namespace}.${id}`;
  const resp = await apiGet(`/v1/memory?prefix=${encodeURIComponent(base)}&limit=200`);
  const items = (resp?.data?.items) || [];
  let deleted = 0;
  for (const it of items) {
    if (it.key !== base && !it.key.startsWith(base + '.')) continue;  // exclude sibling ids
    const role = it.key === base ? '' : it.key.slice(base.length + 1);
    if (role === '' || role === 'draft' || role === 'latest' || /^version\.\d+$/.test(role)) {
      try { await apiDelete(`/v1/memory/${encodeURIComponent(it.key)}`); deleted++; } catch (err) { swallowed('organisms: items', err); }
    }
  }
  return deleted;
}

/** List pending approvals (the gate inbox). */
export async function listApprovals(orgId, status = 'pending') {
  const resp = await apiGet(`/v1/organisms/${encodeURIComponent(orgId)}/approvals${status ? `?status=${status}` : ''}`);
  return resp?.data?.approvals || [];
}

/** Resolve an approval (approve | reject | edit). */
export async function resolveApproval(orgId, aid, decision, note) {
  return apiPost(`/v1/organisms/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(aid)}`, { decision, note });
}

/** The current owner's GHII (`owner@node`). ALWAYS returns a string so callers can safely `.split('@')`.
 *  Prefers the persisted GHII (readable before the session object exists) and falls back to the active
 *  session's. Empty string when unknown. */
export function currentGhii() {
  const stored = getStoredGhii();
  if (typeof stored === 'string' && stored) return stored;
  const s = getSession();
  return (s && typeof s.ghii === 'string') ? s.ghii : '';
}

/** Section indexes for every document-space, keyed by objectType name. A section is
 *  { id, name, parentId, documents:[docId] } — a flat array forming a tree via parentId. */
export async function getAllSections(orgId, wsId) {
  const out = {};
  try {
    const resp = await apiGet(`/v1/memory?prefix=${encodeURIComponent(`${wsRoot(orgId, wsId)}.meta.sections.`)}`);
    for (const it of (resp?.data?.items || [])) {
      const m = String(it.key || '').match(/\.meta\.sections\.(.+)$/);
      if (m) out[m[1]] = Array.isArray(it.value?.sections) ? it.value.sections : [];
    }
  } catch (err) { swallowed('organisms: getAllSections', err); }
  return out;
}

/* The per-item colour maps, the workspace's source pointers and the publish gate (config) live in
 * organisms.records.js, each with a forgiving read for drawing and a strict read for writing. */

/** List the caller's own storage files (key, size, mime, visibility) — for the storage source picker. */
export async function listOwnStorageFiles() {
  const resp = await apiGet('/v1/storage');
  return resp?.data?.files || [];
}
