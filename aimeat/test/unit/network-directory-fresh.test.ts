/**
 * @file test/unit/network-directory-fresh.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The network's directory shows a capability only while its node is connected (federation
 *   phase C.3, R15; services/federation/network/directory.ts): a member's list that came within
 *   DIRECTORY_FRESH_MS is listed, one older than that is not, and a tag:<t> entry only to a member whose
 *   credential carries the tag. The E2E suite e2e-federation-network-reach proves the rest over real nodes;
 *   a node that is off for ten minutes is proved here, with the time given.
 * @usage pnpm exec vitest run test/unit/network-directory-fresh.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase C.3).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { DIRECTORY_FRESH_MS, directoryFor, keepMemberDirectory } from '../../src/services/federation/network/directory.js';
import type { HubMember, HubNetwork } from '../../src/services/federation/network/store.js';

const SQLITE_PATH = `./test/.network-directory-fresh-${process.pid}.db`;
const config = { nodeId: 'aimeat-unit-dir-hub', baseUrl: 'https://hub.test' };
let storage: Storage;

const flags = { shareCatalogue: true };
const member = (nodeId: string, tags: string[] = []): HubMember => ({
  nodeId, nodeUrl: `https://${nodeId}.test`, publicKey: 'k', role: 'koti', tags, serial: nodeId,
  issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
const network = (members: HubMember[]): HubNetwork => ({
  id: 'unit-dir', name: 'Unit', createdAt: '', createdBy: 'alice',
  roles: [{ id: 'koti', name: 'Home', tier: 'member', flags, ttl_days: 30, connects_to: '*' }],
  rulesVersion: 1, rules: { text: '{}', signature: '' }, revocationsVersion: 1, revocations: { text: '{}', signature: '' }, members,
} as unknown as HubNetwork);

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch file */ } }
});

describe('the network directory lists a capability only while its node is connected', () => {
  it('lists a fresh list, not one older than DIRECTORY_FRESH_MS, and a tag entry only to a tagged member', async () => {
    const offering = member('aimeat-unit-offer');
    const tagged = member('aimeat-unit-eu', ['eu']);
    const plain = member('aimeat-unit-plain');
    const net = network([offering, tagged, plain]);
    expect(await keepMemberDirectory(storage, net.id, offering.nodeId, [
      { id: 'cap-net', name: 'Net', summary: 's', visibility: 'network' },
      { id: 'cap-eu', name: 'Eu', summary: 's', visibility: 'tag:eu' },
      { id: 'cap-bad', name: 'Bad', summary: 's', visibility: 'public' },
    ])).toBe(2);
    const now = Date.now();
    const toTagged = await directoryFor(storage, config, net, tagged, now + 60_000);
    expect(toTagged.map(e => e.id).sort()).toEqual(['cap-eu', 'cap-net']);
    const toPlain = await directoryFor(storage, config, net, plain, now + 60_000);
    expect(toPlain.map(e => e.id)).toEqual(['cap-net']);
    // The node stopped sending: past the window its capabilities leave the directory.
    expect(await directoryFor(storage, config, net, tagged, now + DIRECTORY_FRESH_MS + 60_000)).toEqual([]);
  });
});
