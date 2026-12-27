/**
 * @file test/unit/owner-export-erased-stores.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's data export carries every store the account erasure deletes as the person's
 *   own (decision 4 of the M4 security review, 2026-12-13), over a real SQLite storage and the export's
 *   own section generator (account-sections.ts): one fixture per store, and another person's row beside
 *   it that must stay out. No credential leaves (a sealed key, a token, a DNS verification token, a
 *   card page id, a reservation nonce). A flag on the person's agent or content keeps its reason and
 *   never names who filed it (decision 5). Every step of services/owner/erasure.ts is named in
 *   erasure-map.ts, and every section that list names is in the export.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-erased-stores.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-26 — The steps are read from both files of the erasure that hold them.
 *   v1.1.0 — 2026-12-13 — The storage cascade's tables: every `DELETE FROM` of the SQLite cascade files is
 *     named in CASCADE_TABLES_IN_EXPORT, its sections are in the export, and a credential record's
 *     earlier version comes out masked.
 *   v1.0.0 — 2026-12-13 — Initial (decisions 4 and 5 of the M4 security review; coherence C11 and C12).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OwnerRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import { ERASURE_STEPS_IN_EXPORT, CASCADE_TABLES_IN_EXPORT } from '../../src/services/owner-export/erasure-map.js';
import { ERASED_ACCOUNT_RECORDS } from '../../src/storage/erased-account-records.js';
import { appKeySegment } from '../../src/services/app-record/record-keys.js';
import { APP_FEEDBACK_SPEC } from '../../src/services/app/feedback.js';
import { NS_ENTITLEMENT } from '../../src/services/metered/entitlements.js';
import { ledgerKey } from '../../src/services/operator-services-record/ledger.js';
import { heldMemoryKey } from '../../src/services/publish-requests/public-update-types.js';

const SQLITE_PATH = `./test/.owner-export-erased-stores-${process.pid}.db`;
const NODE = 'ai-node';
const RUN = randomUUID().slice(0, 8);
const ALICE = `alice${RUN}`;
const BOB = `bob${RUN}`;
const ALICE_GHII = `${ALICE}@${NODE}`;
const BOB_GHII = `${BOB}@${NODE}`;
const CAROL_GHII = `carol${RUN}@${NODE}`;
const AGENT = `star#${ALICE_GHII}`;
const APP = `${ALICE}/shop.html`;
const BOB_APP = `${BOB}/game.html`;
/** Values that are credentials or secrets: none may appear anywhere in the export. */
const SECRETS = ['INSTANCE-SECRET-CIPHERTEXT', 'OLD-CIPHERTEXT-', 'SEALED-STORE-KEY','SEALED-MCP-CREDENTIAL', 'push-token-secret', 'push-auth-secret', 'aimeat-verify=dns-secret', 'cs_card_page_secret', 'reservation-nonce-secret'];

let storage: Storage;
let config: AimeatConfig;
let exported: Record<string, unknown> = {};
let text = '';

const now = () => new Date().toISOString();
const rec = (owner: string, key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
});
const sys = `system@${NODE}`;
const section = <T = unknown>(k: string): T => exported[k] as T;

