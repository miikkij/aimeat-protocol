/**
 * @file src/services/owner-export/internal/erased-store-cascade.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sections of a person's data export that come from the tables the per-identity
 *   cascade of storage.deleteOwner deletes as the person's own and the export did not carry until
 *   2026-12-13 (decision 4 of the M4 security review, second round): what the person did in person
 *   and not through an agent (transactions, board posts and subscriptions, the consent audit), the
 *   boards and actions they or their agents own, their agent defaults, kept prior versions of their
 *   records, the counts the node keeps of their records (totals, who wrote to them, value signals,
 *   daily data and AI use), the classification labels and the classification audit of their content,
 *   the publish history and delegations of their own outside accounts, their ecosystem apps and
 *   automation recipes, the cortexes they installed, the OAuth consents they gave, and their personal
 *   node's mailbox. erasure-map.ts names every cascade table with its section or the reason it stays out.
 *
 *   WHAT STAYS OUT. A credential: a cortex's activation artifacts are not secrets but its code and
 *   manifest are served by the cortex's own endpoint, so only its facts are here; an ecosystem app's
 *   public key is public. A prior version of a record passes the same presentation as the live record
 *   (presentMemories: the classification reader and the credential mask), so a key that was once
 *   stored never comes out through its history.
 *
 *   SIZE. The prior versions, the write counts, the value signals and the classification audit grow
 *   with the account, so each is an ExportList read in keyset pages.
 * @structure cascadeSections(deps, who, reader, boards) · historyPages · handPages · valuePages · auditPages
 * @usage for await (const [key, value] of cascadeSections(deps, who, reader, boards)) yield [key, value];
 * @version-history
 *   2026-12-26 — ghii_consent_audit has an entry once also while it is being written (security review
 *     portion 72).
 *   2026-12-25 — content_labels has both labels of a key that a file and a record share, also at the end of a
 *     page (security review portion 59, F-4dfe377b3f).
 *   2026-12-25 — publish_history has the person's posts, with their text, on a channel they disconnected.
 *   2026-12-25 — publish_history and connection_delegations have what the person's outside apps made and
 *     connected (security review portion 55, change-prover).
 *   2026-12-25 — publish_history has the person's posts that wait on another person's account (security
 *     review, decisions of portions 53 and 54).
 *   2026-12-25 — historyPages is exported and takes `skip`, for what the person's outside apps stored
 *     (ecosystem-app-data.ts; security review, decisions of portions 53 and 54).
 *   2026-12-25 — ecosystem_subscriptions: what the person's ecosystem apps are told about (security review
 *     portion 54, C5).
 *   v1.0.0 — 2026-12-13 — Initial (decision 4 of the M4 security review: the cascade's tables).
 */
import type { AimeatConfig } from '../../../config.js';
import type { BoardPostRecord, BoardRecord, ContentLabelKind, MemoryRecord, Storage } from '../../../storage/interface.js';
import type { ContentReader } from '../../classification/reader.js';
import { presentMemories } from '../../classification/present-memory.js';
import { storedAndPendingConsentAudit } from '../../consent-audit/audit-buffer.js';
import { listSubscriptions } from '../../ecosystem/events.js';
import { ExportList } from './export-list.js';
import type { WhoExports } from './erased-store-tables.js';

/** Rows per page of the lists that grow with the account. */
const PAGE = 500;

/** The node's boards and their posts, read once by account-sections.ts. */
export interface BoardsRead {
  all: BoardRecord[];
  postsByBoard: Map<string, BoardPostRecord[]>;
}

/** Every kept prior version of one namespace, through the presentation of memory values; `skip` leaves keys out. */
export async function* historyPages(storage: Storage, reader: ContentReader, owner: string, skip?: ReadonlySet<string>) {
  let after: { key: string; version: number } | undefined;
  for (;;) {
    const rows = await storage.listMemoryHistoryOfOwner(owner, { limit: PAGE, ...(after ? { after } : {}) });
    const asRecords = rows.map(r => ({
      key: r.key, ownerGaii: r.ownerGaii, value: r.value, visibility: 'private', tags: [], ttlHours: null,
      version: r.version, createdAt: r.recordedAt, updatedAt: r.recordedAt,
    }) as MemoryRecord);
    const shown = await presentMemories(reader, asRecords);
    for (let i = 0; i < shown.length; i++) {
      if (skip?.has(shown[i].key)) continue;
      const r = rows.find(x => x.key === shown[i].key && x.version === shown[i].version);
      yield { owner, key: shown[i].key, version: shown[i].version, value: shown[i].value, actor: r?.actor ?? null, event: r?.event ?? null, recorded_at: shown[i].updatedAt };
    }
    if (rows.length < PAGE) return;
    const last = rows[rows.length - 1];
    after = { key: last.key, version: last.version };
  }
}

