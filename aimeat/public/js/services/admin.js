/**
 * @file public/js/services/admin.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Admin dashboard API service layer — thin wrappers over the shared api.js
 *   HTTP helpers that map every admin operation to its `/v1/admin/*` (and related) endpoint.
 *
 * @structure
 *   - getDashboard/getConfig/saveConfig/deleteConfig: node config + dashboard reads/writes
 *   - getAdminAgents/getAdminOwners/grantRole/revokeRole + security-incident helpers: identity & moderation
 *   - boards/actions/work/messages: content and telemetry reads
 *   - maintenance/seedExamples/backup/restore: operational tooling
 *   - federation/peering helpers: cross-node peer management
 *
 * @version-history
 *   2026-12-29 — getAccountRestore, compareAccount and restoreAccount: one account from a backup (consumer accounts phase 7).
 *   2026-12-27 — setOwnerReadOnly: an account that reads and writes nothing (consumer accounts phase 7).
 *   2026-12-27 — getOwnerLimits and setOwnerLimits: the limits of one account.
 *   2026-12-26 — approveTemplate sends the listing's updatedAt as it was read (security review portion 63).
 *   2026-12-24 — getGhiiProfile and clearGhiiProfile; deleteGhii goes, nothing called it (security review, item 45.1).
 *   2026-12-24 — The backups of the whole server: getBackups, makeBackup, restoreBackup, removeBackup and
 *     the upload in parts; getBackup goes with its partial file.
 *   2026-12-23 — approvePeeringRequest takes the key of the peer it replaces (security review portion 47).
 *   2026-12-23 — removePeer and removePeerEmergency take `closeAccounts` (security review portion 46).
 *   2026-12-23 — getAdminDisputes takes a cursor and reads 200 disputes a page (security review portion 43).
 *   2026-12-23 — Networks: previewNetworkRules, publishNetworkRules with the preview's digest, withdrawNetworkMember with the
 *     way back, an invite that names a server, removePeer and removePeerEmergency with the networks to withdraw from;
 *     agreements: setHandoverChoice, acceptHandover, refuseHandover, approve with ask_handover (security review portion 47).
 *   2026-12-22 — disableOwner takes `stopPaidContracts` (Jouni, 2026-12-22).
 *   2026-12-13 — eraseOwner (DELETE /v1/admin/owners/:name): erase an account already deactivated.
 *   2026-12-15 — Anchors: getAnchors, trustAnchor, untrustAnchor, syncAnchors, revokeAnchorVouch (federation phase 5.5).
 *   2026-12-13 — Networks: getNetworks, inviteToNetwork, withdrawNetworkMember, publishNetworkRules, syncNetworks.
 *   2026-12-14 — Network agreements: getNetworkAgreements, approveNetworkAgreement, refuseNetworkAgreement, endNetworkAgreement;
 *     merging two networks: handOverNetwork, retireMovedMembers.
 *   2026-12-05 — The inventory of AI tools: getAiTools, importAiTools, inviteToAiTool, getAiToolsQuestion,
 *     askAiToolsQuestion (GET /v1/admin/ai-tools and its import, invite and question routes).
 *   2026-11-19 — setHookWhenMissing (PUT /v1/admin/hooks/:hook with when_missing).
 *   2026-11-15 — getAdminDisputes, getAdminDispute and ruleDispute (GET /v1/admin/disputes, /:id, POST /:id/rule).
 *   2026-10-29 — getPossiblePayouts and markPossiblePayoutArrived (secaudit2026oct26 round 8c).
 *   2026-10-15 — unsubscribePush(endpoint) removes that one device; it sent no endpoint and the route
 *     removed every device of the account (feature-list audit #132).
 *   v1.13.0 — 2026-09-30 — getNodeUpdate: GET /v1/admin/node-update, for the header's new-version notice.
 *   v1.12.0 — 2026-09-26 — resolveHeldName: one name of the incident the update at start opens,
 *     decided through the incident resolve endpoint with { name, resolution }.
 *   v1.11.0 — 2026-09-12 — searchAdminMemory (the node-wide content search the FTS primitive has
 *     always backed and no admin surface called), getAdminMemoryRecord (one record with its value)
 *     and restoreAdminMemory (out of the bin). getAdminMemory gains the archive, bin and order
 *     switches and no longer receives values.
 *   v1.10.0 — 2026-09-12 — setBoardVisibility, setBoardFederate and deleteBoard: three board doors
 *     the routes have always had and no frontend function reached.
 *   v1.9.0 — 2026-09-12 — updateSchedulerJob sends PATCH, the verb its route is registered under;
 *     it sent PUT, so switching a scheduled job on or off answered 404. pruneSchedulerLog added.
 *   v1.8.0 — 2026-09-12 — setHook: binding a hook from the page, which the PUT route has always
 *     allowed and no frontend function reached.
 *   v1.7.0 — 2026-09-11 — getIndexNowPlan and announceIndexNow: the whole site to IndexNow, and its plan.
 *   v1.6.0 — 2026-09-09 — getMarketplaceStats removed: its route was deleted (a table nothing writes).
 *   v1.5.0 — 2026-09-08 — getCorsOverview: the CORS page in one read.
 *   v1.4.0 — 2026-09-05 — getSecurityOverview: the Security page in one read.
 *   v1.3.0 — 2026-08-24 — BR-04: SSO connection management + owner disable/enable helpers.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 *   v1.1.0 — 2026-08-17 — getMetricsText: raw Prometheus text for the Metrics tab
 *   v1.2.0 — 2026-08-17 — getAuthRefusals: the refusal log's tail for the Security tab
 */
import { api, apiGet, apiGetText, apiPost, apiPut, apiPatch, apiDelete } from '/js/api.js';

// ── Dashboard & Config ──
export const getDashboard    = ()       => apiGet('/v1/admin/dashboard');
export const getConfig       = ()       => apiGet('/v1/admin/config');
export const saveConfig      = (changes)=> apiPut('/v1/admin/config', { changes });
export const deleteConfig    = (path)   => apiDelete(`/v1/admin/config/${encodeURIComponent(path)}`);
// Is a newer AIMEAT published; `refresh` asks now instead of giving the last daily answer.
export const getNodeUpdate   = (refresh = false) => apiGet(`/v1/admin/node-update${refresh ? '?refresh=true' : ''}`);
// What other installed AIMEATs reported to this node (services/node/install-tally.ts).
export const getInstallations = (from, to) => apiGet(`/v1/admin/installations${from && to ? `?from=${from}&to=${to}` : ''}`);