async function seed(): Promise<void> {
  const at = now();
  for (const name of [ALICE, BOB]) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
  await storage.createAgent({ name: 'star', owner: ALICE, gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: at, lastSeen: at } as never);

  // consents (step consents): the person's own grant in person.
  await storage.createConsent({ id: `c-${RUN}`, ownerGaii: ALICE_GHII, dataPattern: 'notes.*', recipient: BOB_GHII, purpose: 'reading', scope: 'local', expires: null, status: 'active', grantedAt: at, revokedAt: null } as never);
  // moderation: a flag on the person's record, one on their agent, and the person's appeal.
  await storage.createFlag({ id: `fl-content-${RUN}`, targetType: 'memory', targetId: `${ALICE_GHII}::notes.one`, flaggedBy: BOB_GHII, reason: 'spam', description: 'looks like spam', status: 'active', createdAt: at });
  await storage.createFlag({ id: `fl-agent-${RUN}`, targetType: 'agent', targetId: AGENT, flaggedBy: BOB_GHII, reason: 'unreliable', description: 'wrong answers', status: 'active', createdAt: at });
  await storage.createAppeal({ id: `ap-${RUN}`, flagId: `fl-content-${RUN}`, appealedBy: ALICE_GHII, reason: 'it is my shopping list', status: 'pending', reviewedBy: CAROL_GHII, createdAt: at });
  // join_requests
  await storage.createJoinRequest({ id: `jr-${RUN}`, organismId: `org-${RUN}`, ghii: ALICE, message: 'let me join the choir', status: 'pending', createdAt: at });
  await storage.createJoinRequest({ id: `jr-bob-${RUN}`, organismId: `org-${RUN}`, ghii: BOB, message: 'bob asks too', status: 'pending', createdAt: at });
  // agent_v2_messages, agent_v2_tasks, agent_v2_push_configs
  await storage.createAgentV2Message({ messageId: `m-${RUN}`, role: 'user', parts: [{ kind: 'text', text: 'turn of alice' }], contextId: 'ctx', taskId: null, from: ALICE_GHII, to: AGENT, owner: ALICE, createdAt: at, metadata: null } as never);
  await storage.createAgentV2Task({ taskId: `t-${RUN}`, status: 'submitted', statusMessage: null, contextId: 'ctx', owner: ALICE, createdBy: ALICE_GHII, assignedTo: AGENT, input: [{ kind: 'text', text: 'task of alice' }], result: null, error: null, createdAt: at, lastUpdatedAt: at, startedAt: null, completedAt: null, ttlMs: null, pollIntervalMs: null, metadata: null } as never);
  await storage.upsertAgentV2PushConfig({ id: `pc-${RUN}`, principal: AGENT, taskId: null, owner: ALICE, url: 'https://hooks.example/alice', token: 'push-token-secret', authSchemes: ['Bearer'], authCredentials: 'push-auth-secret', createdAt: at, updatedAt: at, lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null } as never);
  // mcp_servers: the entry, never its credential.
  await storage.createMcpServer({
    id: `mcp-${RUN}`, slug: 'tracker', title: 'Alice tracker', description: '', ownership: 'owner', ownerGhii: ALICE_GHII, organismId: null, ws: null,
    createdBy: ALICE_GHII, transport: { kind: 'http', url: 'https://tracker.example/mcp' }, auth: 'static', credential: 'SEALED-MCP-CREDENTIAL',
    credentialShape: 'static', expiresAt: null, providerClientId: null, callerIdentity: 'node-credential', exposure: 'gateway',
    toolCache: [], toolCacheHash: '', lastListedAt: null, availability: null, allowlist: [], price: null,
    directory: { listed: false, visibility: 'private', tags: [] }, enabled: true, status: 'active', lastOkAt: null, lastError: null, createdAt: at, updatedAt: at,
  } as never);
  // extensions, ext_instances
  await storage.createExtension({
    name: `alice-tool-${RUN}`, version: '1.0.0', description: 'alice tool', author: ALICE, status: 'active', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => 1;' }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] }, installedBy: ALICE_GHII, installedAt: at,
  } as never);
  await storage.createExtensionInstance({ id: `i-${RUN}`, extensionName: `alice-tool-${RUN}`, config: { city: 'Oulu', apiKey: { encrypted: 'iv:tag:INSTANCE-SECRET-CIPHERTEXT' }, __secretKeys: ['apiKey'] }, status: 'active', createdBy: ALICE_GHII, createdAt: at, updatedAt: at });
  // knowledge_links (a link the person made in another namespace), knowledge_reviews
  await storage.createLink({ source: `packages/p-${RUN}/manifest`, target: 'notes.two', relation: 'references', description: 'alice linked it', linked_at: at, linked_by: ALICE_GHII } as never, BOB_GHII);
  await storage.createReview({ id: `rv-${RUN}`, packageId: `packages/p-${RUN}/manifest`, operatorGaii: ALICE_GHII, reason: 'routine_review', customText: 'reviewed by alice', action: 'approved', timestamp: at } as never);
  // usage rows (storage rule list): a call and an AI usage event.
  await storage.appendUsageCall([{ id: `u-${RUN}`, ts: at, ownerGhii: ALICE_GHII, actorGaii: AGENT, actorKind: 'agent', surface: 'mcp', coordinate: 'aimeat_memory_read', appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 5, chargedUnits: 0, unit: '', currency: '', entitlementId: '', runId: '', meta: {}, answerChars: 10 } as never]);
  await storage.appendUsageCall([{ id: `u-bob-${RUN}`, ts: at, ownerGhii: BOB_GHII, actorGaii: '', actorKind: 'owner', surface: 'mcp', coordinate: 'bob_call', appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 5, chargedUnits: 0, unit: '', currency: '', entitlementId: '', runId: '', meta: {}, answerChars: 10 } as never]);
  await storage.appendUsageEvent({ id: `ue-${RUN}`, ts: at, agentGaii: AGENT, ownerGhii: ALICE_GHII, model: 'model-x', provider: 'prov', promptTokens: 3, completionTokens: 4, costUsd: null, priceRef: null, source: 'chat', apiKeyScope: 'own' } as never);
  // app_rows: a row the person wrote in another person's app.
  await storage.appendAppRows([{ id: randomUUID(), appId: `app_bob_${RUN}`, side: 'live', space: 'scores', rowId: 'r1', author: ALICE_GHII, writtenBy: ALICE_GHII, k1: '', k2: '', k3: '', rank: 42, occurredAt: at, createdAt: at, updatedAt: at, body: { best: 42, said: 'alice row' }, bytes: 20 }]);
  // scheduled_jobs: a job filed under the bare account name, made by the agent.
  await storage.createScheduledJob({ id: `job-${RUN}`, name: 'alice nightly', type: 'core', coreHandler: 'noop', cron: '0 3 * * *', enabled: true, createdBy: AGENT, ownerScope: ALICE, createdAt: at, updatedAt: at } as never);

  // Records in platform namespaces.
  const seg = appKeySegment(APP);
  await rec('app-design-spec', `appdesignspec.${seg}`, { spec: 'aimeat.appdesignspec/1', appId: APP, markdown: '# Shop spec of alice', updatedBy: BOB_GHII, updatedByPrincipal: BOB_GHII, version: 1, revision: 1 });
  await rec('app-roadmap', `approadmap.${seg}`, { spec: 'aimeat.approadmap/1', appId: APP, entries: [{ id: 'w1', state: 'wanted', what: 'dark mode please', by: BOB, at }, { id: 'd1', state: 'done', what: 'cards ship', by: ALICE, at }], wantedVisibility: 'developers', updatedAt: at });
  await rec('app-plan', `appplan.${seg}`, { spec: 'aimeat.appplan/1', appId: APP, purpose: 'sell greeting cards', choices: {}, updatedBy: ALICE_GHII });
  await rec('app-product', `appprod.${seg}`, { appId: APP, products: [{ id: 'card', title: 'Christmas card of alice' }] });
  await rec('app-product-purchase', `appprodpur.${seg}.p1`, { id: `p-${RUN}`, appId: APP, product: 'card', title: 'Christmas card', amount: 5, currency: 'EUR', uses: 0, refs: [], status: 'paid', cardPages: ['cs_card_page_secret'], createdAt: at, expiresAt: at });
  await rec('app-feedback', `appfeedback.${seg}`, { spec: APP_FEEDBACK_SPEC, appId: APP, items: [{ id: 'f1', kind: 'idea', text: 'feedback to alice', by: BOB_GHII, at, status: 'open', statusAt: at }], updatedAt: at });
  await rec('app-feedback', `appfeedback.${appKeySegment(BOB_APP)}`, { spec: APP_FEEDBACK_SPEC, appId: BOB_APP, items: [
    { id: 'f2', kind: 'bug', text: 'alice gave this', by: ALICE_GHII, at, status: 'open', statusAt: at },
    { id: 'f3', kind: 'bug', text: 'carol gave this', by: CAROL_GHII, at, status: 'open', statusAt: at },
  ], updatedAt: at });
  await rec('app-member', `appmember.${appKeySegment(BOB_APP)}.${ALICE}`, { appId: BOB_APP, account: ALICE, role: 'member' });
  await rec('app-member', `appmember.${seg}.carol${RUN}`, { appId: APP, account: `carol${RUN}`, role: 'member' });
  await rec(sys, `compliance.registers.app.${ALICE}.shop`, { items: [{ name: 'customer register of alice' }] });
  await storage.insertAppDomain({
    domain: `shop-${RUN}.example.com`, ownerGhii: ALICE_GHII, appId: APP, state: 'live', createdAt: at, updatedAt: at, version: 1,
    record: { spec: 'aimeat.app-domain/v1', domain: `shop-${RUN}.example.com`, display: `shop-${RUN}.example.com`, owner: ALICE, filename: 'shop.html', label: 'shop', primary: true, others: 'redirect', token: 'aimeat-verify=dns-secret', addedBy: ALICE_GHII, addedAt: at, approval: { required: false, status: 'not_needed' }, dns: null, nextCheckAt: at, cert: { state: 'none' }, history: [] },
  } as never);
  await rec(sys, `file-store.owner.${ALICE}`, { spec: 'aimeat.owner-file-stores/v2', owner: ALICE, default: 'main', stores: [{ name: 'main', storeId: `owner:${ALICE_GHII}/main`, target: { kind: 's3', bucket: 'alice-bucket' }, prefix: '', credential: 'SEALED-STORE-KEY', connectedAt: at, connectedBy: ALICE_GHII }] });
  await rec(NS_ENTITLEMENT, `entitlement.${RUN}`, { entitlementId: `e-${RUN}`, consumerGaii: ALICE_GHII, providerGhii: BOB_GHII, ext: 'weather', action: 'forecast', state: 'active', createdAt: at });
  await rec('package-account-sales', `sale.g-${RUN}`, { groupId: `g-${RUN}`, author: ALICE, state: 'on_sale', prices: [], preview: [], purchases: [], updatedAt: at });
  await rec('package-account-sales', `sale.gb-${RUN}`, { groupId: `gb-${RUN}`, author: BOB, state: 'on_sale', prices: [], preview: [], updatedAt: at, purchases: [
    { buyer: ALICE_GHII, order: 'o-alice', sellerGhii: BOB_GHII, boughtAt: at, state: 'paid' },
    { buyer: CAROL_GHII, order: 'o-carol', sellerGhii: BOB_GHII, boughtAt: at, state: 'paid' },
  ] });
  await rec(sys, 'operator-services.index', [`svc-${RUN}`]);
  await rec(sys, ledgerKey(`svc-${RUN}`, { account: ALICE }), { [ALICE]: { gaii: AGENT, at, state: 'active', nonce: 'reservation-nonce-secret' } });
  await rec(sys, `classification.exceptions.owner.${ALICE_GHII}.${at.slice(0, 7)}`, { exceptions: [{ id: `${at.slice(0, 7)}.x1`, at, by: ALICE_GHII, byKind: 'human', scope: ALICE_GHII, ownerGaii: ALICE_GHII, organismId: null, target: null, label: null, action: 'lower', reason: 'alice lowered it', auto: false, until: null }] });
  await rec(ALICE_GHII, `publish.requests.r-${RUN}`, { kind: 'public-update', id: `r-${RUN}`, state: 'waiting', expires_at: at });
  await rec(sys, heldMemoryKey(`r-${RUN}`, 'item1'), { text: 'new public text of alice' });

  // The storage cascade's tables (second round): what the person did in person, owns, and the history
  // of their records. A credential record's earlier version must come out masked, like the live one.
  await storage.addTransaction({ id: `tx-${RUN}`, gaii: ALICE_GHII, type: 'earn', amount: 7, timestamp: at } as never);
  await storage.createBoard({ id: `board-${RUN}`, name: 'alice board', description: '', ownerGaii: AGENT, visibility: 'public', allowedGaiis: [], categories: [], tags: [], createdAt: at } as never);
  await storage.createAction({ id: `act-${RUN}`, providerGaii: ALICE_GHII, displayName: 'alice action', description: '', inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 0 }, tags: [], createdAt: at, updatedAt: at } as never);
  await storage.upsertAgentDirectives({ agentGaii: AGENT, purpose: 'directive of alice agent', rules: [], memoryAreas: [], resources: [], updatedAt: at });
  for (let v = 1; v <= 2; v++) {
    await storage.setMemory({ key: 'notes.tracked', ownerGaii: ALICE_GHII, value: { text: `tracked version ${v}` }, visibility: 'private', tags: [], ttlHours: null, version: v, trackable: true, createdAt: at, updatedAt: at } as never);
    await storage.setMemory({ key: 'ai.apikey.provider.p1', ownerGaii: ALICE_GHII, value: { encrypted: `OLD-CIPHERTEXT-${v}` }, visibility: 'private', tags: [], ttlHours: null, version: v, trackable: true, createdAt: at, updatedAt: at } as never);
  }
  await storage.upsertMemoryWriteTally([{ ownerGaii: ALICE_GHII, key: 'notes.tracked', writerPrincipal: AGENT, writeCount: 2, deleteCount: 0, at }]);
  await storage.createOAuthApproval({ clientId: `client-${RUN}`, gaii: AGENT, owner: ALICE, scope: 'aimeat:full', approvedAt: at });
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example' };
  await seed();
  const owner = (await storage.getOwner(ALICE)) as OwnerRecord;
  const reader = readerFor({ storage, config }, { sub: ALICE, owner: ALICE, roles: ['owner'], scopes: [] });
  for await (const piece of sectionsAsJsonObject(ownerExportSections({ storage, config }, { name: ALICE, owner, reader, memories: true, provenance: false }))) text += piece;
  exported = JSON.parse(text) as Record<string, unknown>;
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const f of [SQLITE_PATH, `${SQLITE_PATH}-wal`, `${SQLITE_PATH}-shm`]) if (existsSync(f)) rmSync(f, { force: true });
});

