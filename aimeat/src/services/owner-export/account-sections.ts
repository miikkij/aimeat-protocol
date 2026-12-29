/**
 * @file src/services/owner-export/account-sections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sections of a person's data export (GDPR Articles 15 and 20), one at a time. Moved
 *   from routes/owners/export.ts, where the route built the whole export as one object and sent it with
 *   one res.json(): on the largest account of a production node that string passed V8's limit of about
 *   a billion characters, and the export answered 500 after 108 seconds (2026-11-26). Each section is
 *   now yielded as soon as it is read, and a list that grows with the account (the memory records, the
 *   AI provenance records, the agents) is an ExportList read in pages, so neither the JSON route nor
 *   the ZIP job holds the whole account at once.
 *
 *   WHAT EACH SECTION HOLDS is unchanged from the route's version history (export.ts): the owner's and
 *   every agent's memory records (credentials masked, organism content named), work, transactions,
 *   board posts, consents with their audit trail, flags, file metadata, messages, disputes, the
 *   personal node, memberships, chat instances, and the sections of export-sections.ts and
 *   export-records.ts.
 *
 *   TWO SECTIONS ARE OPTIONAL. `memories` and `ai_provenance` are the largest lists an account holds;
 *   the background export writes them as NDJSON files of their own when the person chose them
 *   (services/owner-export/build.ts), and leaves them out of account.json. The JSON route keeps both.
 * @structure ExportList · ownerExportSections(deps, input) · memoryPages(...) · provenancePages(...)
 * @usage
 *   for await (const [key, value] of ownerExportSections(deps, { name, owner, reader, memories: true, provenance: true })) …
 * @version-history
 *   2026-12-29 — An agent on a computer the operator runs for the person has `on_hosted_computer` and no key, and that
 *     computer's own anchor is not among the agents (consumer accounts phase 9).
 *   2026-12-29 — The service records of an account on a node whose id is one word are in the file too
 *     (security review portion 90).
 *   2026-12-28 — A memory record says how long it lives (`ttl_hours`), so an import can keep its end (security
 *     review portion 88, part B).
 *   2026-12-28 — The flags on the person's content leave out a report on a message they sent (security review
 *     portion 85, A-8).
 *   2026-12-28 — A membership somebody made by a direct add says `added_directly` (security review portion 85, D-1).
 *   2026-12-28 — An agent's `flags_against` is the view `flags_against_content` has (flagView), so a decision's
 *     reason and time are in both (security review portion 85, H-7).
 *   v1.5.2 — 2026-12-27 — `ghii_flags_filed` holds the reports of an identity of the person that has no entry
 *     of its own in the file, with `filed_by` (security review portion 72, item 10).
 *   v1.5.1 — 2026-12-26 — The flags are the account's own, read by storage: the newest 20 of the node were
 *     read, and an older flag of the person was missing (security review portion 72, F-baa78e5a19).
 *   v1.5.0 — 2026-12-25 — The `structure_locks` section: the locks on the person's own records (Core 6.6).
 *   2026-12-25 — The `app_drafts` section (security review portion 60).
 *   v1.4.0 — 2026-12-25 — The `ecosystem_app_data` section: what the person's outside apps stored in their
 *     name (ecosystem-app-data.ts; security review, decisions of portions 53 and 54).
 *   v1.3.2 — 2026-12-23 — The verification history comes out through historyForExport(): without the value
 *     that tells two identity checks apart (security review portion 44, F-6f5e6dafa4).
 *   v1.3.1 — 2026-12-14 — An agent entry carries its public key, so a move with the move key makes the agent
 *     again with the same key (federation phase 4, 4.3).
 *   v1.3.0 — 2026-12-13 — Every store the account erasure deletes as the person's own is in the export
 *     (erased-store-records.ts, erased-store-tables.ts; erasure-map.ts names each erasure step's section
 *     or why it stays out), and `quotes`, which export-records.ts read and no section gave. An agent's
 *     `flags_against` no longer names who filed the flag (decisions 4 and 5 of the M4 security review).
 *     ExportList moved to export-list.ts and is re-exported here. The tables of the per-identity cascade
 *     of storage.deleteOwner too (erased-store-cascade.ts), with each agent's directives, activity
 *     counts, webhook deliveries and onboarding record.
 *   v1.2.0 — 2026-12-09 — The `app_spaces` section: every app the person owns (an organism's app
 *     included), with its space's keys and rows beside the memory lists and its files' metadata with
 *     the address of their bytes; a row says `mine` and never its author (app-spaces.ts; app space phase 5).
 *   v1.1.0 — 2026-12-08 — ownerMemoryPages ends with the account's workflow runs from the run table, in the
 *     shape of the memory records they were, so the export still carries every run (run-store.ts).
 *   v1.0.0 — 2026-11-26 — Moved from routes/owners/export.ts and made a generator
 *     (wish-owner-data-export-as-a-chosen-parts-background-job).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, WorkRecord, MemoryRecord, OwnerRecord } from '../../storage/interface.js';
import { calculateTrustScore } from '../trust/trust.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { onHostedComputers } from '../connector/registry.js';
import { storedAndPendingConsentAudit } from '../consent-audit/audit-buffer.js';
import { presentMemories } from '../classification/present-memory.js';
import type { ContentReader } from '../classification/reader.js';
import { memoryTarget } from '../classification/labels.js';
import { scopeOrganism } from '../classification/policy.js';
import { exportExtraSections, exportAgentMessages } from './internal/export-sections.js';
import { exportAccountRecords } from './internal/export-records.js';
import { hasServiceNamespace, serviceNamespaceOf } from '../../utils/service-namespace.js';
import { historyForExport } from '../account/verification-history.js';
import { ownerRunRecords } from '../workflow-authority/run-store.js';
import { appSpaceHead, ownedAppSpaces, spaceFilePages, spaceKeyPages, spaceRowPages } from './internal/app-spaces.js';
import { ExportList } from './internal/export-list.js';
import { recordSections } from './internal/erased-store-records.js';
import { flagView, tableSections } from './internal/erased-store-tables.js';
import { agentCascadeFields, cascadeSections } from './internal/erased-store-cascade.js';
import { appIdentitiesOf, ecosystemAppEntries, NODE_NOTES } from './internal/ecosystem-app-data.js';

export { ExportList };

export interface SectionDeps { storage: Storage; config: AimeatConfig }

export interface SectionInput {
  /** The account name (`alice`). */
  name: string;
  owner: OwnerRecord;
  /** Who reads: the classification reader the memory values pass (credentials masked). */
  reader: ContentReader;
  /** The owner's and the agents' memory records inline (the JSON route) or left out (the ZIP job). */
  memories: boolean;
  /** The AI provenance records inline (the JSON route) or left out (the ZIP job). */
  provenance: boolean;
}