// ── Consul ──
export const getStorageStats       = (limit = 168) => apiGet(`/v1/admin/storage-stats?limit=${limit}`);
export const captureStorageSnapshot = ()            => apiPost('/v1/admin/storage-stats/snapshot');
// Prometheus text exposition (operator-gated; 503 FEATURE_DISABLED until AIMEAT_METRICS_ENABLED=true)
export const getMetricsText        = ()            => apiGetText('/v1/metrics');
export const getConsulStatus = ()       => apiGet('/v1/admin/consul');
export const consulExport    = ()       => apiPost('/v1/admin/consul/export');
export const consulImport    = ()       => apiPost('/v1/admin/consul/import');
export const getTranslations = (lang)   => apiGet(`/v1/admin/translations?lang=${lang}`);

// ── Agents & Owners ──
export const getAdminAgents  = ()       => apiGet('/v1/admin/agents');
export const getAdminOwners  = ()       => apiGet('/v1/admin/owners');
// The inventory of AI tools (services/ai-tools-inventory/): the programs, the operator's own list, an invitation, the question.
export const getAiTools          = ({ limit = 500 } = {}) => apiGet(`/v1/admin/ai-tools?limit=${limit}`);
export const importAiTools       = (csv) => apiPost('/v1/admin/ai-tools/import', { csv });
export const inviteToAiTool      = (program, owners) => apiPost('/v1/admin/ai-tools/invite', { program, owners });
export const getAiToolsQuestion  = ()    => apiGet('/v1/admin/ai-tools/question');
export const askAiToolsQuestion  = ()    => apiPost('/v1/admin/ai-tools/question', {});
// Security incidents (rejected/quarantined uploads, etc.)
export const getSecurityOverview     = ()   => apiGet('/v1/admin/security/overview');
export const getCorsOverview         = ()   => apiGet('/v1/admin/cors/overview');
export const getSecurityIncidents    = ()   => apiGet('/v1/admin/security/incidents');
export const getAuthRefusals         = (limit = 200) => apiGet(`/v1/admin/auth-refusals?limit=${limit}`);
export const resolveSecurityIncident = (id) => apiPost(`/v1/admin/security/incidents/${encodeURIComponent(id)}/resolve`);
/** One name of the incident the update at start opened: 'holder' or 'previous'. */
export const resolveHeldName         = (id, name, resolution) => apiPost(`/v1/admin/security/incidents/${encodeURIComponent(id)}/resolve`, { name, resolution });
export const deleteSecurityIncident  = (id) => apiDelete(`/v1/admin/security/incidents/${encodeURIComponent(id)}`);
export const getAgentDetail  = (gaii)   => apiGet(`/v1/agents/${encodeURIComponent(gaii)}`);
export const getOwnerDetail  = (name)   => apiGet(`/v1/owners/${encodeURIComponent(name)}`);
export const grantRole       = (owner, role) => apiPost('/v1/admin/roles/grant', { owner, role });
export const revokeRole      = (owner, role) => apiPost('/v1/admin/roles/revoke', { owner, role });
// Account lifecycle (BR-04): deactivate ends every credential now; reactivate lets the person back in.
/**
 * `stopPaidContracts`: also stop (true) or let run (false) what its buyers have paid for; absent, not touched.
 * @param {string} name
 * @param {{ stopPaidContracts?: boolean }} [options]
 */
export const disableOwner    = (name, { stopPaidContracts } = {}) => apiPost(`/v1/admin/owners/${encodeURIComponent(name)}/disable`,
  stopPaidContracts === undefined ? {} : { stop_paid_contracts: stopPaidContracts });
export const enableOwner     = (name) => apiPost(`/v1/admin/owners/${encodeURIComponent(name)}/enable`);
export const eraseOwner      = (name) => apiDelete(`/v1/admin/owners/${encodeURIComponent(name)}`);
/** The limits of one account: the server's number, its own and the one in force, per limit. */
export const getOwnerLimits  = (name) => apiGet(`/v1/admin/owners/${encodeURIComponent(name)}/limits`).then((r) => r.data);
/** `limits`: a number is the account's own, null gives it the server's setting again. */
export const setOwnerLimits  = (name, limits) => apiPut(`/v1/admin/owners/${encodeURIComponent(name)}/limits`, { limits });
/** Keep an account read only, or let it write again. The person reads `reason`; an empty one is not sent. */
export const setOwnerReadOnly = (name, on, reason) => apiPut(`/v1/admin/owners/${encodeURIComponent(name)}/read-only`, { on, ...(reason ? { reason } : {}) });

// One account's lost content from a backup of the server (routes/admin/account-restore.ts). Both start the work and answer at once.
const restorePath = (name) => `/v1/admin/owners/${encodeURIComponent(name)}/restore`;
/** @param {string} name @param {{ state?: 'missing'|'changed', kind?: string, offset?: number, limit?: number }} [page] */
export const getAccountRestore = (name, page = {}) => apiGet(`${restorePath(name)}?${new URLSearchParams(Object.entries(page).map(([k, v]) => [k, String(v)]))}`);
export const compareAccount  = (name, body) => apiPost(`${restorePath(name)}/compare`, body);
export const restoreAccount  = (name, body) => apiPost(restorePath(name), body);

// ── Organism ownership: the operator's break-glass over an organism nobody inside can repair ──
export const getAdminOrganisms   = (archived) => apiGet(`/v1/admin/organisms${archived ? '?archived=include' : ''}`);
export const getAdminTeams       = () => apiGet('/v1/admin/teams');