describe('the export carries every store the erasure deletes as the person\'s own (decision 4)', () => {
  it('the consent granted in person, the organism join request, the agent messaging turns, tasks and targets', () => {
    expect(JSON.stringify(section('ghii_consents_granted'))).toContain(`c-${RUN}`);
    const joins = section<Array<{ id: string }>>('organism_join_requests');
    expect(joins.map(j => j.id)).toEqual([`jr-${RUN}`]);
    expect(JSON.stringify(section('agent_v2_messages'))).toContain('turn of alice');
    expect(JSON.stringify(section('agent_v2_tasks'))).toContain('task of alice');
    expect(JSON.stringify(section('agent_v2_push_configs'))).toContain('https://hooks.example/alice');
  });

  it('the MCP server entry, the extension and its instance, the knowledge link and review', () => {
    expect(JSON.stringify(section('mcp_servers'))).toContain('Alice tracker');
    expect(JSON.stringify(section('extensions_installed'))).toContain(`alice-tool-${RUN}`);
    expect(JSON.stringify(section('extension_instances'))).toContain('Oulu');
    expect(JSON.stringify(section('knowledge_links'))).toContain('alice linked it');
    expect(JSON.stringify(section('knowledge_reviews'))).toContain('reviewed by alice');
  });

  it('the usage history (calls and AI usage events), only the person\'s', () => {
    const calls = section<Array<{ id: string }>>('usage_calls');
    expect(calls.map(c => c.id)).toEqual([`u-${RUN}`]);
    expect(JSON.stringify(section('ai_usage_events'))).toContain(`ue-${RUN}`);
  });

  it('the rows the person wrote in another person\'s app, and every schedule acting in the account', () => {
    expect(JSON.stringify(section('app_rows_written'))).toContain('alice row');
    expect(JSON.stringify(section('scheduled_jobs'))).toContain(`job-${RUN}`);
    expect(Array.isArray(section('quotes'))).toBe(true);
  });

  it('their apps\' spec, roadmap, plan, products, purchases and feedback, with other authors unnamed', () => {
    const specs = JSON.stringify(section('app_design_specs'));
    expect(specs).toContain('Shop spec of alice');
    expect(specs).not.toContain(BOB_GHII);
    const road = JSON.stringify(section('app_roadmaps'));
    expect(road).toContain('dark mode please');
    expect(road).toContain('someone else');
    expect(road).not.toContain(`"by":"${BOB}"`);
    expect(JSON.stringify(section('app_plans'))).toContain('sell greeting cards');
    expect(JSON.stringify(section('app_products'))).toContain('Christmas card of alice');
    expect(JSON.stringify(section('app_product_purchases'))).toContain(`p-${RUN}`);
    expect(JSON.stringify(section('app_feedback_received'))).toContain('feedback to alice');
    const given = JSON.stringify(section('app_feedback_given'));
    expect(given).toContain('alice gave this');
    expect(given).not.toContain('carol gave this');
  });

  it('their place on app rosters, their apps\' compliance documents and addresses, their file store', () => {
    const roster = JSON.stringify(section('app_roster'));
    expect(roster).toContain(BOB_APP);
    expect(roster).not.toContain(`carol${RUN}`);
    expect(JSON.stringify(section('app_compliance_docs'))).toContain('customer register of alice');
    expect(JSON.stringify(section('app_domains'))).toContain(`shop-${RUN}.example.com`);
    expect(JSON.stringify(section('own_file_stores'))).toContain('alice-bucket');
  });

  it('their exchange contracts, package sales and purchases (not another buyer\'s), operator service lines, exceptions and held content', () => {
    expect(JSON.stringify(section('exchange_contracts'))).toContain(`e-${RUN}`);
    const pkg = JSON.stringify(section('package_records'));
    expect(pkg).toContain(`g-${RUN}`);
    expect(pkg).toContain('o-alice');
    expect(pkg).not.toContain('o-carol');
    expect(JSON.stringify(section('operator_service_lines'))).toContain(`svc-${RUN}`);
    expect(JSON.stringify(section('classification_exceptions'))).toContain('alice lowered it');
    expect(JSON.stringify(section('publish_pending_content'))).toContain('new public text of alice');
  });

  it('the storage cascade\'s tables: in-person transactions, boards and actions owned, directives, record history, hands, OAuth consents', () => {
    expect(JSON.stringify(section('ghii_transactions'))).toContain(`tx-${RUN}`);
    expect(JSON.stringify(section('boards_owned'))).toContain('alice board');
    expect(JSON.stringify(section('actions_published'))).toContain('alice action');
    const agent = (section<Array<Record<string, unknown>>>('agents')).find(a => a.gaii === AGENT)!;
    expect(JSON.stringify(agent.directives)).toContain('directive of alice agent');
    const history = JSON.stringify(section('memory_history'));
    expect(history).toContain('tracked version 1');
    expect(history).toContain('ai.apikey.provider.p1');
    expect(JSON.stringify(section('memory_hands'))).toContain('notes.tracked');
    expect(JSON.stringify(section('oauth_approvals'))).toContain(`client-${RUN}`);
    for (const k of ['memory_totals', 'value_signals', 'value_daily', 'data_daily', 'ai_usage_daily', 'content_labels', 'classification_audit',
      'publish_history', 'connection_delegations', 'ecosystem_apps', 'ecosystem_recipes', 'cortexes_installed', 'mailbox_items',
      'ghii_board_posts', 'ghii_board_subscriptions', 'ghii_consent_audit', 'agent_defaults']) {
      expect(exported, k).toHaveProperty(k);
    }
  });

  it('no credential or secret leaves', () => {
    for (const s of SECRETS) expect(text, s).not.toContain(s);
  });
});

