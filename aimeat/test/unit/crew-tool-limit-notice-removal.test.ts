/**
 * @file test/unit/crew-tool-limit-notice-removal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool-limit notice (services/crews/tool-limit-notice.ts) while its account is erased
 *   or its agent is removed. The notice is sent from a memory-write listener after the write has
 *   answered, so it can have read the definition before the removal and write after it: then the
 *   "told" record and the bell notice stay under an identity the next holder of the name receives.
 * @usage cd aimeat && pnpm exec vitest run test/unit/crew-tool-limit-notice-removal.test.ts
 *   With PostgreSQL: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/crew-tool-limit-notice-removal.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-22 -- Initial (change-prover run).
 */
import { describe, it, expect } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseDuring, holdFirst, NODE, now, people, twoProviders } from './erasure-test-kit.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { serviceNamespaceOf } from '../../src/services/service-records.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { tellToolLimitReached } from '../../src/services/crews/tool-limit-notice.js';

requirePostgresWhenAsked('crew-tool-limit-notice-removal.test.ts');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const KEY = 'agents.star.statistics.custom.runs';
const TOLD = 'crew-tool-limit-told.star';
const config = { nodeId: NODE } as AimeatConfig;

async function ranPastItsLimit(s: Storage, gaii: string): Promise<void> {
  const put = (key: string, value: unknown) => s.setMemory({ key, ownerGaii: gaii, value, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() } as never);
  await put('crews.registry.star', { version: 1, revision: 1, publishedAt: now(), publishedBy: gaii, agent_name: 'star', doc: { agent_name: 'star', tool_limits: { web: 5 } } });
  await put(KEY, { recent: [{ outcome: 'ok', tool_limits: { web: { limit: 5, used: 5, refused: 1 } }, tool_limits_notice: { by: 'node', revision: 1 } }] });
}
const left = async (s: Storage, ghii: string) => ({
  told: !!(await s.getMemory(serviceNamespaceOf(ghii), TOLD)),
  notices: (await s.listMemory(ghii, { prefix: 'notif.' })).filter(r => (r.value as { type?: string }).type === 'agent_tool_limit').length,
});

describe.each(names)('the tool limit notice and a removal (%s)', (name) => {
  it('a notice in progress stores nothing after the account is erased', async () => {
    const s = storageOf(name);
    const p = await people(s);
    await ranPastItsLimit(s, p.star);
    const held = holdFirst(s, 'getMemory', 'after', a => a[1] === TOLD);
    try {
      await eraseDuring(s, p, held, tellToolLimitReached({ storage: s, config }, p.star, KEY));
    } finally { held.restore(); }
    expect(await s.getOwner(p.alice)).toBeNull();
    expect(await left(s, p.aliceGhii)).toEqual({ told: false, notices: 0 });
  });

  it('a notice in progress stores no record of the agent after the agent is removed', async () => {
    const s = storageOf(name);
    const p = await people(s);
    await ranPastItsLimit(s, p.star);
    const held = holdFirst(s, 'getMemory', 'after', a => a[1] === TOLD);
    try {
      const told = tellToolLimitReached({ storage: s, config }, p.star, KEY);
      await held.began;
      const out = await removeAgent({ storage: s, config, closeMcpSessions: () => 0 } as never, { owner: p.alice, principal: p.alice, ownerInPerson: true }, 'star');
      expect(out.ok).toBe(true);
      held.release();
      await told;
    } finally { held.restore(); }
    expect((await left(s, p.aliceGhii)).told).toBe(false);
  });
});