/** Who wrote to each record of one namespace, and how often: the node's write tally of it. */
async function* handPages(storage: Storage, owner: string) {
  let after = { key: '', writer: '' };
  for (;;) {
    const rows = await storage.listMemoryWriteTally({ ownerGaii: owner, limit: PAGE, after });
    for (const r of rows) yield r;
    if (rows.length < PAGE) return;
    const last = rows[rows.length - 1];
    after = { key: last.key, writer: last.writerPrincipal };
  }
}

/** The value signals of one namespace's records (who made each, its revisions and corrections). */
async function* valuePages(storage: Storage, owner: string) {
  let afterKey = '';
  for (;;) {
    const rows = await storage.listValueKeys({ ownerGaii: owner, limit: PAGE, afterKey });
    for (const r of rows) yield r;
    if (rows.length < PAGE) return;
    afterKey = rows[rows.length - 1].key;
  }
}

/** The classification audit of the person's content (every identity of theirs), newest first. */
async function* auditPages(storage: Storage, identities: string[]) {
  let before: { lastAt: string; id: string } | undefined;
  for (;;) {
    const rows = await storage.listClassificationAudit({ ownerGaiis: identities, limit: 1000, ...(before ? { before } : {}) });
    for (const r of rows) yield r;
    if (rows.length < 1000) return;
    const last = rows[rows.length - 1];
    before = { lastAt: last.lastAt, id: last.id };
  }
}

/** The classification labels on content under one identity, by key pages. */
async function contentLabels(storage: Storage, identities: string[]) {
  const out = [];
  for (const scope of identities) {
    // Both sort columns: a file and a record can have the same key, and a page can end between them.
    let last: { after: string; afterKind: ContentLabelKind } | undefined;
    for (;;) {
      const rows = await storage.listContentLabels({ scope, limit: PAGE, ...last });
      out.push(...rows);
      if (rows.length < PAGE) break;
      const { key, kind } = rows[rows.length - 1];
      last = { after: key, afterKind: kind };
    }
  }
  return out;
}