// ── Disputes that wait for the operator's ruling ──
/** One page, the oldest dispute first; `next_cursor` of the answer is the `cursor` of the next page. */
export const getAdminDisputes = (status = 'escalated', cursor = '') => apiGet(`/v1/admin/disputes?status=${encodeURIComponent(status)}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
export const getAdminDispute  = (id) => apiGet(`/v1/admin/disputes/${encodeURIComponent(id)}`);
export const ruleDispute      = (id, body) => apiPost(`/v1/admin/disputes/${encodeURIComponent(id)}/rule`, body);
export const getOrganismOwnership = (id) => apiGet(`/v1/admin/organisms/${encodeURIComponent(id)}/ownership`);
export const addOrganismOwner    = (id, ghii) => apiPost(`/v1/admin/organisms/${encodeURIComponent(id)}/ownership`, { ghii });

// ── Organisation sign-in (BR-04: SSO connections) ──
export const getSsoConnections   = ()   => apiGet('/v1/admin/sso/connections');
export const getSsoConnection    = (id) => apiGet(`/v1/admin/sso/connections/${encodeURIComponent(id)}`);
export const createSsoConnection = (body) => apiPost('/v1/admin/sso/connections', body);
export const updateSsoConnection = (id, body) => apiPut(`/v1/admin/sso/connections/${encodeURIComponent(id)}`, body);
export const deleteSsoConnection = (id) => apiDelete(`/v1/admin/sso/connections/${encodeURIComponent(id)}`);
export const mintSsoScimToken    = (id) => apiPost(`/v1/admin/sso/connections/${encodeURIComponent(id)}/scim-token`);
export const setSsoIdpMetadata   = (id, body) => apiPost(`/v1/admin/sso/connections/${encodeURIComponent(id)}/idp-metadata`, body);

// ── Actions & Boards ──
export const getActions      = ()       => apiGet('/v1/actions');
export const getBoards       = ()       => apiGet('/v1/boards');
export const getBoardPosts   = (id, limit = 50) => apiGet(`/v1/boards/${encodeURIComponent(id)}/posts?limit=${limit}`);
export const createBoard      = (name, visibility, description) => apiPost('/v1/boards', { name, visibility: visibility || 'public', description });
export const postToBoard     = (id, body, title) => apiPost(`/v1/boards/${encodeURIComponent(id)}/posts`, { body, title: title || 'msg' });
export const patchBoardMembers = (id, body) => apiPatch(`/v1/boards/${encodeURIComponent(id)}/members`, body);
export const setBoardVisibility = (id, visibility) => apiPatch(`/v1/boards/${encodeURIComponent(id)}/visibility`, { visibility });
export const setBoardFederate  = (id, federate)   => apiPatch(`/v1/boards/${encodeURIComponent(id)}/visibility`, { federate });
export const deleteBoard       = (id)             => apiDelete(`/v1/boards/${encodeURIComponent(id)}`);

// ── Work ──
export const getAdminWork    = ()       => apiGet('/v1/admin/work');

// ── Direct-message delivery telemetry ──
export const getMessageStats = ()       => apiGet('/v1/admin/messages/stats');

// ── Maintenance ──
export const getMaintenance  = ()       => apiGet('/v1/admin/maintenance');
export const setMaintenance  = (enabled, message) => apiPost('/v1/admin/maintenance', { enabled, message });

// ── Seed Examples ──
export const seedExamples    = ()       => apiPost('/v1/admin/seed-examples');

// ── Backup & Restore: the whole server in one file (routes/admin/backups.ts) ──
const BACKUPS = '/v1/admin/backups';
export const getBackups      = ()       => apiGet(BACKUPS);
export const makeBackup      = ()       => apiPost(BACKUPS, {});
export const restoreBackup   = (id, body) => apiPost(`${BACKUPS}/${encodeURIComponent(id)}/restore`, body);
export const removeBackup    = (id)     => apiDelete(`${BACKUPS}/${encodeURIComponent(id)}`);
export const startBackupUpload = ()     => apiPost(`${BACKUPS}/uploads`, {});
/** One part of the file, sent after `offset` bytes of it. */
export const sendBackupPart  = (id, offset, part) => api(`${BACKUPS}/uploads/${encodeURIComponent(id)}?offset=${offset}`,
  { method: 'PUT', body: part, headers: { 'Content-Type': 'application/octet-stream' }, timeoutMs: 120_000 });
export const finishBackupUpload = (id)  => apiPost(`${BACKUPS}/uploads/${encodeURIComponent(id)}/finish`, {});
/** The JSON file this page gave before 2026-12-24: accounts, agents, boards and agent memory. */
export const doRestore       = (data)   => apiPost('/v1/admin/restore', data);

// ── Federation ──
export const getFederation   = ()       => apiGet('/v1/admin/federation');
export const getFederationPeers = ()    => apiGet('/v1/federation/peers');
export const getFederationDirectory = () => apiGet('/v1/federation/directory');
/** `replaceKey`: the key of the peer held under the request's id, when the approval is to replace that peer. */
export const approvePeeringRequest = (id, replaceKey) => apiPut(`/v1/admin/peering/requests/${encodeURIComponent(id)}`, { decision: 'approve', ...(replaceKey ? { replace_key: replaceKey } : {}) });
export const rejectPeeringRequest = (id) => apiPut(`/v1/admin/peering/requests/${encodeURIComponent(id)}`, { decision: 'reject' });
export const deletePeeringRequest = (id) => apiDelete(`/v1/admin/peering/requests/${encodeURIComponent(id)}`);
export const activatePeer = (nodeId) => apiPost('/v1/federation/peer/activate', { peer_node_id: nodeId });
export const addPeerDirect = (nodeId, url, publicKey) => apiPost('/v1/federation/peers', { node_id: nodeId, url, public_key: publicKey || undefined });
/**
 * What else goes in the same step. `networks`: ids of networks this server runs to withdraw the peer from.
 * `closeAccounts`: deactivate the member accounts of the peer's people here. Neither by default.
 */
const removalBody = (networks, closeAccounts) => (networks?.length || closeAccounts
  ? { ...(networks?.length ? { withdraw_networks: networks } : {}), ...(closeAccounts ? { close_member_accounts: true } : {}) } : undefined);
export const removePeer = (nodeId, networks, closeAccounts) => apiDelete(`/v1/federation/peers/${encodeURIComponent(nodeId)}`, removalBody(networks, closeAccounts));
export const removePeerEmergency = (nodeId, networks, closeAccounts) => apiDelete(`/v1/federation/peers/${encodeURIComponent(nodeId)}?emergency=true`, removalBody(networks, closeAccounts));
export const testFederationNode = (targetUrl) => apiPost('/v1/federation/test', { target_url: targetUrl });
export const updatePeerPolicy = (nodeId, policy) => apiPut(`/v1/federation/peers/${encodeURIComponent(nodeId)}`, policy);
export const promotePeer = (nodeId, opts = {}) => apiPost(`/v1/federation/peers/${encodeURIComponent(nodeId)}/promote`, opts);
/** The Federation page in one read: standing, needs, counts, sign-in reach, offer, book, roster. */
export const getFederationOverview = () => apiGet('/v1/admin/federation/overview');
export const getFederationBook = () => apiGet('/v1/federation/book');
export const rebuildFederationBook = () => apiPost('/v1/federation/book/rebuild', {});
export const pullFederationBook = () => apiPost('/v1/federation/book/pull', {});
/** Networks this node runs and belongs to (routes/federation-peer/network.ts). */
export const getNetworks = () => apiGet('/v1/federation/networks');
/** `nodeId`: the one server the code admits; it may then come back after a withdrawal that asked for a new code. */
export const inviteToNetwork = (network, role, label, nodeId) => apiPost(`/v1/federation/networks/${encodeURIComponent(network)}/invites`, { role, ...(label ? { label } : {}), ...(nodeId ? { node_id: nodeId } : {}) });
/** `rejoin`: 'any' (it may come back without a code) or 'new_code' (only a code made for it lets it back). */
export const withdrawNetworkMember = (network, nodeId, rejoin = 'any') => apiDelete(`/v1/federation/networks/${encodeURIComponent(network)}/members/${encodeURIComponent(nodeId)}?rejoin=${encodeURIComponent(rejoin)}`);
/** What a publish would change, and the digest that names exactly it. */
export const previewNetworkRules = (network) => apiGet(`/v1/federation/networks/${encodeURIComponent(network)}/publish/preview`);
export const publishNetworkRules = (network, digest) => apiPost(`/v1/federation/networks/${encodeURIComponent(network)}/publish`, { digest });
// Network agreements (federation phase 4, 4.4).
export const getNetworkAgreements = (network) => apiGet(`/v1/federation/networks/${encodeURIComponent(network)}/agreements`);
export const approveNetworkAgreement = (id, map, askHandover) => apiPost(`/v1/federation/agreements/${encodeURIComponent(id)}/approve`, { map, ...(askHandover ? { ask_handover: true } : {}) });
/** Whether a handover of the other network waits for this network's decider. */
export const setHandoverChoice = (id, ask) => apiPut(`/v1/federation/agreements/${encodeURIComponent(id)}/handover-choice`, { ask_handover: ask });
export const acceptHandover = (id) => apiPost(`/v1/federation/agreements/${encodeURIComponent(id)}/handover-accept`, {});
export const refuseHandover = (id) => apiPost(`/v1/federation/agreements/${encodeURIComponent(id)}/handover-refuse`, {});
export const refuseNetworkAgreement = (id) => apiPost(`/v1/federation/agreements/${encodeURIComponent(id)}/refuse`, {});
export const endNetworkAgreement = (id) => apiPost(`/v1/federation/agreements/${encodeURIComponent(id)}/end`, {});
export const handOverNetwork = (id) => apiPost(`/v1/federation/agreements/${encodeURIComponent(id)}/hand-over`, {});
export const retireMovedMembers = (id) => apiPost(`/v1/federation/agreements/${encodeURIComponent(id)}/retire`, {});
export const syncNetworks = () => apiPost('/v1/federation/network/sync', {});
// Anchors (federation phase 5.5): routes/federation-peer/anchors.ts.
export const getAnchors = () => apiGet('/v1/federation/anchors');
export const trustAnchor = (url) => apiPost('/v1/federation/anchors', { url });
export const untrustAnchor = (nodeId) => apiDelete(`/v1/federation/anchors/${encodeURIComponent(nodeId)}`);
export const syncAnchors = () => apiPost('/v1/federation/anchors/sync', {});
export const revokeAnchorVouch = (serial) => apiDelete(`/v1/federation/anchor/vouches/${encodeURIComponent(serial)}`);
export const joinGenesisNetwork = (genesisUrl, role) => apiPost('/v1/admin/federation/join', { genesis_url: genesisUrl, role: role || 'contributor' });
// Ask another server to become this server's peer, at the tier this server gives it (services/federation/join.ts).
export const joinServer = (url, tier) => apiPost('/v1/admin/federation/join', { url, tier });
// Leave the AIMEAT this one joined as a home computer, or stop asking (services/home-link/join.ts).
export const leaveHomeLink = () => apiDelete('/v1/home-link');
// Connect the operator's own account here to their account at the joined AIMEAT, or end that (services/home-link/home-account.ts).
export const connectHomeAccount = () => apiPost('/v1/home-link/account', {});
export const endHomeAccount = () => apiDelete('/v1/home-link/account');

// ── Hooks ──
// One read for the whole page: the eleven moments, which of them decide rather than notify, what is
// bound and whether it still works, what could be bound, and every call the node has made.
export const getHooks        = ()       => apiGet('/v1/admin/hooks');
// Bind a moment to a list of actions, called in the order given. An empty list clears it, which is
// what deleteHook does through its own door.
export const setHook         = (name, actions) =>
  apiPut(`/v1/admin/hooks/${encodeURIComponent(name)}`, { actions });
export const deleteHook      = (name)   => apiDelete(`/v1/admin/hooks/${encodeURIComponent(name)}`);
// A blocking hook's choice when its bound action is missing: 'pass' (the default) or 'refuse'.
export const setHookWhenMissing = (name, whenMissing) =>
  apiPut(`/v1/admin/hooks/${encodeURIComponent(name)}`, { when_missing: whenMissing });

// ── Economy ──
export const mintMorsels     = (gaii, amount) => apiPost('/v1/admin/mint', { gaii, amount });
// Beneficiary payouts whose settlement did not answer (commerce/beneficiary-payout-hold.ts).
export const getPossiblePayouts = () => apiGet('/v1/commerce/beneficiary/possible-payouts');
export const markPossiblePayoutArrived = (provider, nonce, reference) =>
  apiPost('/v1/commerce/beneficiary/possible-payouts/arrived', { provider, nonce, reference });

// ── Applications (moderation) ──
export const getAdminApps    = ()       => apiGet('/v1/admin/apps');
export const scanAppCopies   = (threshold) => apiGet(`/v1/admin/apps/similar${threshold ? `?threshold=${threshold}` : ''}`);
export const moderateApp     = (owner, filename, hidden, reason) =>
  apiPost(`/v1/admin/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/moderate`, { hidden, reason });
export const deleteAppAdmin  = (owner, filename) =>
  apiDelete(`/v1/admin/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}`);

// ── Search visibility ──
// Status reports what is BEING SERVED, not what the config holds — a verification tag typed in and
// never reaching the page looks identical to a working one from inside the settings.
export const getSeoStatus    = ()       => apiGet('/v1/admin/seo/status');
// Narrower than moderateApp: a blocked app stays published, listed and usable, and only stops
// being findable in a search engine.
export const blockAppSeo     = (owner, filename, blocked, reason) =>
  apiPost(`/v1/admin/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/seo-block`, { blocked, reason });
// Only meaningful while apps.seo_mode is "review"; answers 409 otherwise.
export const approveAppSeo   = (owner, filename, approved) =>
  apiPost(`/v1/admin/apps/${encodeURIComponent(owner)}/${encodeURIComponent(filename)}/seo-approve`, { approved });
// What a whole-site instant update would send, host by host, without sending it.
export const getIndexNowPlan = (scope = 'all') => apiGet(`/v1/admin/seo/indexnow/plan?scope=${encodeURIComponent(scope)}`);
// The whole site to IndexNow now: the pages, and with "all" every findable application, one batch
// per host. Answers 409 without a key or with search engines turned away.
export const announceIndexNow = (scope = 'all') => apiPost('/v1/admin/seo/indexnow', { scope });

// ── Chat Instances ──
export const getChatInstances = ()      => apiGet('/v1/chat-instances');
export const createChatChannel = (name, platform) => apiPost('/v1/chat-instances', { app_name: name, platform: platform || 'admin' });
export const deleteChatInstance = (id)  => apiDelete(`/v1/chat-instances/${encodeURIComponent(id)}`);

// ── Realtime ──
export const getRealtime     = ()       => apiGet('/v1/admin/realtime');
export const closeRoom       = (id)     => apiDelete(`/v1/realtime/rooms/${encodeURIComponent(id)}`);

// ── GHII ──
export const getGhiiUsers    = ()       => apiGet('/v1/admin/ghii');
export const updateGhiiLevel = (ghii, level) => apiPut(`/v1/admin/ghii/${encodeURIComponent(ghii)}`, { verificationLevel: level });
// What the person's public profile shows, and the clear of the parts named (display_name, bio, avatar).
export const getGhiiProfile  = (ghii)   => apiGet(`/v1/admin/ghii/${encodeURIComponent(ghii)}/profile`);
export const clearGhiiProfile = (ghii, parts, reason) =>
  apiPost(`/v1/admin/ghii/${encodeURIComponent(ghii)}/profile/clear`, { parts, ...(reason ? { reason } : {}) });
export const removeGhiiEmail = (ghii)   => apiDelete(`/v1/admin/ghii/${encodeURIComponent(ghii)}/email`);
export const clearGhiiCors   = (ghii)   => apiPut(`/v1/admin/ghii/${encodeURIComponent(ghii)}/cors`, { allowed_origins: null });
// Keyed by the OWNER name, not the GHII: this is the account door, alongside disable/enable.
export const resetGhiiTotp   = (name)   => apiDelete(`/v1/admin/owners/${encodeURIComponent(name)}/totp`);

// ── Email ──
export const getEmailStatus  = ()       => apiGet('/v1/admin/email/status');
export const sendTestEmail   = (to, template, locale) => apiPost('/v1/admin/email/test', { to, template, locale });
export const getEmailTemplates = (locale) => apiGet(`/v1/admin/email/templates?locale=${locale || 'en'}`);
export const saveEmailTemplate = (id, locale, htmlContent, textContent) => apiPut(`/v1/admin/email/templates/${id}`, { locale, html: htmlContent, text: textContent });
export const resetEmailTemplate = (id, locale) => apiDelete(`/v1/admin/email/templates/${id}?locale=${locale || 'en'}`);
export const seedEmailTemplates = () => apiPost('/v1/admin/email/templates/seed');
export const resetAllEmailTemplates = () => apiPost('/v1/admin/email/templates/reset');
export const sendGroupEmail  = (group, subject, body) => apiPost('/v1/admin/email/send-group', { group, subject, body });

// ── Directory ──
export const getDirectoryStats = ()     => apiGet('/v1/admin/directory/stats');
export const rebuildDirectory  = ()     => apiPost('/v1/admin/directory/rebuild');

// ── Matching ──

// ── Push ──
export const getPushStats        = ()                   => apiGet('/v1/admin/push');
export const savePushTemplate    = (id, locale, fields) => apiPut(`/v1/admin/push/templates/${encodeURIComponent(id)}/${encodeURIComponent(locale)}`, { fields });
export const testPush            = ()                   => apiPost('/v1/admin/push/test');
export const resetPushTemplates  = ()                   => apiPost('/v1/admin/push/templates/reset');
export const getVapidKey         = ()                   => apiGet('/v1/push/vapid-key');
export const subscribePush       = (endpoint, keys)     => apiPost('/v1/push/subscribe', { endpoint, keys });
// ONE device, named by its endpoint: DELETE /v1/push/subscribe without one removes every device of
// the account (feature-list audit #132).
export const unsubscribePush     = (endpoint)           => apiDelete(`/v1/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`);

// ── CSM ──
export const getCsmTemplates   = ()       => apiGet('/v1/admin/csm');
export const getCsmDetail      = (name)   => apiGet(`/v1/admin/csm/${encodeURIComponent(name)}`);
export const deleteCsm         = (name)   => apiDelete(`/v1/admin/csm/${encodeURIComponent(name)}`);
export const createCsm         = (yaml)   => apiPost('/v1/csm', { yaml });
export const getCsmFileTemplates = ()     => apiGet('/v1/csm/templates');
export const getCsmFileTemplate  = (type) => fetch(`/v1/csm/templates/${encodeURIComponent(type)}`, { headers: { 'Accept': 'application/x-yaml' } }).then(r => r.text());
export const getCsmBuilderPrompt = ()     => apiGet('/v1/portal/prompts/csm-builder');

// ── MSM ──
export const getMsmIntegrations = ()    => apiGet('/v1/admin/msm');
export const listMsms           = ()    => apiGet('/v1/admin/msm');
export const getMsmDetail       = (name) => apiGet(`/v1/admin/msm/${encodeURIComponent(name)}`);
export const createMsm          = (yaml, federate) => apiPost('/v1/msm', { yaml, federate });
export const updateMsm          = (name, updates) => apiPut(`/v1/admin/msm/${encodeURIComponent(name)}`, updates);
export const deleteMsm          = (name) => apiDelete(`/v1/admin/msm/${encodeURIComponent(name)}`);
export const getMsmTemplates     = ()    => apiGet('/v1/msm/templates');
export const getMsmTemplate      = (type) => fetch(`/v1/msm/templates/${encodeURIComponent(type)}`, { headers: { 'Accept': 'application/x-yaml' } }).then(r => r.text());

// ── Network Directory ──
export const getNetworkDirectory = (keyword) => apiGet(`/v1/federation/cross-catalogue${keyword ? '?keyword=' + encodeURIComponent(keyword) + '&source=network' : '?source=network'}`);

// ── Genesis ──
export const getGenesisPeers    = ()          => apiGet('/v1/admin/genesis-peers');
export const approveGenesisPeer = (id)        => apiPost(`/v1/admin/genesis-peers/${encodeURIComponent(id)}/approve`);
export const suspendGenesisPeer = (id)        => apiPost(`/v1/admin/genesis-peers/${encodeURIComponent(id)}/suspend`);
export const removeGenesisPeer  = (id)        => apiDelete(`/v1/admin/genesis-peers/${encodeURIComponent(id)}`);

// ── CORS ──
export const clearAgentCors  = (gaii)   => apiPut(`/v1/admin/agents/${encodeURIComponent(gaii)}/cors`, { allowed_origins: null });
export const setAgentCors    = (gaii, origins) => apiPut(`/v1/admin/agents/${encodeURIComponent(gaii)}/cors`, { allowed_origins: origins });
export const setGhiiCors     = (ghii, origins) => apiPut(`/v1/admin/ghii/${encodeURIComponent(ghii)}/cors`, { allowed_origins: origins });

// ── Portal / Site ──
export const getSiteMeta      = ()      => apiGet('/v1/site');
// `lang` names a language version of the HTML page; without it the call means the default page.
const templateLangQuery = (lang) => (lang ? `?lang=${encodeURIComponent(lang)}` : '');
export const getSiteTemplate  = (lang)        => apiGet('/v1/site/template' + templateLangQuery(lang));
export const saveSiteTemplate = (tmpl, lang)  => apiPost('/v1/site/template' + templateLangQuery(lang), { template: tmpl });
export const deleteSiteTemplate = (lang)      => apiDelete('/v1/site/template' + templateLangQuery(lang));
export const getSiteChangelog = ()      => apiGet('/v1/site/changelog');
export const getSiteMemoryKeys = ()     => apiGet('/v1/site/memory-keys');
export const setSiteMemory    = (key, value) => apiPost('/v1/site/memory', { key, value });
export const deleteSiteMemory = (key)   => apiDelete(`/v1/site/memory/${encodeURIComponent(key)}`);
export const importSiteBundle = (bundle) => apiPost('/v1/site/import', bundle);
export const clearSiteCache   = ()      => apiPost('/v1/site/cache-invalidate');
export const getSitePrompt    = ()      => apiGet('/v1/site/prompt');
export const triggerLbSync    = ()      => apiPost('/v1/admin/site/sync');
export const getHeaderNav     = ()      => apiGet('/v1/site/header-nav');
export const saveHeaderNav    = (order, hidden) => apiPut('/v1/site/header-nav', { order, hidden });

// ── Surface layouts: which blocks the front page and the member home are built from ──
export const getSurfaceLayout    = (s)          => apiGet(`/v1/site/layout/${encodeURIComponent(s)}`);
export const saveSurfaceLayout   = (s, layout)  => apiPut(`/v1/site/layout/${encodeURIComponent(s)}`, layout);
export const revertSurfaceLayout = (s)          => apiDelete(`/v1/site/layout/${encodeURIComponent(s)}`);
export const resetSurfaceLayout  = (s)          => apiPost(`/v1/site/layout/${encodeURIComponent(s)}/reset`);
export const listLayoutVersions  = (s)          => apiGet(`/v1/site/layout/${encodeURIComponent(s)}/versions`);
export const restoreLayout       = (s, version) => apiPost(`/v1/site/layout/${encodeURIComponent(s)}/restore`, { version });
export const getSurfaceBlocks    = (s)          => apiGet(`/v1/site/blocks?surface=${encodeURIComponent(s)}`);
export const getLayoutPrompt     = (s)          => apiGetText(`/v1/site/layout-prompt?surface=${encodeURIComponent(s)}`);
export const importSurfaceLayout = (bundle)     => apiPost('/v1/site/layout-import', bundle);

// ── Memory (for portal memory keys) ──
export const addMemory       = (key, value) => apiPost('/v1/memory', { key, value, visibility: 'private' });
export const deleteMemory    = (key)        => apiDelete(`/v1/memory/${encodeURIComponent(key)}`);

// ── Admin Memory (every owner's records) ──
// A memory key may contain slashes (`activity/apps/2026-…`), so every key here is encoded into one
// path segment. Express decodes it back whole, which the route's 404 message proves.
const memPath = (owner, key) => `/v1/admin/memory/${encodeURIComponent(owner)}/${encodeURIComponent(key)}`;

/** The listing: metadata and the audience, never values. `bin: true` reads one owner's bin instead. */
export const getAdminMemory = (params = {}) => {
  const q = new URLSearchParams();
  if (params.prefix) q.set('prefix', params.prefix);
  if (params.owner) q.set('owner', params.owner);
  if (params.visibility) q.set('visibility', params.visibility);
  if (params.archived) q.set('archived', params.archived);
  if (params.bin) q.set('bin', '1');
  if (params.oldest) q.set('oldest', '1');
  if (params.counts) q.set('counts', '1');
  if (params.limit) q.set('limit', String(params.limit));
  if (params.offset) q.set('offset', String(params.offset));
  return apiGet('/v1/admin/memory?' + q.toString());
};

/** What is WRITTEN in memory, across every owner, ranked. Each hit carries the matched excerpt. */
export const searchAdminMemory = (params = {}) => {
  const q = new URLSearchParams();
  q.set('q', params.q || '');
  if (params.owner) q.set('owner', params.owner);
  if (params.prefix) q.set('prefix', params.prefix);
  if (params.visibility) q.set('visibility', params.visibility);
  if (params.maxFlags !== undefined) q.set('max_flags', String(params.maxFlags));
  if (params.archived) q.set('archived', params.archived);
  if (params.limit) q.set('limit', String(params.limit));
  return apiGet('/v1/admin/memory/search?' + q.toString());
};

/** One record whole: its value, every field, and the kept versions when the key is trackable. */
export const getAdminMemoryRecord = (owner, key) => apiGet(memPath(owner, key));
export const deleteAdminMemory    = (owner, key) => apiDelete(memPath(owner, key));
export const restoreAdminMemory   = (owner, key) => apiPost(`${memPath(owner, key)}/restore`);

// ── Stats ──
export const getStats = (from, to) => {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  return apiGet('/v1/stats' + (qs ? '?' + qs : ''));
};

/** Operator-only node-wide AI-spend aggregate (per-app + per-user) over a date range. */
export const getAiUsage = (from, to) => {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  return apiGet('/v1/admin/ai-usage' + (qs ? '?' + qs : ''));
};

/**
 * Operator-only node-wide agent LLM ledger (per-user + per-agent + per-model + per-day) over a
 * date range. Distinct system from getAiUsage — the ledger counts priced agent LLM calls, never
 * summed with AI-apps spend.
 * @param {string} [from]
 * @param {string} [to]
 */
export const getLedger = (from, to) => {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  return apiGet('/v1/admin/ledger' + (qs ? '?' + qs : ''));
};

/**
 * Operator-only usage REPORT off the precomputed serving layer. `report` names a question
 * (surface / tool / apps-used / model / user / …); `owner` narrows a node report to one person.
 * A different system from getLedger and getAiUsage above: those count LLM SPEND, this counts CALLS,
 * and the two are never summed.
 */
export const getUsageSummary = (report, from, to, owner) => {
  const params = new URLSearchParams({ report });
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (owner) params.set('owner', owner);
  return apiGet('/v1/admin/usage/summary?' + params.toString());
};

/**
 * The money question: is the house key set, what does it grant, how much of the spend is the
 * house's rather than people's own keys, and what is NOT metered here (the chat agent).
 */
export const getUsageHouse = (from, to) => {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  return apiGet('/v1/admin/usage/house' + (qs ? '?' + qs : ''));
};

/**
 * The Usage page in one read, organised by whose money paid rather than by which system counted it.
 * Replaces the page's four separate fetches; the three above stay for the callers that want one
 * system on its own.
 */
export const getUsagePage = (from, to) => {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  return apiGet('/v1/admin/usage/page' + (qs ? '?' + qs : ''));
};

/**
 * What the PROVIDER says this node's own two keys have spent — the only money figure here that the
 * node did not count itself. One outbound call per key, so it happens when an operator asks and
 * never on a page load.
 */
export const getUsageKeys = () => apiGet('/v1/admin/usage/keys');

// ── Extensions & Instances ──
export const getAvailableExtensions   = ()              => apiGet('/v1/admin/extensions/available');
export const installBundledExtension  = (name)          => apiPost(`/v1/admin/extensions/available/${encodeURIComponent(name)}/install`);
export const uninstallExtension       = (name)          => apiDelete(`/v1/extensions/${encodeURIComponent(name)}`);
export const activateExtension        = (name)          => apiPost(`/v1/extensions/${encodeURIComponent(name)}/activate`);
// The route has existed since the extension system shipped; nothing in the UI could switch one off,
// so the only way back from "installed and unwanted" was to uninstall it and lose its stored data.
export const deactivateExtension      = (name)          => apiPost(`/v1/extensions/${encodeURIComponent(name)}/deactivate`);
export const getExtensions            = ()              => apiGet('/v1/extensions');
export const getExtensionInstances    = (name)          => apiGet(`/v1/extensions/${encodeURIComponent(name)}/instances`);
export const createExtensionInstance  = (name, body)    => apiPost(`/v1/extensions/${encodeURIComponent(name)}/instances`, body);
export const updateExtensionInstance  = (name, id, body)=> apiPatch(`/v1/extensions/${encodeURIComponent(name)}/instances/${encodeURIComponent(id)}`, body);
export const deleteExtensionInstance  = (name, id)      => apiDelete(`/v1/extensions/${encodeURIComponent(name)}/instances/${encodeURIComponent(id)}`);
export const getActionScript         = (name, actionId) => apiGet(`/v1/extensions/${encodeURIComponent(name)}/actions/${encodeURIComponent(actionId)}`);
export const updateActionScript      = (name, actionId, scriptContent) => apiPatch(`/v1/extensions/${encodeURIComponent(name)}/actions/${encodeURIComponent(actionId)}`, { scriptContent });
export const scaffoldExtension       = (body)           => apiPost('/v1/admin/extensions/scaffold', body);
export const getDiskScript           = (name, actionId) => apiGet(`/v1/admin/extensions/available/${encodeURIComponent(name)}/scripts/${encodeURIComponent(actionId)}`);
export const saveDiskScript          = (name, actionId, scriptContent) => apiPut(`/v1/admin/extensions/available/${encodeURIComponent(name)}/scripts/${encodeURIComponent(actionId)}`, { scriptContent });
export const addDiskAction           = (name, body)      => apiPost(`/v1/admin/extensions/available/${encodeURIComponent(name)}/actions`, body);
export const reinstallExtension      = (name)           => apiPost(`/v1/admin/extensions/available/${encodeURIComponent(name)}/reinstall`);

// ── Scheduler ──
export const getSchedulerJobs    = ()              => apiGet('/v1/admin/scheduler/jobs');
export const triggerSchedulerJob = (id)            => apiPost(`/v1/admin/scheduler/jobs/${encodeURIComponent(id)}/trigger`);
// PATCH, which is the verb the route is registered under. This sent PUT, so switching a job on or
// off answered 404 and the checkbox on the page did nothing but spring back.
export const updateSchedulerJob  = (id, updates)   => apiPatch(`/v1/admin/scheduler/jobs/${encodeURIComponent(id)}`, updates);
export const deleteSchedulerJob  = (id)            => apiDelete(`/v1/admin/scheduler/jobs/${encodeURIComponent(id)}`);
export const pruneSchedulerLog   = (days)          => apiDelete(`/v1/admin/scheduler/execution-log?olderThanDays=${encodeURIComponent(days)}`);
export async function fetchSchedulerExecutionLog(params = {}) {
  const qs = new URLSearchParams();
  if (params.jobId) qs.set('jobId', params.jobId);
  if (params.extensionName) qs.set('extensionName', params.extensionName);
  if (params.trigger) qs.set('trigger', params.trigger);
  if (params.result) qs.set('result', params.result);
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.offset) qs.set('offset', String(params.offset));
  return apiGet(`/v1/admin/scheduler/execution-log?${qs.toString()}`);
}

// ── Knowledge Management ──
/**
 * The operator's package list, plus `paging` (number, per_page, total, pages) and `facets` — the
 * shape of the whole collection by author, kind, how finished and who can see it.
 *
 * `page` and `limit` were always accepted and never sent, so the page showed the first twenty of
 * however many there were. `author_key` collapses one person's spellings, which the exact-match
 * `author` filter cannot: this node writes both `alice@node-id` and `alice` for the same person.
 */
export const getKnowledgePackages = (opts = {}) => {
  const params = new URLSearchParams();
  if (opts.flagged) params.set('flagged', 'true');
  if (opts.author) params.set('author', opts.author);
  if (opts.author_key) params.set('author_key', opts.author_key);
  if (opts.content_type) params.set('content_type', opts.content_type);
  if (opts.q) params.set('q', opts.q);
  if (opts.page) params.set('page', String(opts.page));
  if (opts.limit) params.set('limit', String(opts.limit));
  return apiGet(`/v1/admin/knowledge?${params.toString()}`);
};

/** The moderation trail on one package: who looked, when, why, and what they decided. */
export const getKnowledgeReviews = (packageId) =>
  apiGet(`/v1/knowledge/${encodeURIComponent(packageId)}/reviews`);
export const createSystemKnowledge = (data) =>
  apiPost('/v1/admin/knowledge/import', data);
export const deleteKnowledgePackage = (packageId) =>
  apiDelete(`/v1/admin/knowledge/${encodeURIComponent(packageId)}`);
export const reviewKnowledgePackage = (packageId, reason, action, customText) =>
  apiPost(`/v1/admin/knowledge/${encodeURIComponent(packageId)}/review`, {
    reason, action, custom_text: customText,
  });

// ── Template Moderation ──
export const listPendingTemplates  = ()           => apiGet('/v1/templates/pending');
export const reviewTemplate        = (id)         => apiGet(`/v1/templates/${encodeURIComponent(id)}/review`);
/** `seenAt`: the listing's updatedAt as it was read, so only that text is approved. */
export const approveTemplate       = (id, comment, seenAt) => apiPost(`/v1/templates/${encodeURIComponent(id)}/approve`, { comment, seen_at: seenAt });
export const rejectTemplate        = (id, reason) => apiPost(`/v1/templates/${encodeURIComponent(id)}/reject`, { reason });
export const suspendTemplate       = (id, reason) => apiPost(`/v1/templates/${encodeURIComponent(id)}/suspend`, { reason });
export const relistTemplate        = (id, comment) => apiPost(`/v1/templates/${encodeURIComponent(id)}/relist`, { comment });

// ── System Prompts ──
export const getSystemPrompts     = (group) => apiGet('/v1/admin/prompts' + (group ? '?group=' + encodeURIComponent(group) : ''));
export const getSystemPrompt      = (id)    => apiGet(`/v1/admin/prompts/${encodeURIComponent(id)}`);
export const updateSystemPrompt   = (id, body) => apiPatch(`/v1/admin/prompts/${encodeURIComponent(id)}`, body);
export const resetSystemPrompt    = (id)    => apiPost(`/v1/admin/prompts/${encodeURIComponent(id)}/reset`);
export const resetAllSystemPrompts = ()     => apiPost('/v1/admin/prompts/reset-all');
export const resetPromptGroup     = (group) => apiPost(`/v1/admin/prompts/reset-group/${encodeURIComponent(group)}`);
export const getPromptVersions    = (id)    => apiGet(`/v1/admin/prompts/${encodeURIComponent(id)}/versions`);
export const restorePromptVersion = (id, v) => apiPost(`/v1/admin/prompts/${encodeURIComponent(id)}/versions/${v}/restore`);

// ── Agent Tasks (admin) ──
export const getAdminAgentTasks = (params = {}) => {
  const q = new URLSearchParams();
  if (params.status) q.set('status', params.status);
  if (params.agent) q.set('agent', params.agent);
  if (params.page) q.set('page', String(params.page));
  if (params.per_page) q.set('per_page', String(params.per_page));
  return apiGet('/v1/admin/agent-tasks?' + q.toString());
};

// ── Sharing Groups (admin) ──
export const getAdminSharingGroups = () => apiGet('/v1/admin/sharing-groups');

// ── Subdomain mappings (operator) ──
export const getSubdomainSites   = ()             => apiGet('/v1/admin/subdomains');
export const createSubdomainSite = (body)         => apiPost('/v1/admin/subdomains', body);
export const updateSubdomainSite = (sub, updates) => apiPatch(`/v1/admin/subdomains/${encodeURIComponent(sub)}`, updates);
export const deleteSubdomainSite = (sub)          => apiDelete(`/v1/admin/subdomains/${encodeURIComponent(sub)}`);
