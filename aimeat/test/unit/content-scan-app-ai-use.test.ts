/**
 * @file test/unit/content-scan-app-ai-use.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The risk step of a content scan an app or an agent started (services/content/internal/scan.ts, service.ts
 *   scanFor), under a prefix that reaches several workspaces: no model is asked after the owner took ai:use
 *   away, and an app's start that calls a model counts one call against the account's AI call limit.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-scan-app-ai-use.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const prompts: string[] = [];
let during: () => Promise<void> = async () => undefined;
vi.mock('../../src/services/ai/completion.js', async (orig) => ({
  ...(await orig<object>()),
  completeForOwner: async (_s: unknown, _c: unknown, _p: string, input: { prompt: string }) => {
    prompts.push(input.prompt); await during();
    return { content: JSON.stringify({ marks: [] }), model: 'test-model' };
  },
}));
const { scanFor, scanStatusFor } = await import('../../src/services/content/service.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { makeRiskWorld, ghii, NODE, ORG, ROOT } = await import('../helpers/content-risk-world.js');

const ALICE = ghii('alice');
const SCOUT = `scout#${ALICE}`;
const WORDS = ['memory:read', 'ai:use'];
const TEXT = 'An ordinary report of the week, with the numbers of the shop and the plan for the next one.';
let w: Awaited<ReturnType<typeof makeRiskWorld>>;
const settled = async (id: string) => {
  for (let i = 0; i < 400; i++) {
    const s = await scanStatusFor(w.deps, w.decider('alice'), id);
    if (s.status !== 'running') return s;
    await new Promise((r) => { setTimeout(r, 10); });
  }
  throw new Error('the scan did not end');
};
const ask = { memory_prefix: `organism.${ORG}.`, stages: ['risk'], missing_only: false, force: true };
const docs = async (owner: string) => { for (const n of [1, 2, 3]) await w.put(owner, `${ROOT}.shared.notes.d${n}.latest`, { title: `D${n}`, markdown: `${TEXT} ${n}` }); };

beforeEach(async () => {
  prompts.length = 0; during = async () => undefined;
  w = await makeRiskWorld({ decideEnabled: false });
  await w.workspaceRisk({ detect: 'rules+ai', detectBy: ALICE });
});
afterEach(() => w.close());

describe('the risk step of a scan whose starter lost ai:use', () => {
  it('agent (control): no model is asked after the permission is taken', async () => {
    await w.storage.createAgent({ name: 'scout', owner: 'alice', gaii: SCOUT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
      defaultScopes: WORDS, createdAt: '2026-12-01T00:00:00.000Z', lastSeen: '2026-12-01T00:00:00.000Z', registeredBy: 'alice' } as never);
    await docs(SCOUT);
    during = async () => { await w.storage.setAgentScopesIf(SCOUT, WORDS, ['memory:read']); };
    const caller = callerFromAuth({ sub: SCOUT, owner: 'alice', roles: ['agent'], scopes: WORDS }, NODE, w.storage);
    await settled((await scanFor(w.deps, caller, ask)).scan.id);
    expect(prompts).toHaveLength(1);
  });

  it('app: the scan goes on without the model, and ends well', async () => {
    await grant(); await docs(ALICE);
    during = async () => { await w.storage.updateAppGrant('g1', { scopes: ['memory:read'] }); };
    const s = await settled((await scanFor(w.deps, app(), ask, 'alice/reader.html')).scan.id);
    expect(s.status).toBe('done');
    expect(s.i).toBe(s.n);
  });

  it('app: a scan under rules that ask no model counts nothing', async () => {
    await w.workspaceRisk({ detect: 'rules', detectBy: ALICE });
    w.deps.config = { ...w.deps.config, rateLimits: { ...w.deps.config.rateLimits, openrouter: { windowMs: 60_000, max: 1 } } };
    await grant(); await docs(ALICE);
    for (let n = 0; n < 3; n++) await settled((await scanFor(w.deps, app(), ask, 'alice/reader.html')).scan.id);
    expect(prompts).toHaveLength(0);
  });

  const grant = () => w.storage.createAppGrant({ grantId: 'g1', app: 'alice/reader.html', appName: 'Reader', appOrigin: 'https://r.test', owner: 'alice', gaii: ALICE,
    scopes: WORDS, createdAt: new Date().toISOString(), revoked: false } as never);
  const app = () => callerFromAuth({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: WORDS }, NODE, w.storage);

  it('app: no model is asked after the permission is taken', async () => {
    await grant(); await docs(ALICE);
    during = async () => { await w.storage.updateAppGrant('g1', { scopes: ['memory:read'] }); };
    await settled((await scanFor(w.deps, app(), ask, 'alice/reader.html')).scan.id);
    expect(prompts).toHaveLength(1);
  });

  it('app: the start of a scan that calls a model counts one AI call', async () => {
    w.deps.config = { ...w.deps.config, rateLimits: { ...w.deps.config.rateLimits, openrouter: { windowMs: 60_000, max: 1 } } };
    await grant(); await docs(ALICE);
    await settled((await scanFor(w.deps, app(), ask, 'alice/reader.html')).scan.id);
    expect(prompts.length).toBeGreaterThan(0);
    await expect(scanFor(w.deps, app(), ask, 'alice/reader.html')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});
