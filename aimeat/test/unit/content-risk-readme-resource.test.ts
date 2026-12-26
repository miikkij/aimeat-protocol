/**
 * @file test/unit/content-risk-readme-resource.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two reads of the content risk hold (security review portion 41). A workspace's readme
 *   follows the workspace's rules as its documents do: a readme that an import restored where arriving
 *   content is held is held from other people's AIs, and an overview gives no line of it. The MCP
 *   resource of a memory entry gives the entry's marks in `_meta.content_risk`, and no words when the
 *   entry is held from the reader. On a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-readme-resource.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerCoreResources } from '../../src/mcp/core-resources.js';
import { readerFor, readerForAgent } from '../../src/services/classification/reader.js';
import { markText } from '../../src/services/content/internal/risk-core.js';
import { listRiskItemsFor, releaseHeldFor } from '../../src/services/content/internal/risk-hold.js';
import { flushContentRisk } from '../../src/services/content/risk-intake.js';
import { riskTextOf } from '../../src/services/content/internal/risk-text.js';
import { collectWorkspaceSummary } from '../../src/services/structure/overview.js';
import { WS_EXPORT_VERSION } from '../../src/services/workspace/operations/export.js';
import { restoreWorkspace } from '../../src/services/workspace/operations/import.js';
import { INJECTION, ORG, PHRASE, ROOT, SYSTEM, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

let w: RiskWorld;
beforeEach(async () => { w = await makeRiskWorld(); });
afterEach(async () => { await flushContentRisk(); w.close(); });

const agentOf = (name: string): string => `claude#${ghii(name)}`;

describe('the readme of a restored workspace', () => {
  const restore = async (readme: string): Promise<string> => {
    const made = await restoreWorkspace(w.storage, w.config, {
      orgId: ORG, importerGaii: ghii('alice'), importerOwner: 'alice', images: new Map(),
      caller: { principal: ghii('alice'), targetGaii: ghii('alice'), owner: 'alice', roles: ['owner'], scopes: [] },
      data: {
        aimeatWorkspaceExport: WS_EXPORT_VERSION, exportedAt: new Date().toISOString(), source: { organismId: 'other', ws: 'other', nodeId: 'other' }, name: 'Restored',
        manifest: { manifestVersion: '1', name: 'Restored', kind: 'project', objectTypes: [{ name: 'notes', namespace: 'shared.notes', kind: 'document', writeRole: 'member' }] },
        readme, config: null, schemas: {}, sections: {}, sources: null, objects: [], images: [], leftOut: [],
      } as never,
    });
    await flushContentRisk();
    return (made as { ws: string }).ws;
  };
  const line = async (ws: string, who: { ai: string } | { person: string }): Promise<string | null> => {
    const name = 'ai' in who ? who.ai : who.person;
    const reader = 'ai' in who ? readerForAgent(w.deps, agentOf(name)) : readerFor(w.deps, { sub: name, owner: name, roles: ['owner'], scopes: [] } as never);
    return (await collectWorkspaceSummary(w.storage, w.config, { orgId: ORG, ws, viewerGaii: 'ai' in who ? agentOf(name) : ghii(name), reader })).readme;
  };
  const holdArrivals = () => w.put(SYSTEM, `organism.${ORG}.meta.contentclass`, { v: 1, risk: { on_intake: 'hold' }, by: ghii('dave'), at: new Date().toISOString() });

  it('is held from another member\'s AI where arriving content is held, and given once released', async () => {
    await holdArrivals();
    const ws = await restore(INJECTION);
    expect(await line(ws, { ai: 'carol' })).toBeNull();
    const [item] = await listRiskItemsFor(w.deps, w.decider('dave'), 'held');
    expect(item).toMatchObject({ status: 'held', where: { kind: 'workspace', ws } });
    expect(await line(ws, { person: 'carol' })).toContain(PHRASE);
    expect(await line(ws, { ai: 'alice' })).toContain(PHRASE);
    await releaseHeldFor(w.deps, w.decider('dave'), item!.ref);
    expect(await line(ws, { ai: 'carol' })).toContain(PHRASE);
  });

  it('use kept: ordinary words, and marked words where nothing is held, are given', async () => {
    expect(await line(await restore(INJECTION), { ai: 'carol' })).toContain(PHRASE);
    await holdArrivals();
    expect(await line(await restore('Notes of the spring project.'), { ai: 'carol' })).toBe('Notes of the spring project.');
  });
});

describe('a memory entry read as an MCP resource', () => {
  const KEY = `${ROOT}.shared.notes.n1.latest`;
  type Contents = { contents: Array<{ text?: string; _meta?: { content_risk?: { marked?: boolean; held?: unknown }; content_risk_warning?: string } }> };
  const read = async (key: string) => {
    const seen = new Map<string, (uri: URL, vars: Record<string, string>) => Promise<Contents>>();
    registerCoreResources({ registerResource: (name: string, _t: unknown, _m: unknown, cb: never) => { seen.set(name, cb); } } as never, w.storage, w.config, agentOf('carol'));
    return (await seen.get('agent-memory')!(new URL(`aimeat://memory/${encodeURIComponent(key)}`), { key: encodeURIComponent(key) })).contents[0]!;
  };
  beforeEach(async () => { await w.put(agentOf('carol'), KEY, { title: 'Plan', markdown: INJECTION }); });
  /** Bob wrote the words of this document, as a publish marks them. */
  const mark = () => markText(w.deps, { subject: { kind: 'memory', owner: agentOf('carol'), key: KEY }, text: riskTextOf({ title: 'Plan', markdown: INJECTION }), point: 'shared-write', writer: ghii('bob') });

  it('held: the marks and the hold come in _meta, and the text is null', async () => {
    await w.workspaceRisk({ on_shared_write: 'hold' });
    await mark();
    const got = await read(KEY);
    expect(got.text).toBe('null');
    expect(got._meta?.content_risk?.held).toBeTruthy();
    expect(JSON.stringify(got)).not.toContain(PHRASE);
  });

  it('not held: the text is the value, with the marks and the warning in _meta', async () => {
    await mark();
    const got = await read(KEY);
    expect(got.text).toContain(PHRASE);
    expect(got._meta?.content_risk).toMatchObject({ marked: true });
    expect(got._meta?.content_risk?.held).toBeUndefined();
    expect(got._meta?.content_risk_warning).toContain('Content risk');
  });

  it('the agent\'s own notes come as before, with no _meta', async () => {
    await w.put(agentOf('carol'), 'notes.own', { text: INJECTION });
    const got = await read('notes.own');
    expect(JSON.parse(got.text!)).toEqual({ text: INJECTION });
    expect(got._meta).toBeUndefined();
  });
});
