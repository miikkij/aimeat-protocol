/**
 * @file test/unit/incident-names-record-line.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account named like the first word of another account's capability
 *   keeps that capability's name in the record of the start step that lists it
 *   (services/capabilities/visibility-words.ts, services/incident-record/person-names.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-names-record-line.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 45, round 7).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { twoProviders, people, now, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { loadConfig } from '../../src/config.js';
import { buildCapabilityRecord } from '../../src/services/capabilities/record.js';
import { CAPABILITY_VISIBILITY_WORDS_KEY, settleUnknownCapabilityVisibilityOnce } from '../../src/services/capabilities/visibility-words.js';

requirePostgresWhenAsked('incident-names-record-line');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE };

describe.each(names)('%s: an account named like the first word of a capability', (backend) => {
  it.each(['', ': this year', ': 2026 -> 2027'])('its erasure keeps the capability name "<word>%s" in the start step\'s record', async (rest) => {
    const s = storageOf(backend);
    const p = await people(s);
    const capName = `${p.alice}${rest}`, id = `cap-${randomUUID()}`;
    await s.createCapability(buildCapabilityRecord(
      { ownerGhii: p.bobGhii, schemaHash: 'x', status: 'active', now: now() },
      { id, name: capName, visibility: 'team' as never },
    ));
    await s.deleteMemory(`system@${NODE}`, CAPABILITY_VISIBILITY_WORDS_KEY);
    await settleUnknownCapabilityVisibilityOnce(s, { nodeId: NODE });
    const kept = async () => ((await s.getMemory(`system@${NODE}`, CAPABILITY_VISIBILITY_WORDS_KEY))!.value as { capabilities: { id: string; name: string }[] })
      .capabilities.find(c => c.id === id)!.name;
    expect(await kept()).toBe(capName);
    expect((await eraseOwner(s, NODE, p.alice, config)).nameReservedFor).toBeUndefined();
    expect((await s.getCapability(id))?.name, 'the capability itself').toBe(capName);
    expect(await kept()).toBe(capName);
  });
});
