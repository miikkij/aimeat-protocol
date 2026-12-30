/**
 * @file test/unit/expiry-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A length of time from outside the node ends in a date the node can write
 *   (src/utils/expiry.ts):
 *   - another server's `expires_in` is clamped to ten years, and a value that is no number means the
 *     token does not expire: a new sign-in, a renewal, Instagram's own renewal and Entra ID's token;
 *   - a length the caller gives (a consent's `ttl_hours`, a share's `days`, a workflow consent's `days`)
 *     is refused over ten years with one sentence, on the node MCP and on the connector;
 *   - the lengths people use work as before.
 * @structure another server's number · the caller's number
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/expiry-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-9 and V8-10).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BASE_URL, NODE, connectionNode, installUpstream, jsonAnswer, type ConnectionNode, type Upstream } from '../helpers/connection-fixture.js';
import { standingAccount } from '../helpers/standing-account.js';
import { TEAM_NODE, workflowTeamUnit } from '../helpers/workflow-team-unit.js';
import { completeAuthorization, startAuthorization } from '../../src/services/connections/oauth.js';
import { ensureFreshCredential } from '../../src/services/connections/refresh.js';
import { renewInstagram } from '../../src/services/connections/internal/social-finish.js';
import { bindingHash } from '../../src/services/oauth/round-secrets.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { agentSessionCaller, callerFromAuth } from '../../src/services/caller-context.js';
import { registerConsentTools } from '../../src/mcp/consent.js';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { shareWithParty } from '../../src/services/party-service/service.js';
import { decideStepConsent } from '../../src/services/workflow-team/team-ops.js';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const YEAR_MS = 365 * 86_400_000;
const TEN_YEARS_MS = 10 * YEAR_MS;
/** How far from now an ISO time is, in milliseconds. */
const ahead = (iso: string | null | undefined): number => Date.parse(String(iso)) - Date.now();
const near = (value: number, wanted: number): boolean => Math.abs(value - wanted) < 60_000;