/** Memory records read per page, and AI provenance records per page (the store's own ceiling). */
const MEMORY_PAGE = 200;
const PROVENANCE_PAGE = 500;

/** One work item this identity was to do, as the export shows it: the other side is the requester. */
function workProvidedView(w: WorkRecord) {
  return {
    tracking_code: w.trackingCode, action_id: w.actionId, status: w.status, requester_gaii: w.requesterGaii,
    cost: w.cost, rating: w.rating, created_at: w.createdAt, updated_at: w.updatedAt,
  };
}

/** One work item this identity asked for, as the export shows it: the other side is the provider. */
function workRequestedView(w: WorkRecord) {
  return {
    tracking_code: w.trackingCode, action_id: w.actionId, status: w.status, provider_gaii: w.providerGaii,
    cost: w.cost, rating: w.rating, created_at: w.createdAt, updated_at: w.updatedAt,
  };
}

/**
 * A memory record as the export shows it. `ttl_hours` counts from `created_at`, as in GET
 * /v1/memory/export, and is null for a record with no end: a file without the field is from before it.
 */
function memoryView(m: MemoryRecord) {
  // The person's identity checks come out without the value that tells two of them apart (F-6f5e6dafa4).
  return { key: m.key, value: historyForExport(m.key, m.value), visibility: m.visibility, tags: m.tags, version: m.version, ttl_hours: m.ttlHours ?? null, created_at: m.createdAt, updated_at: m.updatedAt };
}

