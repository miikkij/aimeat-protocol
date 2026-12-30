/**
 * @file test/unit/install-set-repeat-agent-state.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An install set applied again reports the state of a crew agent its owner approved, and
 *   changes nothing on it: a stopped agent stays stopped. The first apply still proposes the agent, and
 *   the owner's own deploy still starts a stopped one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/install-set-repeat-agent-state.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { deployAgents, newAppliedRecord, type AppliedRecord } from '../../src/services/install/set-apply.js';
import { deployAppAgent } from '../../src/services/app/agent-deploy.js';
import { readProposal, settleProposal } from '../../src/services/agent/proposals.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';

const NODE = 'n1', OWNER = 'bob', GHII = `${OWNER}@${NODE}`, GROUP = 'shop::seller', FILE = 'shop.html', ID = `${GROUP}/app-shop/shopkeeper`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
const at = new Date().toISOString();
const crew = (goal = 'Find out what this person sells.') => ({
  agent_name: 'shopkeeper', display_name: 'Shopkeeper', description: 'Interviews the shop owner.', scopes: ['memory:read'],
  agents: [{ role: 'Interviewer', goal, backstory: 'You ask short questions.', allow_delegation: false }],
  tasks: [{ id: 'interview', description: 'Interview the owner: {{ctx.prompt}}', expected_output: 'What the person said.', agent: 'Interviewer' }],
  process: 'sequential',
});
const bundle = { agents: [{ groupId: GROUP, app: 'app-shop', agent: 'shopkeeper' }] } as never;

let storage: Storage;
let record: AppliedRecord;
const writeApp = (version: number, def: object) => storage.createApp({
  ownerGaii: GHII, ownerName: OWNER, filename: FILE, versionNumber: version, forkable: true,
  manifest: { name: 'Shop', description: 'A shop', version: `${version}.0.0`, category: 'utility', tags: [], authorDisplay: OWNER, usesCortex: [], cortex: { agents: [def] } },
  mimeType: 'text/html', size: 3, data: Buffer.from('<p>'), createdAt: at,
} as never);
const apply = () => deployAgents({ storage, config } as never, bundle, record);

/** The set proposed the agent, and the owner approved it. */
async function approved(): Promise<string> {
  await apply();
  const step = record.agents[ID];
  expect(step).toMatchObject({ result: 'proposed' });
  const proposal = (await readProposal({ storage, config }, OWNER, step.proposal_id!))!;
  await storage.createAgent({
    name: proposal.name, displayName: 'Shopkeeper', owner: OWNER, gaii: `${proposal.name}#${GHII}`, publicKey: 'pk', trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: ['memory:read'], createdAt: at, lastSeen: at,
  } as never);
  await settleProposal({ storage, config }, OWNER, proposal, 'approved');
  return proposal.name;
}
const stopped = async (name: string) => !!(await storage.getAgent(`${name}#${GHII}`))?.stoppedAt;

describe('an install set applied again and the agent its owner approved', () => {
  beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await writeApp(1, crew());
    const inst = await storage.createInstance({
      id: 'inst-1', packageGroupId: GROUP, packageRecordId: 'p1', packageVersion: 'v1', owner: OWNER, ownerGhii: GHII, label: 'Shop',
      installedComponents: [{ componentId: 'app-shop', type: 'app', registeredAs: FILE, originalHash: 'h', customized: false }],
      status: 'installed', installedAt: at, updatedAt: at,
    } as never);
    record = newAppliedRecord(OWNER, { group_id: GROUP, local_group_id: GROUP, node_id: null, version: 'v1', name: 'Shop' }, 'startup');
    record.packages[GROUP] = { instance_id: inst.id } as never;
  });

  it('leaves the agent its owner stopped as it is, and says that it is stopped', async () => {
    const name = await approved();
    await setAgentStopped({ storage, config }, OWNER, GHII, name, true);
    await apply();
    expect(await stopped(name)).toBe(true);
    expect(record.agents[ID]).toMatchObject({ result: 'present' });
    expect(record.agents[ID].detail).toMatch(/stopped/);
    await apply();
    expect(await stopped(name)).toBe(true);
  });

  it("publishes no newer definition to it, and says that the app has one", async () => {
    const name = await approved();
    await writeApp(2, crew('Find out what this person needs.'));
    await apply();
    expect(record.agents[ID]).toMatchObject({ result: 'present' });
    expect(record.agents[ID].detail).toMatch(/newer definition/);
    expect(await stopped(name)).toBe(false);
  });

  it('reports a running agent, and the owner\'s own deploy starts a stopped one', async () => {
    const name = await approved();
    await apply();
    expect(record.agents[ID]).toMatchObject({ result: 'present' });
    await setAgentStopped({ storage, config }, OWNER, GHII, name, true);
    const own = await deployAppAgent(storage, config, {
      callerOwner: OWNER, appOwner: OWNER, filename: FILE, agentName: 'shopkeeper', undeploy: false,
      principal: { sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] },
    });
    expect(own).toMatchObject({ ok: true, view: { kind: 'started', changed: true } });
    expect(await stopped(name)).toBe(false);
  });
});
