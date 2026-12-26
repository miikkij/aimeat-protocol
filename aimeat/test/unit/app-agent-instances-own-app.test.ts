/**
 * @file test/unit/app-agent-instances-own-app.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of an app's hosted agents holds the agents of that app only, when the cut name of
 *   its bundled agent is the name of another app's agent too. The list and the status ask one rule
 *   (services/app-agents/app-agent-link.ts isAnotherAppsAgent).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-agent-instances-own-app.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U8, the list beside the status).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { appAgentInstances, appAgentStatus } from '../../src/services/app/agent-deploy.js';
import { ownProposedAgentName, proposedAgentName } from '../../src/models/crew-def-schemas.js';

const NODE = 'node-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost:1', appMaxSizeMb: 5 } as unknown as AimeatConfig;
const AGENT = 'weekly-report-of-the-whole-shop';
const FIRST = 'stock-counter.html', SECOND = 'stock-orders.html';
const NAME = proposedAgentName(AGENT, `alice/${FIRST}`);
const OWN = ownProposedAgentName(NAME, `alice/${SECOND}`);
let raw: SqliteStorage;
let s: Storage;
let seq = 0;

function app(filename: string): AppRecord {
  const content = `<!doctype html><h1>${filename}</h1>`;
  return {
    ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename, versionNumber: 1,
    manifest: { name: filename, description: 'an app', version: '1.0.0', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [], cortex: { agents: [{ agent_name: AGENT }] } } as never,
    mimeType: 'text/html', size: content.length, data: Buffer.from(content), createdAt: new Date().toISOString(),
  };
}
const agent = (name: string, owner: string) => {
  const at = new Date().toISOString();
  return s.createAgent({ name, owner, gaii: `${name}#${owner}@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: at, lastSeen: at } as never);
};
const approved = async (name: string, owner: string, filename: string) => {
  const at = new Date().toISOString();
  const id = `p${++seq}`;
  await s.setMemory({ key: `agents.proposals.${id}`, ownerGaii: `${owner}@${NODE}`, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
    value: { id, name, state: 'approved', proposed_at: at, source_app: { app_id: `alice/${filename}`, agent_name: AGENT, definition_hash: 'h' } } });
};
const listed = async (filename: string, callerOwner: string | null = 'bob') => {
  const out = await appAgentInstances(s, config, { appOwner: 'alice', filename, agentName: AGENT, callerOwner, auth: null, viewerIdentity: callerOwner && `${callerOwner}@${NODE}` });
  if (!out.ok) throw new Error(out.message);
  return out.view.instances.map(i => ({ name: i.name, owner: i.owner, is_yours: i.is_yours })).sort((a, b) => a.owner.localeCompare(b.owner));
};

beforeEach(async () => {
  raw = new SqliteStorage(':memory:');
  s = raw as unknown as Storage;
  const now = new Date().toISOString();
  for (const n of ['alice', 'bob', 'carol']) {
    await s.createGHII({ username: n, nodeId: NODE, ghii: `${n}@${NODE}`, displayName: n, verificationLevel: 0, ownerName: n, createdAt: now, updatedAt: now, totpEnabled: false } as never);
  }
  await s.createApp(app(FIRST));
  await s.createApp(app(SECOND));
});
afterEach(() => { raw.close(); });

describe('the hosted agents of an app', () => {
  it('do not hold an agent another app\'s proposal made, for its owner or for anybody else', async () => {
    expect(proposedAgentName(AGENT, `alice/${SECOND}`)).toBe(NAME);
    await agent(NAME, 'bob');
    await approved(NAME, 'bob', FIRST);
    expect(await listed(FIRST)).toEqual([{ name: NAME, owner: 'bob', is_yours: true }]);
    expect(await appAgentStatus(s, config, { appOwner: 'alice', filename: SECOND, agentName: AGENT, callerOwner: 'bob', auth: null })).toMatchObject({ ok: true, view: { state: 'none' } });
    expect(await listed(SECOND)).toEqual([]);
    expect(await listed(SECOND, 'carol')).toEqual([]);
    expect(await listed(SECOND, null)).toEqual([]);
  });

  it('hold the second app\'s own agent under its own name, for its owner and for others', async () => {
    await agent(NAME, 'bob'); await approved(NAME, 'bob', FIRST);
    await agent(OWN, 'bob'); await approved(OWN, 'bob', SECOND);
    expect(await listed(SECOND)).toEqual([{ name: OWN, owner: 'bob', is_yours: true }]);
    expect(await listed(SECOND, 'carol')).toEqual([{ name: OWN, owner: 'bob', is_yours: false }]);
    expect(await listed(FIRST, 'carol')).toEqual([{ name: NAME, owner: 'bob', is_yours: false }]);
  });

  it('hold an agent with no proposal, and one whose proposal names no app, as before', async () => {
    await agent(NAME, 'carol');
    expect(await listed(FIRST)).toEqual([{ name: NAME, owner: 'carol', is_yours: false }]);
    expect(await listed(SECOND)).toEqual([{ name: NAME, owner: 'carol', is_yours: false }]);
  });
});