/**
 * Every memory record of one namespace, a page at a time, through the one presentation of memory values
 * (classification reader + credential mask, TARGET-082). NO leave() (decided by Jouni 2026-09-30): this
 * is the person's legal right to their own data, so an organism's record held under their name or an
 * agent's comes out whatever its classification, and `organismKey` hears each such key. `skip` leaves
 * out keys another namespace already gave (the service namespace's copy of an own key).
 */
export async function* memoryPages(
  storage: Storage, reader: ContentReader, namespace: string,
  organismKey: (key: string) => void, skip?: ReadonlySet<string>, seen?: Set<string>,
): AsyncGenerator<ReturnType<typeof memoryView>> {
  let after: string | undefined;
  for (;;) {
    const page = await storage.listMemory(namespace, { limit: MEMORY_PAGE, ...(after !== undefined ? { after } : {}) });
    if (page.length === 0) return;
    after = page[page.length - 1].key;
    const kept = skip ? page.filter(r => !skip.has(r.key)) : page;
    for (const r of await presentMemories(reader, kept)) {
      if (scopeOrganism(memoryTarget(r.ownerGaii, r.key).scope)) organismKey(r.key);
      seen?.add(r.key);
      yield memoryView(r);
    }
    if (page.length < MEMORY_PAGE) return;
  }
}

/** The owner's own records, then the records this node's services keep for the account (a key the
 *  account's own namespace holds is shown once, from there), then the account's workflow runs. */
export async function* ownerMemoryPages(storage: Storage, reader: ContentReader, ghii: string, organismKey: (key: string) => void) {
  const own = new Set<string>();
  yield* memoryPages(storage, reader, ghii, organismKey, undefined, own);
  if (hasServiceNamespace(ghii)) yield* memoryPages(storage, reader, serviceNamespaceOf(ghii), organismKey, own);
  yield* runPages(reader, ghii, ownerRunRecords(storage, ghii), own);
}

/**
 * The account's workflow runs, as the memory records they were until they moved to the run table on
 * 2026-12-08 (services/workflow-authority/run-store.ts): the same key, value and times, through the same
 * presentation of memory values, so the export lists every run where it always did. A run whose memory
 * key the export gave already is not given twice.
 */
async function* runPages(reader: ContentReader, ghii: string, runs: AsyncIterable<MemoryRecord>, seen: Set<string>): AsyncGenerator<ReturnType<typeof memoryView>> {
  let page: MemoryRecord[] = [];
  const flush = async function* () {
    for (const r of await presentMemories(reader, page)) yield memoryView(r);
    page = [];
  };
  for await (const r of runs) {
    if (r.ownerGaii !== ghii || seen.has(r.key)) continue;
    page.push(r);
    if (page.length >= MEMORY_PAGE) yield* flush();
  }
  if (page.length) yield* flush();
}

/** Every AI provenance record of the account, newest first, by keyset pages (no count, no offset). */
export async function* provenancePages(storage: Storage, ghii: string) {
  let before: { generatedAt: string; id: string } | undefined;
  for (;;) {
    const { items } = await storage.listAiProvenance({ ownerGhii: ghii, limit: PROVENANCE_PAGE, noTotal: true, ...(before ? { before } : {}) });
    for (const r of items) {
      yield { id: r.id, principal: r.principal, content_hash: r.contentHash, generated_at: r.generatedAt, created_at: r.createdAt, record: r.record };
    }
    if (items.length < PROVENANCE_PAGE) return;
    const last = items[items.length - 1];
    before = { generatedAt: last.generatedAt, id: last.id };
  }
}

/**
 * The export's sections in the order the JSON route has always answered them. A value is plain data or
 * an ExportList. Sections that depend on an earlier one (the disputes on the agents' work) come after it,
 * and the generator reads each list to its end before it goes on, as every consumer does.
 */