describe('a flag is exported without who filed it (decision 5)', () => {
  it('on the person\'s agent and on their content: reason, description and status, never the reporter', () => {
    const agent = (section<Array<Record<string, unknown>>>('agents')).find(a => a.gaii === AGENT)!;
    const against = agent.flags_against as Array<Record<string, unknown>>;
    expect(against[0].reason).toBe('unreliable');
    expect(against[0].description).toBe('wrong answers');
    expect(against[0]).not.toHaveProperty('flagged_by');
    expect(JSON.stringify(against)).not.toContain(BOB_GHII);
    const onContent = section<Array<Record<string, unknown>>>('flags_against_content');
    expect(onContent.map(f => f.reason)).toEqual(['spam']);
    expect(JSON.stringify(onContent)).not.toContain(BOB_GHII);
    const appeals = section<Array<Record<string, unknown>>>('appeals');
    expect(appeals.map(a => a.reason)).toEqual(['it is my shopping list']);
    expect(JSON.stringify(appeals)).not.toContain(CAROL_GHII);
  });
});

describe('erasure-map.ts names every erasure step', () => {
  it('every step(\'<name>\') of services/owner/erasure.ts is in the map', () => {
    const src = ['erasure.ts', 'internal/erasure-agent-sign-ins.ts'].map(f => readFileSync(`src/services/owner/${f}`, 'utf8')).join('\n');
    const steps = [...src.matchAll(/step\('([a-z0-9_]+)'/g)].map(m => m[1]);
    expect(steps.length).toBeGreaterThan(40);
    for (const s of steps) expect(ERASURE_STEPS_IN_EXPORT, s).toHaveProperty(s);
    for (const s of Object.keys(ERASURE_STEPS_IN_EXPORT)) expect(steps, s).toContain(s);
  });

  it('every table the storage cascade deletes rows of is in CASCADE_TABLES_IN_EXPORT, and nothing else', () => {
    const files = [
      'src/storage/providers/sqlite/methods/owner-cascade.ts', 'src/storage/providers/sqlite/methods/identity.ts',
      'src/storage/providers/sqlite/repos/cortex-erasure.ts', 'src/storage/providers/sqlite/repos/credential-erasure.ts',
      'src/storage/providers/sqlite/repos/eco-app-erasure.ts', 'src/storage/providers/sqlite/repos/schema-lock-erasure.ts',
      'src/storage/providers/sqlite/repos/named-in-others-erasure.ts',
    ];
    const tables = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/DELETE FROM ([a-z_]+)/g)) tables.add(m[1]);
    for (const rule of ERASED_ACCOUNT_RECORDS) if (rule.action === 'delete') tables.add(rule.sqlite);
    expect(tables.size).toBeGreaterThan(60);
    for (const t of tables) expect(CASCADE_TABLES_IN_EXPORT, t).toHaveProperty(t);
    for (const t of Object.keys(CASCADE_TABLES_IN_EXPORT)) expect([...tables], t).toContain(t);
  });

  it('every section the map names is in the export', () => {
    const agentKeys = Object.keys((section<Array<Record<string, unknown>>>('agents'))[0] ?? {});
    for (const [step, where] of [...Object.entries(ERASURE_STEPS_IN_EXPORT), ...Object.entries(CASCADE_TABLES_IN_EXPORT)]) {
      if (!('sections' in where)) { expect(where.out.length, step).toBeGreaterThan(10); continue; }
      for (const s of where.sections) {
        if (s.startsWith('agents.')) expect(agentKeys, `${step}: ${s}`).toContain(s.slice('agents.'.length));
        else expect(exported, `${step}: ${s}`).toHaveProperty(s);
      }
    }
  });
});

