/**
 * @file src/services/owner-export/internal/erased-store-tables.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sections of a person's data export that come from stores in their own tables,
 *   which an account erasure (services/owner/erasure.ts) deletes as the person's own and the export
 *   did not carry until 2026-12-13 (decision 4 of the M4 security review, 2026-12-13): the consents the
 *   person granted in person, the flags on their content and their appeals, the organism join requests
 *   they made, their agent messaging turns, tasks and delivery targets, their MCP server entries, the
 *   extensions and extension instances they set up, their knowledge links and package reviews, their
 *   usage history, and the rows they wrote in other people's apps. Each store is read by the same
 *   column the erasure deletes by. erasure-map.ts names, for every erasure step, the section here or
 *   the reason it stays out.
 *
 *   WHAT STAYS OUT. A credential: a delivery target's token and its auth credentials, an MCP server's
 *   endpoint credential (toPublicMcpServer, the one public view of a server). Who reported the
 *   person's content: a flag keeps its reason, description, status and time, never the reporter
 *   (decision 5, the same day). Who reviewed an appeal. An extension's code and settings, which its own
 *   endpoint serves (GET /v1/extensions/:name).
 *
 *   SIZE. The usage history and the app rows grow with the account, so each is an ExportList read in
 *   pages of 500 by its keyset; the JSON route streams it and account.json writes it a line at a time.
 * @structure WhoExports · flagView(flag) · tableSections(storage, who, flagsAgainst)
 * @usage for await (const [key, value] of tableSections(storage, who, flagsAgainst)) yield [key, value];
 * @version-history
 *   2026-12-28 — A flag decided against the content has the decision's reason, its time and whether the node or
 *     an organism decided; an agent's `flags_against` is the same view (security review portion 85, H-7).
 *     `appeals` holds every appeal the person made, not one for each flag (A-3).
 *   2026-12-26 — flags_against_content holds the flags on the person's board posts, actions, apps and AI
 *     statements too, and none is left out by the size of the node's list (security review portion 72,
 *     F-baa78e5a19).
 *   2026-12-26 — Section cultivar_parts: the person's Cultivar parts, which the erasure step of the same name
 *     takes (security review portion 71).
 *   2026-12-26 — A permission for an extension names its areas (services/extension/person-permission.ts).
 *   2026-12-26 — Section organism_pending_approvals: the questions the person asked an organism that nobody
 *     has decided, which the erasure's step pending_approvals removes (security review portion 59).
 *   2026-12-22 — Sections capability_calls and capability_vouches: the person's traces in capabilities, which
 *     the erasure's step capability_use removes (security review portion 33, F-c9e676a2bc).
 *   2026-12-16 — Section mcp_grants: the permissions the person wrote on remote MCP servers, which the
 *     erasure's step mcp_grants removes (security review portion 21, coherence C4).
 *   2026-12-16 — A delivery target's row carries `registered_by`, who registered it (security review portion 19).
 *   v1.0.0 — 2026-12-13 — Initial (decision 4 of the M4 security review: the export carries every store
 *     the erasure deletes as the person's own).
 *   v1.0.1 — 2026-12-13 — An extension instance's encrypted settings show as the mask (change-prover).
 */
import type { Storage, FlagRecord, OwnerUsagePage } from '../../../storage/interface.js';
import { isEncryptedValue, SECRET_MASK, SECRET_KEYS_FIELD } from '../../extension-record/secrets.js';
import { toPublicMcpServer } from '../../../models/mcp-server-schemas.js';
import { PERSON_PERMISSION_PURPOSE } from '../../extension-record/person-space-key.js';
import { listMcpGrants } from '../../mcp-client/grants.js';
import { draftBindingOf } from '../../place/draft-binding.js';
import { ExportList } from './export-list.js';
import { cultivarExportOf } from '../../cultivar/erasure.js';

/** The account an export reads, in every spelling its rows may name it by. */
export interface WhoExports {
  name: string;
  ghii: string;
  agents: string[];
}

/** Rows per page of the lists that grow with the account. */
const PAGE = 500;
/** The most agent messaging turns or tasks one read takes; the export pages past it. */
const V2_PAGE = 500;

