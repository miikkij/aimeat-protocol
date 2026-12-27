/**
 * @file test/unit/closed-node-app-face.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node that shows its content to signed-in accounts only, a public write is stored
 *   at the signed-in level (services/closed-node-level.ts). The app's agent face and tool manifest
 *   are written public, so on such a node they are stored at 'members', and every reader that asked
 *   for 'public' found nothing: the publish gate refused every update for a missing face, and the
 *   app's address and tool listings served no face and no tools. On SQLite in memory: face_set on a
 *   closed node, then the publish gate, the address's read and the manifest reads; and the same
 *   'members' records on an open node, which stay unserved.
 * @usage cd aimeat && pnpm exec vitest run test/unit/closed-node-app-face.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — The tool manifest of an app only its owner opens is absent for everyone else.
 *   v1.0.0 — 2026-12-07 — Initial. Red before the change: the gate listed agent_face after face_set,
 *     and the face and the manifest read as absent on the closed node.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { writeAgentFace } from '../../src/services/app/agent-face-write.js';
import { loadPublicAgentFace } from '../../src/services/app/agent-face.js';
import { owedMissing, owedRefusal } from '../../src/services/app/internal/owed-gate.js';
import { publicManifestTools, ownPublicManifests } from '../../src/commerce/app-tool-catalog.js';
import { loadPublicToolManifest } from '../../src/services/app-tools-record/manifest-read.js';

const NODE = 'aimeat-closed-node-face-test';
const ALICE = `alice@${NODE}`;
const FACE_KEY = 'apps.club.html.agentface';
const TOOLS_KEY = 'apps.club.html.tools';

let open: AimeatConfig;
let closed: AimeatConfig;

const owner = { principal: ALICE, scopes: [], roles: ['owner'] };

async function world(): Promise<Storage> {
  const s = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await s.createGHII({ ghii: ALICE, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'alice',
    verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  await s.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: 'club.html', versionNumber: 1,
    manifest: { name: 'club', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
  });
  return s;
}

/** A record stored at the signed-in level, as a closed node stores a public write. */
async function seedMembers(s: Storage, key: string, value: unknown): Promise<void> {
  const now = new Date().toISOString();
  await s.setMemory({ key, ownerGaii: ALICE, value, visibility: 'members', tags: [], ttlHours: null,
    version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
}

const TOOLS_DOC = { version: 1, updatedAt: '2026-12-07T00:00:00.000Z', tools: [{ name: 'listMembers', description: 'Lists the members.' }] };

beforeAll(() => {
  setThisNodeId(NODE);
  open = { ...loadConfig().config, nodeId: NODE, contentAccess: 'open' };
  closed = { ...open, contentAccess: 'signed-in' };
});
afterAll(() => { setThisNodeId(null); });

describe('a closed node serves the app face and tools stored at the signed-in level', () => {
  it('face_set on a closed node meets the publish gate, and the address serves the face', async () => {
    const s = await world();
    const out = await writeAgentFace({ storage: s, config: closed }, owner, 'alice', 'club', '# Club\n\nLists the members.', {}, 'test');
    expect(out.ok, JSON.stringify(out)).toBe(true);
    if (!out.ok) return;
    expect(out.record.visibility).toBe('members');
    expect(out.served?.this_write).toBe(true);
    const missing = await owedMissing(s, closed, {
      ownerName: 'alice', ownerGhii: ALICE, filename: 'club.html', html: '<!doctype html><title>Club</title>', hasDataModel: false, lacksDataModel: false, hasDesignSpec: true, roadmapLine: 'x',
    });
    expect(missing.map(m => m.item)).not.toContain('agent_face');
    expect(await loadPublicAgentFace(s, NODE, 'alice', 'club.html', closed)).toBe('# Club\n\nLists the members.');
  });

  it('on an open node a signed-in copy is not the public face, and the gate still asks for one', async () => {
    const s = await world();
    await seedMembers(s, FACE_KEY, '# Club');
    expect(await loadPublicAgentFace(s, NODE, 'alice', 'club.html', open)).toBeNull();
    const missing = await owedMissing(s, open, {
      ownerName: 'alice', ownerGhii: ALICE, filename: 'club.html', html: '<!doctype html><title>Club</title>', hasDataModel: false, lacksDataModel: false, hasDesignSpec: true, roadmapLine: 'x',
    });
    expect(missing.map(m => m.item)).toContain('agent_face');
  });

  it('the refusal names the face in plain words and keeps the item code', () => {
    const r = owedRefusal([{ item: 'agent_face', how: 'write it' }], 'alice/club.html');
    expect(r.message).toMatch(/the app's description for AIs:/);
    expect(r.message).not.toMatch(/agent face/i);
    expect(r.details.missing).toEqual(['agent_face']);
  });

  it('a tool manifest at the signed-in level is the public manifest on a closed node only', async () => {
    const s = await world();
    await seedMembers(s, TOOLS_KEY, TOOLS_DOC);
    const rec = await s.getMemory(ALICE, TOOLS_KEY);
    expect(publicManifestTools(rec, closed)?.map(t => t.name)).toEqual(['listMembers']);
    expect(publicManifestTools(rec, open)).toBeNull();
    expect((await ownPublicManifests(s, ALICE, closed)).map(m => m.appId)).toEqual(['club.html']);
    expect(await ownPublicManifests(s, ALICE, open)).toEqual([]);
    expect((await loadPublicToolManifest(s, closed, 'alice', 'club.html', null)).state).toBe('ok');
    expect((await loadPublicToolManifest(s, open, 'alice', 'club.html', null)).state).toBe('absent');
    // An app only its owner opens: the owner reads its tools, another account and a signed-out reader do not.
    await s.setAppAccess(ALICE, 'club.html', 'owner');
    for (const [reader, state] of [[ALICE, 'ok'], [`bob@${NODE}`, 'absent'], [`alice@another-node`, 'absent'], [null, 'absent']] as const) {
      expect({ reader, state: (await loadPublicToolManifest(s, closed, 'alice', 'club.html', reader)).state }).toEqual({ reader, state });
    }
  });
});