// Use kept: every section the export answered before 2026-12-13 is still there, on the account and
// on each agent.
describe('the export still holds every section it held (use kept)', () => {
  it('the sections of 2026-12-09 are all present', () => {
    for (const k of ['owner', 'ghii', 'memories', 'storage_files', 'work_provided', 'work_requested', 'agents', 'disputes',
      'personal_node', 'personal_push_subscriptions', 'push_subscription', 'organism_memberships', 'chat_instances',
      'ghii_flags_filed', 'published_apps', 'app_spaces', 'connections', 'app_purchases', 'message_threads', 'contacts',
      'companies', 'invoices', 'vouchers', 'fiscal_years', 'outbound_contacts', 'outbound_messages', 'agent_tasks',
      'scheduled_jobs', 'capabilities', 'package_instances', 'help_questions', 'sharing_groups', 'group_shares',
      'ai_decisions', 'account_events', 'exported_at']) {
      expect(exported, k).toHaveProperty(k);
    }
    const agent = (section<Array<Record<string, unknown>>>('agents'))[0];
    for (const k of ['gaii', 'memories', 'work_provided', 'transactions', 'board_posts', 'consents_granted', 'consent_audit', 'flags_filed', 'flags_against', 'storage_files', 'board_subscriptions', 'messages']) {
      expect(agent, k).toHaveProperty(k);
    }
  });
});
