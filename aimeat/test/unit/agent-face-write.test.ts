/**
 * @file test/unit/agent-face-write.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description face_set writes the app's agent face in the app owner's own record, whoever calls,
 *   so what it writes is what the app's address serves (services/app/agent-face-write.ts). On SQLite
 *   in memory: an agent caller with only memory:write, an owner copy already there, then
 *   loadPublicAgentFace, the read the address makes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-face-write.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-07 — loadPublicAgentFace takes the node's content access.
 *   v1.0.0 — 2026-12-03 — Initial. Red before the change: the agent's write landed in its own
 *     namespace and the address went on serving the owner copy.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { writeAgentFace, faceSetAnswer } from '../../src/services/app/agent-face-write.js';
import { loadPublicAgentFace } from '../../src/services/app/agent-face.js';

const NODE = 'aimeat-agent-face-write-test';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#alice@${NODE}`;
const KEY = 'apps.club.html.agentface';

let config: AimeatConfig;

/** A caller as the node MCP hands it over: the agent identity, role agent, the session's scopes. */
const agent = { principal: AGENT, scopes: ['memory:write'], roles: ['agent'] };

async function world(): Promise<Storage> {
  const s = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await s.createGHII({ ghii: ALICE, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'alice',
    verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  await s.createAgent({ name: 'claude', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50,
    morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
  await s.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: 'club.html', versionNumber: 1,
    manifest: { name: 'club', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
  });
  return s;
}

/** A public face stored straight into one namespace, as an earlier writer left it. */
async function seedFace(s: Storage, ownerGaii: string, text: string): Promise<void> {
  const now = new Date().toISOString();
  await s.setMemory({ key: KEY, ownerGaii, value: text, visibility: 'public', tags: [], ttlHours: null,
    version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
}

beforeAll(() => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE };
});
afterAll(() => { setThisNodeId(null); });

describe('face_set writes the face the address serves', () => {
  it('an agent replaces the owner copy that is there, and the address serves the new text', async () => {
    const s = await world();
    await seedFace(s, ALICE, '# Old\n\nThe face the app wrote.');
    const out = await writeAgentFace({ storage: s, config }, agent, 'alice', 'club', '# New\n\nWhat face_set wrote.', {}, 'test');
    expect(out.ok, JSON.stringify(out)).toBe(true);
    if (!out.ok) return;
    expect(out.record.ownerGaii).toBe(ALICE);
    expect(out.served).toEqual({ owner_gaii: ALICE, version: 2, this_write: true });
    expect(await loadPublicAgentFace(s, NODE, 'alice', 'club.html', config)).toBe('# New\n\nWhat face_set wrote.');
    // Nothing lands in the agent's own namespace.
    expect(await s.getMemory(AGENT, KEY)).toBeNull();
    expect(faceSetAnswer(out).note).toMatch(/An AI that opens the app's address now reads this description/);
  });

  it('an agent copy an earlier face_set left stays behind the owner record written now', async () => {
    const s = await world();
    await seedFace(s, AGENT, '# Earlier\n\nThe agent copy.');
    const out = await writeAgentFace({ storage: s, config }, agent, 'alice', 'club.html', '# Now\n\nThe owner record.', {}, 'test');
    expect(out.ok && out.served).toEqual({ owner_gaii: ALICE, version: 1, this_write: true });
    expect(await loadPublicAgentFace(s, NODE, 'alice', 'club.html', config)).toBe('# Now\n\nThe owner record.');
  });

  it('refuses an ecosystem app and a federated session before anything is written', async () => {
    const s = await world();
    const eco = await writeAgentFace({ storage: s, config }, { principal: `eco:shop#alice@${NODE}`, scopes: ['memory:write'], roles: ['ecosystem'] }, 'alice', 'club', '# Face', {}, 'test');
    expect(!eco.ok && eco.code).toBe('FORBIDDEN');
    const visitor = await writeAgentFace({ storage: s, config }, { principal: 'bob@other-node', scopes: ['memory:write'], roles: ['owner'], federated: true }, 'alice', 'club', '# Face', {}, 'test');
    expect(!visitor.ok && visitor.code).toBe('FORBIDDEN');
    expect(await s.getMemory(ALICE, KEY)).toBeNull();
  });
});
