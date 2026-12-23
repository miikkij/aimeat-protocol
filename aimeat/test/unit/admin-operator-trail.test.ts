/**
 * @file test/unit/admin-operator-trail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Each act of an operator on the admin routes leaves its line (security review portion 45,
 *   F-17a1c8c3a9, F-af41715cee, F-516c2a45f5, F-326d00fd1e, F-337154b7e4, F-8c3448485b, F-419b7b5afd,
 *   F-ce81faa3cd, F-1639105c76, F-6e1a27491e, F-fd1355c9ee). An act in a person's account is on that
 *   person's feed and in the operator's usage history; an act on the node is in the usage history. The
 *   line names the principal that acted, on REST and on MCP. The acts keep working, and an act in the
 *   operator's own account writes nothing.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The join asks another node over the network; what is under test is the record of who asked.
vi.mock('../../src/services/federation/join.js', async (original) => ({
  ...(await original<typeof import('../../src/services/federation/join.js')>()),
  joinNode: async (_deps: unknown, input: { url: string; tier?: string }) => (input.url === 'https://down.example'
    ? { ok: false, status: 502, code: 'UNREACHABLE', message: 'no answer' }
    : { ok: true, body: { target_node_id: 'peer.example', target_url: input.url, request_id: 'r1', status: 'pending', tier: input.tier ?? 'member', message: 'm', next: 'n' } }),
}));

import { Router } from 'express';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { startAdminNode, type AdminNode, type Answer } from './admin-node-harness.js';
import { adminAgentsRouter } from '../../src/routes/admin/agents.js';
import { adminAgentIntegrationRouter } from '../../src/routes/admin/agent-integration.js';
import { adminCapabilitiesRouter } from '../../src/routes/admin/capabilities.js';
import { adminComplianceRouter } from '../../src/routes/admin/compliance.js';
import { adminExtensionsRouter } from '../../src/routes/admin/extensions.js';
import { adminFeaturesRouter } from '../../src/routes/admin/features.js';
import { adminMaintenanceRouter } from '../../src/routes/admin/maintenance.js';
import { adminMonitoringRouter } from '../../src/routes/admin/monitoring.js';
import { adminOrganismsRouter } from '../../src/routes/admin/organisms.js';
import { adminPromptsRouter } from '../../src/routes/admin/prompts.js';
import { adminUsageRouter } from '../../src/routes/admin/usage.js';
import { registerAdminSeoRoutes } from '../../src/routes/admin/seo.js';
import { registerAdminCorsTools } from '../../src/mcp/admin-cors.js';
import { registerAdminFederationTools } from '../../src/mcp/admin-federation.js';
import { registerAdminHooksTools } from '../../src/mcp/admin-hooks.js';
import { registerAdminSsoTools } from '../../src/mcp/admin-sso.js';
import { registerAdminStatisticsTools } from '../../src/mcp/admin-statistics.js';
import { registerCoreAdminTools } from '../../src/mcp/core-admin.js';
import { createCapability } from '../../src/services/capabilities/record.js';
import { createDefaultSteps } from '../../src/models/agent-onboarding-schemas.js';
import { createGenesisPeeringService } from '../../src/services/genesis/peering.js';
import { seedSystemPrompts } from '../../src/services/prompts/seeder.js';
import { dayNDaysAgo } from '../../src/services/usage/usage-read.js';

const MORE = ['operator:organism-repair', 'compliance:read', 'compliance:write'];
const SCOPES = ['operator:admin', ...MORE];
const now = new Date().toISOString();
let node: AdminNode;
let helper: string;
let capability: string;

function routers(config: AimeatConfig, storage: Storage): Router[] {
  const seo = Router();
  registerAdminSeoRoutes(seo, config, storage, async () => ({ owner: 'opal', ownerGhii: `opal@${config.nodeId}` }));
  const services = {
    emailService: { enabled: true }, directoryService: {}, pushService: { enabled: false },
    genesisPeeringService: createGenesisPeeringService(config, storage),
  } as unknown as Parameters<typeof adminFeaturesRouter>[2];
  return [
    adminAgentsRouter(config, storage), adminAgentIntegrationRouter(config, storage), adminCapabilitiesRouter(config, storage),
    adminComplianceRouter(config, storage), adminExtensionsRouter(config, storage), adminFeaturesRouter(config, storage, services),
    adminMaintenanceRouter(config, storage), adminMonitoringRouter(config, storage), adminOrganismsRouter(config, storage),
    adminPromptsRouter(config, storage), adminUsageRouter(config, storage), seo,
  ];
}

function tools(mcp: McpServer, config: AimeatConfig, storage: Storage, gaii: string): void {
  registerAdminCorsTools(mcp, storage, config, () => gaii, SCOPES);
  registerAdminHooksTools(mcp, storage, config, () => gaii, SCOPES);
  registerAdminSsoTools(mcp, storage, config, () => gaii, SCOPES);
  registerAdminStatisticsTools(mcp, storage, config, () => gaii, SCOPES);
  registerAdminFederationTools(mcp, storage, config, new Map(), () => gaii, SCOPES);
  registerCoreAdminTools(mcp, storage, config, () => gaii, () => {}, () => {}, SCOPES);
}

const at = (person: string) => `${person}@${node.nodeId}`;
const enc = encodeURIComponent;

/** One act as the operator's agent; answers the new lines of `coordinate` in the operator's history. */
async function acted(coordinate: string, method: string, path: string, body?: unknown, status = 200) {
  const before = (await node.nodeActs(coordinate)).length;
  const answer: Answer = await node.call(method, path, node.agentToken, body);
  expect(answer.status, `${method} ${path}: ${answer.text.slice(0, 300)}`).toBe(status);
  return { answer, rows: (await node.nodeActs(coordinate)).slice(before) };
}

