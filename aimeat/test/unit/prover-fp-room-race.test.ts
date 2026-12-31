/**
 * @file test/unit/prover-fp-room-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Requests of one participant that arrive together at two processes stay within its limit, on SQLite
 *   and PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fp-room-race.test.ts
 * @version-history
 *   2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async () => ({ ok: true })),
    later: () => undefined,
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { datasetIdOf, offerIdOf } from '../../src/services/dataspace-record/contract.js';
import { listNegotiations } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation } from '../../src/services/dataspace/negotiation.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('prover-fp-room-race');
const PG_URL = process.env.DATABASE_URL ?? '';
const LIMIT = 5;
const provs: Array<{ name: string; processes: Storage[] }> = [];
beforeAll(async () => {
    provs.push({ name: 'sqlite', processes: [new SqliteStorage(':memory:') as unknown as Storage] });
    if (PG_URL) provs.push({ name: 'postgres-kysely', processes: [await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }), await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL })] });
}, 60_000);
afterAll(async () => { for (const p of provs) for (const s of p.processes) await (s as unknown as { close?: () => unknown }).close?.(); });

describe('requests of one participant that arrive together', () => {
    it.each([['sqlite'], ['postgres-kysely']])('%s', async (name) => {
        const processes = provs.find(p => p.name === name)?.processes;
        if (!processes) return;
        const open: number[] = [];
        for (let round = 0; round < 6; round++) {
            const nodeId = `unit-${randomUUID().slice(0, 8)}`;
            const owner = `alice${randomUUID().slice(0, 8)}`;
            const ghii = `${owner}@${nodeId}`;
            const config = { ...loadConfig().config, nodeId, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceTrustedIssuers: '', dataspaceMaxProcessesPerParticipant: LIMIT } as AimeatConfig;
            const published = await publishPackage({ storage: processes[0]!, config }, ghii, {
                name: 'open-table', changes: 'First.', visibility: 'public', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
            } as Parameters<typeof publishPackage>[2], { gaii: ghii, kind: 'manual' });
            expect(published.ok, JSON.stringify(published)).toBe(true);
            await Promise.all(Array.from({ length: 60 }, (_v, i) => requestNegotiation({ storage: processes[i % processes.length]!, config }, { id: 'did:web:bob.example', method: 'dcp' }, {
                '@context': [], '@type': 'ContractRequestMessage', consumerPid: `urn:uuid:${randomUUID()}`, callbackAddress: 'https://bob.example/cb',
                offer: { '@id': offerIdOf(owner, 'open-table', 'open'), target: datasetIdOf(owner, 'open-table') },
            })));
            open.push((await listNegotiations(processes[0]!, ghii)).length);
        }
        expect(open, `open requests after 60 at once, limit ${LIMIT}`).toEqual(open.map(() => LIMIT));
    }, 180_000);
});