/** Every row of a list read in offset pages, until a page comes back short. */
async function allPages<T>(read: (page: { limit: number; offset: number }) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const rows = await read({ limit: PAGE, offset: out.length });
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** Every identity of the account: the person, their bare name, their agents. */
const identitiesOf = (who: WhoExports): string[] => [who.ghii, who.name, ...who.agents];

/**
 * A flag on the person's content or agent, as the export gives it: never who filed it (decision 5). One a
 * moderator decided against the content has the reason, the time and whether the node or an organism decided,
 * never which person did.
 */
export function flagView(f: FlagRecord) {
  return {
    id: f.id, target_type: f.targetType, target_id: f.targetId, reason: f.reason, description: f.description, status: f.status, created_at: f.createdAt,
    ...(f.status === 'actioned' ? { decision_reason: f.reviewNote ?? null, decided_at: f.reviewedAt ?? null, decided_as: f.reviewedAs ?? null } : {}),
  };
}

/**
 * Every appeal the person, their agents and their outside apps made: a flag has one for each decision on it
 * that was appealed, and the flag of an app given on since is no longer against the person's content.
 */
async function appeals(storage: Storage, who: WhoExports) {
  return (await storage.listAppealsFiledBy(identitiesOf(who))).map(a => ({
    id: a.id, flag_id: a.flagId, appealed_by: a.appealedBy, reason: a.reason, status: a.status, review_note: a.reviewNote ?? null, created_at: a.createdAt, reviewed_at: a.reviewedAt ?? null,
  }));
}

/**
 * What an approval was asked for, as the asker gave it: without the draft binding the node adds to a
 * publish approval, which names the holder of the draft (services/organism/draft-binding.ts).
 */
function askedFor(args: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!args) return null;
  return draftBindingOf(args.draft) ? Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'draft')) : args;
}

/**
 * The questions the person, their agents and their outside apps asked an organism that nobody has
 * decided. Every field is the asker's own or the organism's rule for the question; who decided and with
 * what words is not in it. A question older than the account is an earlier holder's of the same name.
 */
async function openQuestions(storage: Storage, who: WhoExports) {
  const since = Date.parse((await storage.getOwner(who.name))?.createdAt ?? '');
  const rows = await allPages(p => storage.listOpenApprovalsOfAccount({ name: who.name, ghiis: [who.ghii] }, p));
  return rows.filter(a => !(Date.parse(a.createdAt) < since)).map(a => ({
    id: a.id, organism_id: a.organismId, asked_by: a.actor, action: a.action, question: a.prompt ?? null, asked_for: askedFor(a.arguments),
    gate_id: a.flowGateId ?? null, stage_id: a.stageId ?? null, risk: a.risk, approver_role: a.approverRole, status: a.status,
    deadline: a.deadline ?? null, created_at: a.createdAt, updated_at: a.updatedAt,
  }));
}

/** Every turn of the person's agent messaging, oldest first, by `since` pages that re-read the boundary. */
async function agentV2Messages(storage: Storage, owner: string) {
  const out = [];
  const seen = new Set<string>();
  let since: string | undefined;
  for (;;) {
    const page = await storage.listAgentV2Messages(owner, { limit: V2_PAGE, ...(since ? { since } : {}) });
    let added = 0;
    for (const m of page) if (!seen.has(m.messageId)) { seen.add(m.messageId); out.push(m); added++; }
    if (page.length < V2_PAGE || added === 0) return out;
    // `since` is exclusive: one millisecond back re-reads the rows of the last time, and `seen` drops the repeats.
    since = new Date(Date.parse(page[page.length - 1].createdAt) - 1).toISOString();
  }
}

/** The person's delivery targets, never the token or the auth credentials. */
async function agentV2PushConfigs(storage: Storage, owner: string) {
  return (await storage.listAgentV2PushConfigs(owner)).map(c => ({
    id: c.id, principal: c.principal, task_id: c.taskId, url: c.url, auth_schemes: c.authSchemes,
    token_set: !!c.token, credentials_set: !!c.authCredentials, created_at: c.createdAt, updated_at: c.updatedAt,
    last_success_at: c.lastSuccessAt, last_failure_at: c.lastFailureAt, fail_count: c.failCount, disabled_at: c.disabledAt,
    registered_by: c.registeredBy ?? null,
  }));
}

/** An instance's settings with every encrypted value shown as the mask and the secret-key marker dropped. */
function maskedConfig(config: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config ?? {})) {
    if (k === SECRET_KEYS_FIELD) continue;
    out[k] = isEncryptedValue(v) ? SECRET_MASK : v;
  }
  return out;
}

/** The extensions the person or an agent of theirs installed: the facts, not the code or the settings. */
async function extensionsInstalled(storage: Storage, who: WhoExports) {
  const ids = new Set(identitiesOf(who));
  return (await storage.listExtensions({ lean: true })).filter(e => ids.has(e.installedBy)).map(e => ({
    name: e.name, version: e.version, description: e.description, author: e.author, status: e.status,
    installed_by: e.installedBy, installed_at: e.installedAt, activated_at: e.activatedAt ?? null,
  }));
}

/** One account's rows of one usage table, oldest first, by (ts, id) pages. */
async function* usagePages<T extends { ts: string; id: string }>(
  read: (q: OwnerUsagePage) => Promise<T[]>, ownerGhii: string,
): AsyncGenerator<T> {
  for (const archive of [true, false]) {
    let after: { ts: string; id: string } | undefined;
    for (;;) {
      const rows = await read({ ownerGhii, archive, limit: PAGE, ...(after ? { after } : {}) });
      for (const r of rows) yield r;
      if (rows.length < PAGE) break;
      const last = rows[rows.length - 1];
      after = { ts: last.ts, id: last.id };
    }
  }
}