export async function* ownerExportSections(deps: SectionDeps, input: SectionInput): AsyncGenerator<[string, unknown]> {
  const { storage } = deps;
  const { name, owner, reader } = input;
  const ghiiRecord = await storage.getGHIIByOwner(name);
  const ghii = ghiiRecord?.ghii;
  const organismKeys: string[] = [];
  const organismKey = (k: string): void => { organismKeys.push(k); };

  yield ['owner', { name: owner.name, display_name: owner.displayName, roles: owner.roles, created_at: owner.createdAt }];
  yield ['ghii', ghiiRecord ? {
    username: ghiiRecord.username, ghii: ghiiRecord.ghii, display_name: ghiiRecord.displayName, bio: ghiiRecord.bio,
    avatar: ghiiRecord.avatar, locale: ghiiRecord.locale, verification_level: ghiiRecord.verificationLevel,
    totp_enabled: ghiiRecord.totpEnabled,
    // NOTE: TOTP secret is intentionally excluded for security
    email_verified_at: ghiiRecord.emailVerifiedAt, verification_method: ghiiRecord.verificationMethod,
    magic_link_enabled: ghiiRecord.magicLinkEnabled, notification_email: ghiiRecord.notificationEmail,
    last_login_at: ghiiRecord.lastLoginAt, login_count: ghiiRecord.loginCount, trust_score: ghiiRecord.trustScore,
    morsel_balance: ghiiRecord.morselBalance, verified_attributes: ghiiRecord.verifiedAttributes,
    ftn_verified: ghiiRecord.ftnVerified, created_at: ghiiRecord.createdAt, updated_at: ghiiRecord.updatedAt,
  } : null];

  // ── The owner's OWN memory and files (via GHII) ── An owner session resolves to the GHII, so everything
  // a person writes themselves, and everything an app grant or an ecosystem token writes in their name,
  // lands under this identity and not under any agent's (v1.2.0 of the route, 2026-08-29).
  if (input.memories) yield ['memories', ghii ? new ExportList(() => ownerMemoryPages(storage, reader, ghii, organismKey)) : []];
  // Metadata only — the bytes are downloaded from their own endpoint, or come in the ZIP's files part.
  const ownFiles = ghii ? await storage.listStorageFiles(ghii) : [];
  yield ['storage_files', ownFiles.map(f => ({ key: f.key, mime_type: f.mimeType, size: f.size, visibility: f.visibility, created_at: f.createdAt }))];

  // ── The person's own work, under their GHII ── An action published in person and a request made in
  // person are filed under the GHII, not under an agent.
  const ownWorkProvided = ghii ? await storage.listWorkByProvider(ghii) : [];
  const ownWorkRequested = ghii ? await storage.listWorkByRequester(ghii) : [];
  const allWorkTrackingCodes = new Set<string>();
  for (const w of [...ownWorkProvided, ...ownWorkRequested]) allWorkTrackingCodes.add(w.trackingCode);
  yield ['work_provided', ownWorkProvided.map(workProvidedView)];
  yield ['work_requested', ownWorkRequested.map(workRequestedView)];

  // ── Agents ── Owner-invariant reads hoisted OUT of the per-agent loop (an O(agents×boards) fix):
  // boards with their posts load once, flags load once.
  // The anchor of a computer the operator runs is the operator's: its order is in the service records.
  const hosted = await onHostedComputers({ storage, config: deps.config }, name);
  const agents = (await loadOwnerAgents(storage, name)).filter(a => !hosted.anchors.has(a.name));
  const agentGaiis = agents.map(a => a.gaii);
  const allBoards = await storage.listBoards();
  const postsByBoard = new Map<string, Awaited<ReturnType<typeof storage.listPosts>>>();
  for (const board of allBoards) postsByBoard.set(board.id, await storage.listPosts(board.id, { limit: 10000 }));
  const identities = [name, ...(ghii ? [ghii] : []), ...agentGaiis];
  const flagsFiled = await storage.listFlagsFiledBy(identities);
  // A message has one receiver, so a report on one would name its reporter to the sender (moderation/tell-owner.ts).
  const flagsAgainst = (await storage.listFlagsOnContentOf(identities)).filter(f => f.targetType !== 'message');

  const agentEntry = async (agent: (typeof agents)[number]) => {
    const providerWork = await storage.listWorkByProvider(agent.gaii);
    const requesterWork = await storage.listWorkByRequester(agent.gaii);
    for (const w of providerWork) allWorkTrackingCodes.add(w.trackingCode);
    for (const w of requesterWork) allWorkTrackingCodes.add(w.trackingCode);
    const transactions = await storage.getTransactions(agent.gaii, 10000);
    const trust = await calculateTrustScore(agent.gaii, storage);
    const boardPosts = [];
    for (const board of allBoards) {
      for (const post of postsByBoard.get(board.id) ?? []) {
        if (post.authorGaii !== agent.gaii) continue;
        boardPosts.push({ board_id: post.boardId, post_id: post.id, title: post.title, body: post.body, category: post.category, tags: post.tags, reactions: post.reactions, reply_to: post.replyTo, created_at: post.createdAt });
      }
    }
    const consentsGranted = await storage.listConsents(agent.gaii);
    // With the entries that wait in the write buffer, as GET /v1/consent/audit has them (e2e-owner-export).
    const consentAudit = await storedAndPendingConsentAudit(storage, [agent.gaii]);
    const files = await storage.listStorageFiles(agent.gaii);
    const subscriptions = await storage.listSubscriptionsByAgent(agent.gaii);
    return {
      gaii: agent.gaii, display_name: agent.displayName, description: agent.description,
      // The agent's public key: a move with the person's move key makes the agent again with it (federation phase 4).
      // The key of one on a computer the operator runs is on the operator's disk, so it does not go along.
      public_key: hosted.agents.has(agent.name) ? '' : agent.publicKey,
      ...(hosted.agents.has(agent.name) ? { on_hosted_computer: true } : {}),
      capabilities: agent.capabilities, default_scopes: agent.defaultScopes, trust,
      // The morsel balance lives on the owner GHII (agent balances are always 0 in the morsel economy).
      morsel_balance: ghiiRecord?.morselBalance ?? 0,
      created_at: agent.createdAt, last_seen: agent.lastSeen,
      ...(input.memories ? { memories: new ExportList(() => memoryPages(storage, reader, agent.gaii, organismKey)) } : {}),
      work_provided: providerWork.map(workProvidedView),
      work_requested: requesterWork.map(workRequestedView),
      transactions: transactions.map(t => ({ id: t.id, type: t.type, amount: t.amount, counterparty_gaii: t.counterpartyGaii, tracking_code: t.trackingCode, timestamp: t.timestamp })),
      board_posts: boardPosts,
      consents_granted: consentsGranted.map(c => ({ id: c.id, data_pattern: c.dataPattern, recipient: c.recipient, purpose: c.purpose, scope: c.scope, expires: c.expires, status: c.status, granted_at: c.grantedAt, revoked_at: c.revokedAt })),
      consent_audit: consentAudit.map(a => ({ consent_id: a.consentId, accessor_gaii: a.accessorGaii, memory_key: a.memoryKey, action: a.action, allowed: a.allowed, timestamp: a.timestamp })),
      flags_filed: flagsFiled.filter(f => f.flaggedBy === agent.gaii).map(f => ({ id: f.id, target_type: f.targetType, target_id: f.targetId, reason: f.reason, description: f.description, status: f.status, created_at: f.createdAt })),
      // Never who filed the flag: the reason, description, status and time are the person's to know, and
      // so is a decision's reason; the reporter is not (decision 5 of the M4 security review, 2026-12-13).
      flags_against: flagsAgainst.filter(f => f.targetType === 'agent' && f.targetId === agent.gaii).map(flagView),
      storage_files: files.map(f => ({ key: f.key, mime_type: f.mimeType, size: f.size, visibility: f.visibility, created_at: f.createdAt })),
      board_subscriptions: subscriptions.map(s => ({ board_id: s.boardId, callback_url: s.callbackUrl, filters: s.filters, created_at: s.createdAt })),
      messages: await exportAgentMessages(storage, agent.gaii),
      ...await agentCascadeFields(storage, agent.gaii),
    };
  };
  yield ['agents', new ExportList(async function* () { for (const a of agents) yield await agentEntry(a); })];

  // ── Disputes (via the work tracking codes gathered above) ──
  const ownerDisputes = (await storage.listAllDisputes()).filter(d => agentGaiis.includes(d.openedBy) || allWorkTrackingCodes.has(d.trackingCode));
  const disputes = [];
  for (const d of ownerDisputes) {
    const log = await storage.getDisputeAuditLog(d.id);
    disputes.push({
      id: d.id, tracking_code: d.trackingCode, status: d.status, opened_by: d.openedBy, reason: d.reason, ruling: d.ruling,
      created_at: d.createdAt, updated_at: d.updatedAt,
      audit_log: log.map(e => ({ sequence: e.sequence, event: e.event, actor: e.actor, timestamp: e.timestamp, data: e.data })),
    });
  }
  yield ['disputes', disputes];

  // ── Personal node, its push subscriptions and notification preferences ──
  const personalNode = await storage.getPersonalNodeByOwner(name);
  let personalPushSubscriptions: unknown[] = [];
  let personalNodeData: Record<string, unknown> | null = null;
  if (personalNode) {
    personalNodeData = {
      node_id: personalNode.nodeId, anchor_node_id: personalNode.anchorNodeId, status: personalNode.status,
      agent_gaiis: personalNode.agentGaiis, last_seen: personalNode.lastSeen, mailbox_quota_bytes: personalNode.mailboxQuotaBytes,
      mailbox_used_bytes: personalNode.mailboxUsedBytes, visibility: personalNode.visibility,
      created_at: personalNode.createdAt, updated_at: personalNode.updatedAt,
    };
    personalPushSubscriptions = (await storage.listPersonalPushSubscriptions(personalNode.nodeId))
      .map(s => ({ id: s.id, endpoint: s.endpoint, failure_count: s.failureCount, created_at: s.createdAt, last_used_at: s.lastUsedAt }));
    const prefs = await storage.getNotificationPreferences(personalNode.nodeId);
    if (prefs) {
      personalNodeData.notification_preferences = {
        enabled: prefs.enabled, channels: prefs.channels, notify_types: prefs.notifyTypes,
        cooldown_minutes: prefs.cooldownMinutes, quiet_hours_utc: prefs.quietHoursUtc, email: prefs.email,
      };
    }
  }
  yield ['personal_node', personalNodeData];
  yield ['personal_push_subscriptions', personalPushSubscriptions];
  const pushSub = await storage.getPushSubscription(name);
  yield ['push_subscription', pushSub ? { endpoint: pushSub.endpoint, created_at: pushSub.createdAt, last_used_at: pushSub.lastUsedAt } : null];
  // The structure locks on the person's own records, which go with the account (Core 6.6).
  yield ['structure_locks', (await storage.listAccountSchemas(name)).map(l => ({
    key: l.keyPattern, apply_to: l.applyTo, schema_mode: l.schemaMode, schema: l.schemaJson, semantic_context: l.semanticContext ?? null,
    locked_by: l.lockedBy, set_at: l.setAt, updated_at: l.updatedAt,
  }))];

  // ── Organism memberships ── Rows are written under the bare owner name and read by GHII too, so both
  // alphabets are read (2026-09-08, e2e-owner-export).
  const memberships: unknown[] = [];
  if (ghii) {
    const byGhii = await storage.listMembershipsByGhii(ghii);
    const byName = await storage.listMembershipsByGhii(name);
    const seen = new Set(byGhii.map(m => m.organismId));
    for (const mem of [...byGhii, ...byName.filter(m => !seen.has(m.organismId))]) {
      const organism = await storage.getOrganism(mem.organismId);
      memberships.push({ organism_id: mem.organismId, organism_name: organism?.name ?? null, role: mem.role, status: mem.status, joined_at: mem.joinedAt, invited_by: mem.invitedBy, ...(mem.addedDirectly ? { added_directly: true } : {}) });
    }
  }
  yield ['organism_memberships', memberships];

  const chats = await storage.listChatInstances({ ownerName: name });
  yield ['chat_instances', chats.map(c => ({ id: c.id, platform: c.platform, app_name: c.appName, ghii: c.ghii, is_anonymous: c.isAnonymous, created_at: c.createdAt, last_seen: c.lastSeen }))];

  // POST /v1/flags stamps flaggedBy with the bare account name on an owner session, so both are read.
  // A report by an identity of theirs that has no entry of its own in the file (an agent removed since)
  // is here too, with `filed_by`: the text is the person's, and nothing else in the file holds it.
  const apps = ghii ? await appIdentitiesOf(storage, name, ghii) : [];
  const listedElsewhere = new Set([...agentGaiis, ...apps.map(a => a.geai)]);
  yield ['ghii_flags_filed', ghii ? flagsFiled.filter(f => !listedElsewhere.has(f.flaggedBy))
    .map(f => ({
      id: f.id, target_type: f.targetType, target_id: f.targetId, reason: f.reason, description: f.description, status: f.status, created_at: f.createdAt,
      ...(f.flaggedBy === ghii || f.flaggedBy === name ? {} : { filed_by: f.flaggedBy }),
    })) : []];

  // ── Published apps, outside-account connections (never the credential), the apps taken ──
  const extra = await exportExtraSections(storage, ghii, agentGaiis);
  yield ['published_apps', extra.published_apps];
  yield ['app_drafts', extra.app_drafts];
  // ── The app spaces the person owns (app-spaces.ts): each app's own keys, files and rows, an
  // organism's app included. The keys and rows go inline with the memory lists; the ZIP job writes
  // them as NDJSON files and the files' bytes (build.ts), and account.json lists the files.
  yield ['app_spaces', ghii ? new ExportList(async function* () {
    for await (const app of ownedAppSpaces(storage, ghii)) {
      yield {
        ...appSpaceHead(app),
        ...(input.memories ? { keys: new ExportList(() => spaceKeyPages(storage, app.appId)) } : {}),
        files: new ExportList(() => spaceFilePages(storage, deps.config.baseUrl, app.appId)),
        ...(input.memories ? { rows: new ExportList(() => spaceRowPages(storage, app.appId, ghii)) } : {}),
      };
    }
  }) : []];
  if (input.provenance) yield ['ai_provenance', ghii ? new ExportList(() => provenancePages(storage, ghii)) : []];
  yield ['connections', extra.connections];
  yield ['app_purchases', extra.app_purchases];

  // ── Message threads, contacts, bookkeeping, outbound mail, agent tasks and the account's other records ──
  const records = ghii ? await exportAccountRecords(storage, ghii, [ghii, ...agentGaiis], name) : null;
  for (const key of ['message_threads', 'contacts', 'companies', 'invoices', 'quotes', 'vouchers', 'fiscal_years', 'outbound_contacts',
    'outbound_messages', 'agent_tasks', 'scheduled_jobs', 'capabilities', 'package_instances', 'help_questions',
    'sharing_groups', 'group_shares', 'ai_decisions', 'account_events'] as const) {
    yield [key, records?.[key] ?? []];
  }

  // ── Every other store the account erasure deletes as the person's own (erasure-map.ts names each
  // step's section, or why it stays out): records in platform namespaces, then the person's own tables.
  if (ghii) {
    const who = { name, ghii, agents: agentGaiis };
    yield* recordSections(deps, who);
    yield* tableSections(storage, who, flagsAgainst);
    yield* cascadeSections(deps, who, reader, { all: allBoards, postsByBoard });
    // What the person's outside apps stored under their own identities, the removed ones included
    // (ecosystem-app-data.ts). The ZIP job writes their memory records as NDJSON files (build.ts).
    yield ['ecosystem_app_data', new ExportList(() => ecosystemAppEntries(storage, {
      apps, reader, postsByBoard, flagsFiled,
      ...(input.memories ? { memories: geai => memoryPages(storage, reader, geai, organismKey, NODE_NOTES) } : {}),
    }))];
  }

  // Organism content is in this export because it is the person's own data; the file carries content an
  // organism classified, so it says which keys (decided 2026-09-30). The keys are known once every
  // memory list above was read.
  if (organismKeys.length) {
    yield ['classified_organism_content', {
      count: organismKeys.length, keys: organismKeys,
      note: 'This export includes records of organisms you belong to that you or your agents hold, whatever their classification, because they are your own data. Organism content may be classified: keep the file as carefully as the organism asks.',
    }];
  }
  yield ['exported_at', new Date().toISOString()];
}