/** The same through an MCP tool. */
async function actedByTool(coordinate: string, tool: string, args: Record<string, unknown>) {
  const before = (await node.nodeActs(coordinate)).length;
  const answer = await node.tool(tool, args);
  expect(answer.isError, `${tool}: ${answer.text.slice(0, 300)}`).toBe(false);
  return { answer, rows: (await node.nodeActs(coordinate)).slice(before) };
}

const byAgent = (whose = '') => ({ actorGaii: node.agentGaii, counterpartyGhii: whose });

async function organism(id: string, owners: string[]): Promise<void> {
  await node.storage.createOrganism({
    id, name: `Place ${id}`, description: 'x', type: 'project', interests: [], creatorGhii: owners[0], createdBy: owners[0], owners,
    admins: [], members: owners, agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: now, updatedAt: now,
  } as never);
  for (const name of owners) {
    await node.storage.createMembership({ id: `m-${id}-${name}`, organismId: id, ghii: name, role: 'creator', status: 'active', joinedAt: now } as never);
  }
}
const module_ = (name: string, registeredBy: string) => node.storage.createMsm({
  name, definition: { service: { description: 'old' } }, category: 'data', authType: 'none', actionsCount: 0, registeredBy, registeredAt: now, updatedAt: now,
} as never);
const csm = (name: string, registeredBy: string) => node.storage.createCsm({
  name, definition: { service: {} }, jsonSchemaKey: `csm.${name}`, serviceType: 'directory', registeredBy, registeredAt: now, updatedAt: now,
} as never);