describe('another server\'s number', () => {
  const ALICE = `alice@${NODE}`;
  let node: ConnectionNode;
  let up: Upstream;
  let expiresIn: unknown;
  beforeEach(async () => {
    node = connectionNode();
    await standingAccount(node.storage, 'alice');
    up = installUpstream((c) => {
      if (c.url.href === 'https://api.x.com/2/oauth2/token') return jsonAnswer({ access_token: 'at', refresh_token: 'rt', expires_in: expiresIn });
      if (c.url.pathname === '/2/users/me') return jsonAnswer({ data: { id: 'x1', username: 'alice' } });
      if (c.url.pathname === '/refresh_access_token') return jsonAnswer({ access_token: 'ig-next', expires_in: expiresIn });
      throw new Error(`nothing answers ${c.method} ${c.url.href}`);
    });
  });
  afterEach(() => { up.restore(); });

  /** A whole sign-in at X, then the expiry of the connection it made. */
  const signIn = async (): Promise<string | null | undefined> => {
    const out = await startAuthorization(node.ctx, {
      principal: ALICE, provider: 'x', mode: 'personal', returnUrl: '/', bindBrowser: () => bindingHash('browser'), bindCookie: 'plain',
    });
    if (!out.ok) throw new Error(`${out.code}: ${out.reason}`);
    const state = new URL(out.authorizeUrl).searchParams.get('state')!;
    const done = await completeAuthorization(node.ctx, { state, code: 'the-code', binding: 'browser', callbackTag: '', iss: '' } as Parameters<typeof completeAuthorization>[1]);
    expect(done, `${BASE_URL}: the sign-in finishes`).toMatchObject({ ok: true });
    return (await node.storage.listConnections({ principal: ALICE }))[0]!.expiresAt;
  };
  const renew = async (): Promise<string | null | undefined> => {
    const row = await node.connect({ provider: 'x', expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await ensureFreshCredential(node.ctx, row.id)).toMatchObject({ ok: true, credential: { accessToken: 'at' } });
    return (await node.storage.getConnection(row.id))!.expiresAt;
  };
  const instagram = async (): Promise<string | null | undefined> => {
    const out = await renewInstagram('ig-now');
    return out.ok ? out.expiresAt : undefined;
  };

  it('past what a date holds ends in ten years', async () => {
    for (const huge of [1e300, 9_007_199_254_740_991, 1e13]) {
      expiresIn = huge;
      expect(near(ahead(await signIn()), TEN_YEARS_MS), `sign-in ${huge}`).toBe(true);
      expect(near(ahead(await renew()), TEN_YEARS_MS), `renewal ${huge}`).toBe(true);
      expect(near(ahead(await instagram()), TEN_YEARS_MS), `Instagram ${huge}`).toBe(true);
    }
  });

  it('under zero ends now, and a value that is no number means the token does not expire', async () => {
    expiresIn = -1e300;
    expect(near(ahead(await signIn()), 0)).toBe(true);
    for (const none of [undefined, null, 'soon', ['3600'], {}, true]) {
      expiresIn = none;
      expect(await renew(), String(none)).toBeNull();
      expect(near(ahead(await instagram()), 60 * 86_400_000), 'Instagram says 60 days when Meta gives none').toBe(true);
    }
  });

  it('USE KEPT: two hours are two hours', async () => {
    expiresIn = 7200;
    expect(near(ahead(await signIn()), 7_200_000)).toBe(true);
    expect(near(ahead(await renew()), 7_200_000)).toBe(true);
    expect(near(ahead(await instagram()), 7_200_000)).toBe(true);
  });
});

describe('the caller\'s number', () => {
  const N = 'expiry-limits-node';
  const ALICE = `alice@${N}`;
  const AGENT = `claude#alice@${N}`;
  type Tool = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let grant: Tool;

  beforeEach(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig;
    const at = new Date().toISOString();
    for (const name of ['alice', 'bob']) {
      await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at } as never);
      await storage.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    }
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['consent:manage'], createdAt: at, lastSeen: at } as never);
    await recordDatapackageAudiencesOnce(storage as never, { nodeId: N } as never);
    const tools = new Map<string, Tool>();
    const mcp = { registerTool: (name: string, ...rest: unknown[]) => { tools.set(name, rest[rest.length - 1] as Tool); }, registerResource: () => undefined, registerPrompt: () => undefined, server: {} };
    const scopes = ['consent:manage', 'memory:read', 'memory:write'];
    registerConsentTools(mcp as never, storage as unknown as Storage, config, () => AGENT, () => undefined, () => undefined, scopes,
      () => agentSessionCaller(AGENT, 'alice', scopes, N, storage as unknown as Storage));
    grant = tools.get('aimeat_consent_grant')!;
  });
  afterEach(() => { setThisNodeId(null); storage.close(); });

  const consent = (ttl_hours?: number) => ({ target_gaii: `bob@${N}`, data_pattern: 'garden.*', purpose: 'a test', scope: 'local', ...(ttl_hours === undefined ? {} : { ttl_hours }) });

  it('aimeat_consent_grant refuses more than ten years with a sentence, and grants nothing', async () => {
    for (const hours of [1e9, 87_601, Number.MAX_VALUE, 0, -1]) {
      const out = await grant(consent(hours));
      expect(out.isError, String(hours)).toBe(true);
      expect(out.content[0]!.text).toContain('INVALID_INPUT');
      expect(out.content[0]!.text).toContain('at most 87600');
    }
    for (const holder of [AGENT, `alice@${N}`]) expect(await storage.listConsents(holder)).toEqual([]);
  });

  it('USE KEPT: half an hour, two days, ten years and no end are granted', async () => {
    for (const hours of [0.5, 48, 87_600]) {
      const out = await grant(consent(hours));
      expect(out.isError, out.content[0]!.text).toBeFalsy();
      expect(near(ahead((JSON.parse(out.content[0]!.text) as { expires_at: string }).expires_at), hours * 3_600_000)).toBe(true);
    }
    const open = await grant(consent());
    expect((JSON.parse(open.content[0]!.text) as { expires_at: unknown }).expires_at).toBeNull();
  });

  it('the connector\'s tool gives the same refusal and sends nothing', async () => {
    const sent: unknown[] = [];
    const client = { post: async (_path: string, body: unknown) => { sent.push(body); return { ok: true }; } };
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_consent_grant')!;
    const run = async (hours?: number) => tool.handler({ client } as never, consent(hours) as never);
    for (const hours of [1e9, 0]) await expect(run(hours)).rejects.toThrow('at most 87600');
    expect(sent).toEqual([]);
    await run(48);
    await run();
    expect(near(ahead((sent[0] as { expires: string }).expires), 48 * 3_600_000)).toBe(true);
    expect(sent[1]).not.toHaveProperty('expires');
  });

  it('a share of a data package refuses the days before it makes the party, and 30 days are 30 days', async () => {
    const deps = { storage: storage as never, config };
    const made = await publishPackage(deps, ALICE, { name: 'spending', title: 'Spending', changes: 'x', visibility: 'private', resources: [{ name: 'rows', rows: [{ town: 'Oulu', total: 3 }], schema: 'infer' }] } as never, { gaii: ALICE, kind: 'manual' });
    expect(made.ok).toBe(true);
    const ctx = { deps, caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage as never) } as never;
    const share = (over: Record<string, unknown>) => shareWithParty(ctx, { name: 'reader', package: 'spending', purpose: 'a test', kind: 'program', ...over });
    for (const days of [1e9, 3651, 0]) {
      expect(await share({ days }), String(days)).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
      expect(await share({ days, name: undefined, recipient: 'bob@other-node' })).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    }
    const ok = await share({ days: 30 });
    expect(ok).toMatchObject({ ok: true, data: { party_created: true } });
    expect(near(ahead((ok as unknown as { data: { share: { expires: string } } }).data.share.expires), 30 * 86_400_000)).toBe(true);
    expect(await share({ days: 30, name: undefined, recipient: 'bob@other-node' })).toMatchObject({ ok: true });
  });

  it('a workflow consent with days it cannot hold is refused, not given without an end', async () => {
    setThisNodeId(TEAM_NODE);
    const step = { id: 'write', description: 'Write', required_to_function: 'none', by: { owner: 'carol' }, action: { kind: 'ai', prompt: 'Write.', result_to_key: 'organism.org-1.w.ws-one.laskut.digest-{run}' } } as unknown as WorkflowStep;
    const t = await workflowTeamUnit({ alice: 'creator', carol: 'member' });
    expect(await t.draft('alice', 'digest', { steps: [step] })).toMatchObject({ ok: true });
    expect(await t.publish('alice', 'digest')).toMatchObject({ ok: true });
    const decide = (days?: unknown) => decideStepConsent({ storage: t.storage, config: t.config }, t.person('carol'), t.where(), 'digest', 'write', { decision: 'allow', ...(days === undefined ? {} : { days }) });
    for (const days of [3651, 1e12, 0, -1, 1.5, '30', Number.NaN]) {
      expect(await decide(days), String(days)).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    }
    const month = await decide(30);
    expect(month).toMatchObject({ ok: true, data: { state: 'allowed' } });
    expect(near(ahead((month as { data: { expires: string } }).data.expires), 30 * 86_400_000)).toBe(true);
    expect(await decide()).toMatchObject({ ok: true, data: { state: 'allowed' } });
  });
});