/** Every row of an offset-paged list. */
async function allPages<T>(read: (page: { limit: number; offset: number }) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const rows = await read({ limit: PAGE, offset: out.length });
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/**
 * The publish history and delegations of the accounts these identities of the person connected, their
 * posts that wait on another person's account, and their posts on a channel they have disconnected.
 */
async function connectionHistory(storage: Storage, principals: string[]) {
  const ids: string[] = [];
  for (const principal of principals) for (const c of await storage.listConnections({ principal })) ids.push(c.id);
  const attempts = [];
  const delegations = [];
  for (const id of ids) {
    delegations.push(...await storage.listDelegations(id));
    for (const a of await storage.listPublishAttempts({ connectionId: id })) {
      attempts.push({ ...a, metrics: await storage.listPublishMetrics(a.id) });
    }
  }
  // Two more hold a text of theirs: a post that waits on another person's account, until that person
  // answers, and a post on a channel of their own that they have disconnected since (`caption`).
  for (const publisher of principals) {
    for (const a of await storage.listPublishAttempts({ publisher })) {
      if (ids.includes(a.connectionId)) continue;
      if (a.status === 'held' || a.status === 'queued') attempts.push({ ...a, metrics: [] });
      else if (a.caption) attempts.push({ ...a, metrics: await storage.listPublishMetrics(a.id) });
    }
  }
  return { attempts, delegations };
}

/**
 * The per-agent additions: the agent's directives, its activity counts, its webhook deliveries and
 * its onboarding record. account-sections.ts spreads these into each agent's entry.
 */
export async function agentCascadeFields(storage: Storage, gaii: string) {
  return {
    directives: await storage.getAgentDirectives(gaii),
    activity: await storage.getActivityHistory(gaii, { days: 36_500, granularity: 'daily' }),
    // The delivery log is pruned to a fixed count per agent, so one read holds it.
    webhook_deliveries: await storage.listDeliveryLog(gaii, 10_000),
    onboarding: await storage.getOnboarding(gaii),
  };
}

/** The cascade-table sections, in a fixed order. */
export async function* cascadeSections(
  deps: { storage: Storage; config: AimeatConfig }, who: WhoExports, reader: ContentReader, boards: BoardsRead,
): AsyncGenerator<[string, unknown]> {
  const { storage } = deps;
  const identities = [who.ghii, ...who.agents];

  // What the person did in person, under their GHII (each agent's own is in its entry).
  yield ['ghii_transactions', (await storage.getTransactions(who.ghii, 10_000)).map(t => ({
    id: t.id, type: t.type, amount: t.amount, counterparty_gaii: t.counterpartyGaii, tracking_code: t.trackingCode, timestamp: t.timestamp,
  }))];
  const posts = [];
  for (const board of boards.all) {
    for (const p of boards.postsByBoard.get(board.id) ?? []) {
      if (p.authorGaii === who.ghii) posts.push({ board_id: p.boardId, post_id: p.id, title: p.title, body: p.body, category: p.category, tags: p.tags, reactions: p.reactions, reply_to: p.replyTo, created_at: p.createdAt });
    }
  }
  yield ['ghii_board_posts', posts];
  yield ['ghii_board_subscriptions', (await storage.listSubscriptionsByAgent(who.ghii)).map(s => ({ board_id: s.boardId, callback_url: s.callbackUrl, filters: s.filters, created_at: s.createdAt }))];
  yield ['ghii_consent_audit', (await storedAndPendingConsentAudit(storage, [who.ghii])).map(a => ({
    consent_id: a.consentId, accessor_gaii: a.accessorGaii, memory_key: a.memoryKey, action: a.action, allowed: a.allowed, timestamp: a.timestamp,
  }))];

  // What they own: boards (the posts others wrote on them stay out, as on any board), published actions.
  const owned = [];
  for (const id of identities) owned.push(...(await storage.listBoards({ ownerGaii: id })));
  yield ['boards_owned', owned];
  const actions = [];
  for (const id of [who.ghii, who.name, ...who.agents]) actions.push(...await storage.listActionsByProvider(id));
  yield ['actions_published', actions];
  yield ['agent_defaults', await storage.getOwnerAgentDefaults(who.ghii)];

  // Their records' kept prior versions and the counts the node keeps of them.
  yield ['memory_history', new ExportList(async function* () { for (const id of identities) yield* historyPages(storage, reader, id); })];
  const totals = [];
  for (const id of identities) totals.push({ owner: id, ...(await storage.getMemoryTotals(id)) });
  yield ['memory_totals', totals];
  yield ['memory_hands', new ExportList(async function* () { for (const id of identities) yield* handPages(storage, id); })];
  yield ['value_signals', new ExportList(async function* () { for (const id of identities) yield* valuePages(storage, id); })];
  yield ['value_daily', await storage.sumValueDaily({ ownerGhii: who.ghii }, ['day', 'signal', 'producer', 'family', 'orgId', 'wsId'])];
  yield ['data_daily', await storage.sumDataDaily({ ownerGhii: who.ghii }, ['day', 'kind', 'source', 'direction', 'sizeBucket', 'level', 'contentClass'])];
  yield ['ai_usage_daily', await storage.queryUsageDaily({ ownerGhii: who.ghii })];

  // The classification of their content: its labels and who read it.
  yield ['content_labels', await contentLabels(storage, identities)];
  yield ['classification_audit', new ExportList(() => auditPages(storage, identities))];

  // Their outside accounts' publish history, their ecosystem apps, cortexes and OAuth consents.
  const apps = await storage.getEcosystemAppsByOwner(who.name);
  const history = await connectionHistory(storage, [...identities, ...apps.map(a => a.geai)]);
  yield ['publish_history', history.attempts];
  yield ['connection_delegations', history.delegations];
  yield ['ecosystem_apps', apps];
  yield ['ecosystem_recipes', await storage.listAutomationRecipesByOwner(who.name)];
  yield ['ecosystem_subscriptions', await listSubscriptions(storage, deps.config.nodeId, who.ghii)];
  const cortexes = [];
  for (const by of [who.ghii, who.name]) {
    for (const c of await storage.listCortexExtensions({ installedBy: by, lean: true })) {
      cortexes.push({ name: c.name, version: c.version, description: c.description, author: c.author, status: c.status, visibility: c.visibility, installed_by: c.installedBy, installed_at: c.installedAt, activated_at: c.activatedAt ?? null });
    }
  }
  yield ['cortexes_installed', cortexes];
  yield ['oauth_approvals', await allPages(p => storage.listOAuthApprovalsByOwner(who.name, p))];
  const node = await storage.getPersonalNodeByOwner(who.name);
  yield ['mailbox_items', node ? await storage.listMailboxItems(node.nodeId) : []];
}