/** The call log lines the person, their agents and their apps left in capabilities, newest first. */
async function* capabilityCallPages(storage: Storage, ghii: string) {
  for (let offset = 0; ; offset += PAGE) {
    const rows = await storage.listCapabilityLogsOfAccount(ghii, { limit: PAGE, offset });
    for (const r of rows) {
      yield { id: r.id, capability_id: r.capabilityId, caller: r.callerGhii, input: r.input, status: r.status, duration_ms: r.durationMs, error: r.error, at: r.timestamp };
    }
    if (rows.length < PAGE) return;
  }
}

/** The rows the person wrote in any app, by id pages. The author is the person, so it is not repeated. */
async function* appRowPages(storage: Storage, ghii: string) {
  let after: string | undefined;
  for (;;) {
    const rows = await storage.listAppRowsByAuthor(ghii, { limit: PAGE, ...(after ? { after } : {}) });
    for (const r of rows) {
      yield { app_id: r.appId, side: r.side, space: r.space, row_id: r.rowId, body: r.body, rank: r.rank, occurred_at: r.occurredAt, created_at: r.createdAt, updated_at: r.updatedAt };
    }
    if (rows.length < PAGE) return;
    after = rows[rows.length - 1].id;
  }
}

/**
 * The table-backed sections, in a fixed order. `flagsAgainst` is every flag on the person's content and
 * agents (storage.listFlagsOnContentOf), which account-sections.ts has read already. A flag on an agent
 * is in that agent's `flags_against`, every other one here; the appeals cover both.
 */
export async function* tableSections(
  storage: Storage, who: WhoExports, flagsAgainst: FlagRecord[],
): AsyncGenerator<[string, unknown]> {
  const consents = await storage.listConsents(who.ghii, {});
  yield ['ghii_consents_granted', consents.map(c => ({
    id: c.id, data_pattern: c.dataPattern, recipient: c.recipient, purpose: c.purpose, scope: c.scope,
    expires: c.expires, status: c.status, granted_at: c.grantedAt, revoked_at: c.revokedAt,
    // What the person allowed an extension, area by area, with the reasons they read.
    ...(c.purpose === PERSON_PERMISSION_PURPOSE ? { areas: c.metadata?.areas ?? [] } : {}),
  }))];

  const agentSet = new Set(who.agents);
  yield ['flags_against_content', flagsAgainst.filter(f => !(f.targetType === 'agent' && agentSet.has(f.targetId))).map(flagView)];
  yield ['appeals', await appeals(storage, who)];

  yield ['organism_join_requests', (await allPages(p => storage.listJoinRequestsOfAccount([who.name, who.ghii], p))).map(r => ({
    id: r.id, organism_id: r.organismId, message: r.message ?? null, status: r.status, created_at: r.createdAt, reviewed_at: r.reviewedAt ?? null,
  }))];
  yield ['organism_pending_approvals', await openQuestions(storage, who)];

  yield ['agent_v2_messages', await agentV2Messages(storage, who.name)];
  yield ['agent_v2_tasks', await storage.listAgentV2Tasks(who.name, { limit: 100_000 })];
  yield ['agent_v2_push_configs', await agentV2PushConfigs(storage, who.name)];

  yield ['mcp_servers', (await storage.listMcpServers({ ownerGhii: who.ghii })).map(toPublicMcpServer)];
  // The permissions the person wrote for their agents and apps on remote MCP servers, as
  // GET /v1/mcp-servers/grants lists them (the erasure's step mcp_grants removes them).
  yield ['mcp_grants', await listMcpGrants(storage, who.ghii)];

  yield ['extensions_installed', await extensionsInstalled(storage, who)];
  const instances = [];
  for (const id of [who.ghii, who.name]) instances.push(...await allPages(p => storage.listExtensionInstancesByOwner(id, p)));
  // A secret setting of an instance is stored encrypted and never leaves the node: every encrypted
  // value shows as the mask, as every REST answer about instances shows it (maskSecretFields).
  yield ['extension_instances', instances.map(i => ({ ...i, config: maskedConfig(i.config) }))];

  yield ['knowledge_links', await allPages(p => storage.listLinksOfIdentities(identitiesOf(who), p))];
  yield ['knowledge_reviews', await allPages(p => storage.listReviewsByOperator(who.ghii, p))];

  // The person's calls to capabilities as the call log keeps them, and the vouches they gave (the
  // erasure's step capability_use removes both).
  yield ['capability_calls', new ExportList(() => capabilityCallPages(storage, who.ghii))];
  yield ['capability_vouches', (await storage.listCapabilityVouchesOfAccount(who.ghii)).map(v => ({
    capability_id: v.capabilityId, by: v.userGhii, comment: v.comment, created_at: v.createdAt,
  }))];

  yield ['usage_calls', new ExportList(() => usagePages(q => storage.listOwnerUsageCalls(q), who.ghii))];
  yield ['ai_usage_events', new ExportList(() => usagePages(q => storage.listOwnerUsageEvents(q), who.ghii))];
  yield ['app_rows_written', new ExportList(() => appRowPages(storage, who.ghii))];
  yield ['cultivar_parts', await cultivarExportOf(storage, who.ghii)];
}