beforeAll(async () => {
  node = await startAdminNode('admin-trail', routers, tools, MORE);
  const { storage, config } = node;
  helper = await node.addAgent('helper', 'alice');
  await storage.createOnboarding({ agentGaii: helper, status: 'in_progress', startedAt: now, steps: createDefaultSteps('interactive') });
  const made = await createCapability({ storage, config }, { gaii: at('alice'), isOperator: true }, {
    name: 'Shared tool', summary: 's', visibility: 'private', status: 'active', callable: true,
  } as never);
  if (!made.ok) throw new Error(made.code);
  capability = made.value.id;
  await storage.createApp({
    ownerGaii: at('alice'), ownerName: 'alice', filename: 'shop.html', versionNumber: 1,
    manifest: { name: 'shop', description: 'd', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
  } as never);
  await seedSystemPrompts(storage);
}, 120_000);
afterAll(async () => { await node.stop(); });

describe('an act in another person\'s account', () => {
  it('the origins of a person and of an agent, on REST and on MCP', async () => {
    const origins = { allowed_origins: ['https://app.example'] };
    const person = await acted('cors.set', 'PUT', `/v1/admin/ghii/${enc(at('alice'))}/cors`, origins);
    expect(person.rows).toMatchObject([byAgent(at('alice'))]);
    const agent = await acted('cors.set', 'PUT', `/v1/admin/agents/${enc(helper)}/cors`, origins);
    expect(agent.rows).toMatchObject([byAgent(at('alice'))]);
    const tool = await actedByTool('cors.clear', 'aimeat_admin_cors_set', { who: helper, origins: null });
    expect(tool.rows).toMatchObject([byAgent(at('alice'))]);
    expect((await node.actedOn('alice', 'cors')).map(e => [e.actorGaii, e.subject, e.data.action]))
      .toEqual([[node.agentGaii, at('alice'), 'set'], [node.agentGaii, helper, 'set'], [node.agentGaii, helper, 'clear']]);
    expect((await node.storage.getGHII(at('alice')))?.allowedOrigins).toEqual(['https://app.example']);
  });

  it('a reminder and a skipped onboarding step of a person\'s agent', async () => {
    const remind = await acted('agent.remind', 'POST', `/v1/admin/agents/${enc(helper)}/remind`);
    expect(remind.rows).toMatchObject([byAgent(at('alice'))]);
    const step = (await node.storage.getOnboarding(helper))!.steps[0]!.id;
    const skip = await acted('agent.skip-step', 'POST', `/v1/admin/agents/${enc(helper)}/onboarding/skip`, { step_id: step });
    expect(skip.rows).toMatchObject([byAgent(at('alice'))]);
    expect((await node.actedOn('alice', 'agent')).map(e => e.data.action)).toEqual(['remind', 'skip-step']);
  });

  it('a capability\'s override, and the call inputs of every person the answer shows', async () => {
    const override = await acted('capability.override', 'PUT', `/v1/admin/capabilities/${capability}/override`, { summary: 'changed' });
    expect(override.rows).toMatchObject([byAgent(at('alice'))]);
    for (const [i, caller] of [at('bob'), `helper#bob@${node.nodeId}`, at('opal')].entries()) {
      await node.storage.addCapabilityLog({
        id: `log-${i}`, capabilityId: capability, callerGhii: caller, input: { q: 'x' }, status: 'success', durationMs: 1, error: null, timestamp: now,
      });
    }
    const logs = await acted('capability.read-calls', 'GET', `/v1/admin/capabilities/${capability}/logs`);
    expect(logs.answer.body.data.logs).toHaveLength(3);
    // One line for bob, with both of his calls; none for the operator's own call.
    expect(logs.rows).toMatchObject([byAgent(at('bob'))]);
    expect(await node.actedOn('bob', 'capability')).toMatchObject([{ actorGaii: node.agentGaii, data: { action: 'read-calls', count: '2', name: 'Shared tool' } }]);
  });

  it('a CSM deleted, and an MSM changed and deleted', async () => {
    await csm('alice.list', 'alice');
    await module_('alice-feed', 'alice');
    expect((await acted('csm.delete', 'DELETE', '/v1/admin/csm/alice.list')).rows).toMatchObject([byAgent(at('alice'))]);
    expect((await acted('msm.update', 'PUT', '/v1/admin/msm/alice-feed', { federate: true })).rows).toMatchObject([byAgent(at('alice'))]);
    expect((await node.storage.getMsm('alice-feed'))?.federate).toBe(true);
    expect((await acted('msm.delete', 'DELETE', '/v1/admin/msm/alice-feed')).rows).toMatchObject([byAgent(at('alice'))]);
    expect(await node.storage.getMsm('alice-feed')).toBeNull();
    expect((await node.actedOn('alice', 'msm')).map(e => [e.subject, e.data.action])).toEqual([['alice-feed', 'update'], ['alice-feed', 'delete']]);
  });

  it('the owners of a repaired organism, on REST and on MCP', async () => {
    await organism('org-a', ['alice', 'bob']);
    const rest = await acted('organism.owner-add', 'POST', '/v1/admin/organisms/org-a/ownership', { ghii: 'opal' });
    expect(rest.rows.map(r => r.counterpartyGhii).sort()).toEqual([at('alice'), at('bob')]);
    await organism('org-b', ['alice']);
    const tool = await actedByTool('organism.owner-add', 'aimeat_admin_organism_owner_add', { organism_id: 'org-b', ghii: 'bob' });
    expect(tool.rows).toMatchObject([byAgent(at('alice'))]);
    expect((await node.actedOn('alice', 'organism')).map(e => [e.actorGaii, e.subject, e.data.added]))
      .toEqual([[node.agentGaii, 'Place org-a', 'opal'], [node.agentGaii, 'Place org-b', 'bob']]);
  });

  it('a second sign-in step taken off: one line in the operator\'s history, one line for the person', async () => {
    await node.storage.updateGHII(at('bob'), { totpEnabled: true, totpSecret: 'sealed' } as never);
    const reset = await actedByTool('account.totp-reset', 'aimeat_admin_totp_reset', { name: 'bob' });
    expect(reset.rows).toMatchObject([byAgent(at('bob'))]);
    const lines = (await node.storage.listAccountEvents({ ownerGhii: at('bob'), limit: 50 })).filter(e => e.kind === 'two_factor_reset_by_operator' || e.data?.area === 'account');
    expect(lines.map(e => e.kind)).toEqual(['two_factor_reset_by_operator']);
  });

  it('the search block and the search approval of a person\'s app, with the reason', async () => {
    const path = '/v1/admin/apps/alice/shop.html';
    expect((await acted('app.search-block', 'POST', `${path}/seo-block`, { blocked: true, reason: 'keyword pages' })).rows).toMatchObject([byAgent(at('alice'))]);
    expect((await acted('app.search-unblock', 'POST', `${path}/seo-block`, { blocked: false })).rows).toMatchObject([byAgent(at('alice'))]);
    node.config.appsSeoMode = 'review';
    expect((await acted('app.search-approve', 'POST', `${path}/seo-approve`, { approved: true })).rows).toMatchObject([byAgent(at('alice'))]);
    expect((await acted('app.search-withdraw', 'POST', `${path}/seo-approve`, { approved: false })).rows).toMatchObject([byAgent(at('alice'))]);
    const lines = await node.actedOn('alice', 'app');
    expect(lines.map(e => [e.subject, e.data.action])).toEqual([
      ['alice/shop.html', 'search-block'], ['alice/shop.html', 'search-unblock'], ['alice/shop.html', 'search-approve'], ['alice/shop.html', 'search-withdraw']]);
    expect(lines[0]!.data.reason).toBe('keyword pages');
  });

  it('an extension of another account installed again from the disk', async () => {
    const install = await acted('extension.install', 'POST', '/v1/admin/extensions/available/rest-connector/install', undefined, 201);
    expect(install.rows).toMatchObject([byAgent()]);
    const own = await acted('extension.reinstall', 'POST', '/v1/admin/extensions/available/rest-connector/reinstall');
    expect(own.rows).toMatchObject([byAgent()]);
    await node.storage.updateExtension('rest-connector', { installedBy: 'alice' } as never);
    const others = await acted('extension.reinstall', 'POST', '/v1/admin/extensions/available/rest-connector/reinstall');
    expect(others.rows).toMatchObject([byAgent(at('alice'))]);
    expect(await node.actedOn('alice', 'extension')).toMatchObject([{ actorGaii: node.agentGaii, subject: 'rest-connector' }]);
  });
});

describe('an act on the node', () => {
  it('maintenance mode, the version compaction, the feed backfill and a hook on REST and MCP', async () => {
    const on = await acted('maintenance.on', 'POST', '/v1/admin/maintenance', { enabled: true, message: 'back soon' });
    expect(on.rows).toMatchObject([byAgent()]);
    expect((await acted('maintenance.off', 'POST', '/v1/admin/maintenance', { enabled: false })).rows).toMatchObject([byAgent()]);
    const compact = await acted('maintenance.compact-versions', 'POST', '/v1/admin/maintenance/compact-workspace-versions', { organism_id: 'org-none' });
    expect(compact.rows).toMatchObject([{ ...byAgent(), meta: { organism: 'org-none' } }]);
    expect((await acted('maintenance.backfill-feed', 'POST', '/v1/admin/maintenance/backfill-home-feed', { owner: 'bob' })).rows).toMatchObject([byAgent()]);
    const hook = 'pre_owner_registration';
    const missing = await acted('hook.set', 'PUT', `/v1/admin/hooks/${hook}`, { when_missing: 'refuse' });
    expect(missing.rows).toMatchObject([{ ...byAgent(), meta: { hook, when_missing: 'refuse' } }]);
    expect((await acted('hook.set', 'DELETE', `/v1/admin/hooks/${hook}`)).rows).toMatchObject([{ ...byAgent(), meta: { hook, actions: '' } }]);
    expect((await actedByTool('hook.set', 'aimeat_admin_hook_set', { hook, actions: [] })).rows).toMatchObject([{ ...byAgent(), meta: { hook, actions: '' } }]);
  });

  it('group mail, mail templates and push templates', async () => {
    const mail = await acted('email.send-group', 'POST', '/v1/admin/email/send-group', { group: 'operators', subject: 'Break', body: 'b' });
    expect(mail.rows).toMatchObject([{ ...byAgent(), meta: { group: 'operators', subject: 'Break', sent: 0, total: 0 } }]);
    expect((await acted('email.templates-seed', 'POST', '/v1/admin/email/templates/seed')).rows).toMatchObject([byAgent()]);
    expect((await acted('email.templates-reset', 'POST', '/v1/admin/email/templates/reset')).rows).toMatchObject([byAgent()]);
    expect((await acted('email.template-save', 'PUT', '/v1/admin/email/templates/verification', { locale: 'fi', html: 'h', text: 't' })).rows)
      .toMatchObject([{ ...byAgent(), meta: { template: 'verification', locale: 'fi' } }]);
    expect((await acted('email.template-reset', 'DELETE', '/v1/admin/email/templates/verification?locale=fi')).rows).toMatchObject([byAgent()]);
    const push = (await node.call('GET', '/v1/admin/push', node.agentToken)).body.data.templates[0];
    expect((await acted('push.template-save', 'PUT', `/v1/admin/push/templates/${push.id}/${push.locale}`, { fields: { body: 'b' } })).rows)
      .toMatchObject([{ ...byAgent(), meta: { template: push.id, locale: push.locale } }]);
    expect((await acted('push.templates-reset', 'POST', '/v1/admin/push/templates/reset')).rows).toMatchObject([byAgent()]);
  });

  it('a genesis peer approved, suspended and removed', async () => {
    await node.storage.createGenesisPeer({
      id: 'gp1', genesisNodeId: 'far.example', genesisUrl: 'https://far.example', publicKey: 'k', status: 'pending', lastSyncAt: now, catalogueHash: '', createdAt: now, updatedAt: now,
    });
    for (const [action, method, path] of [['approve', 'POST', '/approve'], ['suspend', 'POST', '/suspend'], ['remove', 'DELETE', '']] as const) {
      expect((await acted(`genesis-peer.${action}`, method, `/v1/admin/genesis-peers/gp1${path}`)).rows).toMatchObject([{ ...byAgent(), meta: { peer: 'far.example' } }]);
    }
  });

  it('a join of another node on REST and MCP, and a trust advisory; a failed join writes nothing', async () => {
    const join = await acted('federation.join', 'POST', '/v1/admin/federation/join', { url: 'https://peer.example', tier: 'contact' });
    expect(join.rows).toMatchObject([{ ...byAgent(), meta: { node: 'peer.example', url: 'https://peer.example', tier: 'contact' } }]);
    expect((await actedByTool('federation.join', 'aimeat_admin_federation_join', { url: 'https://peer.example' })).rows).toMatchObject([{ ...byAgent(), meta: { tier: 'member' } }]);
    expect((await acted('federation.join', 'POST', '/v1/admin/federation/join', { url: 'https://down.example' }, 502)).rows).toEqual([]);
    const advisory = await acted('federation.trust-advisory', 'POST', '/v1/admin/federation/trust-advisory', { target_node: 'bad.example', advisory_type: 'warning', reason: 'spam' }, 201);
    expect(advisory.rows).toMatchObject([{ ...byAgent(), meta: { target: 'bad.example', type: 'warning' } }]);
  });

  it('a prompt changed, reset and restored, with the principal in its history; reset-all leaves its line', async () => {
    const { id, group } = (await node.storage.listSystemPrompts())[0]!;
    expect((await acted('prompt.edit', 'PATCH', `/v1/admin/prompts/${enc(id)}`, { content: 'mine' })).rows).toMatchObject([{ ...byAgent(), meta: { prompt: id, version: 2 } }]);
    expect((await node.storage.getSystemPrompt(id))?.updatedBy).toBe(node.agentGaii);
    expect((await node.storage.getSystemPromptVersions(id)).find(v => v.version === 2)?.changedBy).toBe(node.agentGaii);
    expect((await acted('prompt.restore', 'POST', `/v1/admin/prompts/${enc(id)}/versions/1/restore`)).rows).toMatchObject([{ meta: { prompt: id, version: 3, restored: 1 } }]);
    expect((await acted('prompt.reset', 'POST', `/v1/admin/prompts/${enc(id)}/reset`)).rows).toMatchObject([{ meta: { prompt: id, version: 4 } }]);
    expect((await acted('prompt.reset-group', 'POST', `/v1/admin/prompts/reset-group/${enc(group)}`)).rows).toMatchObject([{ ...byAgent(), meta: { group } }]);
    const all = await acted('prompt.reset-all', 'POST', '/v1/admin/prompts/reset-all');
    expect(all.rows).toMatchObject([{ ...byAgent(), meta: { prompts: all.answer.body.data.resetCount } }]);
    // In person: the account's own address, not a bare name.
    const own = await node.call('PATCH', `/v1/admin/prompts/${enc(id)}`, node.opToken, { content: 'mine' });
    expect(own.status).toBe(200);
    expect((await node.storage.getSystemPrompt(id))?.updatedBy).toBe(node.opGhii);
  });

  it('the usage archive pruned and the rollup rebuilt', async () => {
    const pruned = await acted('usage.archive-prune', 'POST', '/v1/admin/usage/archive/prune', { before: '2020-01-01', confirm: true });
    expect(pruned.rows).toMatchObject([{ ...byAgent(), meta: { before: '2020-01-01', calls: 0 } }]);
    expect((await acted('usage.archive-prune', 'POST', '/v1/admin/usage/archive/prune', { before: '2020-01-01' }, 400)).rows).toEqual([]);
    const from = dayNDaysAgo(1);
    expect((await acted('usage.rollup-rebuild', 'POST', '/v1/admin/usage/rollup/rebuild', { from })).rows).toMatchObject([{ ...byAgent(), meta: { from, grain: 'all' } }]);
  });
});

describe('a read of what a person did', () => {
  it('names the person when the calls were asked by actor', async () => {
    for (const actor of [at('alice'), helper]) {
      const { rows } = await acted('usage.calls', 'GET', `/v1/admin/usage/calls?actor=${enc(actor)}`);
      expect(rows).toMatchObject([{ ...byAgent(at('alice')), meta: { inspected: at('alice') } }]);
    }
    expect((await acted('usage.calls', 'GET', '/v1/admin/usage/calls?owner=bob')).rows).toMatchObject([byAgent(at('bob'))]);
    expect((await acted('usage.calls', 'GET', '/v1/admin/usage/calls')).rows).toMatchObject([{ ...byAgent(), meta: { inspected: '(all owners)' } }]);
  });

  it('records one person\'s summary on REST and MCP, and not the node\'s own report', async () => {
    expect((await acted('usage.summary', 'GET', '/v1/admin/usage/summary?owner=alice')).rows).toMatchObject([{ ...byAgent(at('alice')), meta: { report: 'day' } }]);
    expect((await actedByTool('usage.summary', 'aimeat_admin_usage', { owner: at('alice') })).rows).toMatchObject([byAgent(at('alice'))]);
    expect((await acted('usage.summary', 'GET', '/v1/admin/usage/summary')).rows).toEqual([]);
  });

  it('the compliance report: the exact principal, and a line for a stored report and the draft too', async () => {
    expect((await acted('compliance.report', 'GET', '/v1/admin/compliance/report')).rows).toMatchObject([byAgent()]);
    const kept = await acted('compliance.snapshot', 'POST', '/v1/admin/compliance/snapshot', {}, 201);
    expect(kept.rows).toMatchObject([byAgent()]);
    const id = kept.answer.body.data.id;
    expect((await acted('compliance.report', 'GET', `/v1/admin/compliance/reports?id=${id}`)).rows).toMatchObject([{ ...byAgent(), meta: { id } }]);
    expect((await acted('compliance.draft', 'GET', '/v1/admin/compliance/draft')).rows).toMatchObject([byAgent()]);
  });
});

describe('what writes no line', () => {
  it('an act in the operator\'s own account', async () => {
    await module_('opal-feed', 'opal');
    await organism('org-own', ['opal']);
    expect((await acted('msm.delete', 'DELETE', '/v1/admin/msm/opal-feed')).rows).toEqual([]);
    expect((await acted('cors.set', 'PUT', `/v1/admin/ghii/${enc(node.opGhii)}/cors`, { allowed_origins: ['https://app.example'] })).rows).toEqual([]);
    expect((await acted('organism.owner-add', 'POST', '/v1/admin/organisms/org-own/ownership', { ghii: 'bob' })).rows).toEqual([]);
  });

  it('a refused act: nothing changes and nothing is recorded', async () => {
    const before = (await node.storage.getGHII(at('alice')))?.allowedOrigins;
    expect((await acted('cors.set', 'PUT', `/v1/admin/ghii/${enc(at('alice'))}/cors`, { allowed_origins: ['not a url'] }, 400)).rows).toEqual([]);
    const other = await node.call('PUT', `/v1/admin/ghii/${enc(at('alice'))}/cors`, node.aliceToken, { allowed_origins: null });
    expect(other.status).toBe(403);
    expect((await node.storage.getGHII(at('alice')))?.allowedOrigins).toEqual(before);
  });
});
