/**
 * @file test/unit/cache-package-scans.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The knowledge package scans (services/knowledge/shared.ts, GET /v1/catalogue/knowledge)
 *   are cached under MEMORY_PACKAGES_TAG, and a memory change drops them only when it names a key under
 *   `packages/` or names no keys (services/process/cache-invalidation.ts, ChangeEvent.keys; decision 7 of
 *   2026-12-13, finding F-a306cb84dc of the M4 review: every memory write on the node made the next
 *   library read scan every package again).
 *
 *   - A write that names a key outside `packages/` keeps the scan; one under `packages/` drops it.
 *   - A change that names no keys, or more than CHANGE_KEYS_MAX, drops it, as every change did before.
 *   - An owner-only write still names its keys, and the owner-only rule is unchanged.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cache-package-scans.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (decision 7 of 2026-12-13).
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { clearCache } from '../../src/services/cache.js';
import { dropCachesForChange } from '../../src/services/process/cache-invalidation.js';
import {
  emitChange, emitRecordChangeAt, emitRecordChangePriorUnknownAt, onChangeEvent, offChangeEvent, CHANGE_KEYS_MAX, type ChangeEvent,
} from '../../src/services/event-bus.js';
import { sharedKnowledgeManifests } from '../../src/services/knowledge/shared.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'package-scan-node';
const ALICE = `alice@${NODE}`;

/** A storage that counts the node-wide package scans and holds no package. */
function countingStorage(): { storage: Storage; scans: () => number } {
  let n = 0;
  const storage = {
    listAllMemoryMeta: async () => { n++; return { items: [], total: 0 }; },
    getMemoryByKeysAnyOwner: async () => [],
  } as unknown as Storage;
  return { storage, scans: () => n };
}

/** Run `emit` with the node's cache listener armed, as server-bootstrap/process-buffers.ts arms it. */
function withListener(emit: () => void): ChangeEvent[] {
  const seen: ChangeEvent[] = [];
  const listener = (evt: ChangeEvent) => { seen.push(evt); dropCachesForChange(evt); };
  onChangeEvent(listener);
  try { emit(); } finally { offChangeEvent(listener); }
  return seen;
}

beforeEach(() => { clearCache(); setThisNodeId(NODE); });
afterAll(() => { clearCache(); setThisNodeId(null); });

describe('the package scans and the keys a memory change names', () => {
  it('a write outside packages/ keeps the cached scan', async () => {
    const { storage, scans } = countingStorage();
    await sharedKnowledgeManifests(storage, NODE);
    const seen = withListener(() => emitRecordChangeAt(['notes/today'], 'memory', ALICE, 'public'));
    expect(seen[0]?.keys).toEqual(['notes/today']);
    await sharedKnowledgeManifests(storage, NODE);
    expect(scans()).toBe(1);
  });

  it('a workspace write outside packages/ keeps it too', async () => {
    const { storage, scans } = countingStorage();
    await sharedKnowledgeManifests(storage, NODE);
    withListener(() => emitChange('memory', undefined, ['organism.o1.w.ws-1.shared.notes.n1.draft']));
    await sharedKnowledgeManifests(storage, NODE);
    expect(scans()).toBe(1);
  });

  it('a write under packages/ drops it', async () => {
    const { storage, scans } = countingStorage();
    await sharedKnowledgeManifests(storage, NODE);
    withListener(() => emitRecordChangePriorUnknownAt(['notes/a', 'packages/p1/manifest'], 'memory', ALICE, 'private'));
    await sharedKnowledgeManifests(storage, NODE);
    expect(scans()).toBe(2);
  });

  it('a change that names no keys drops it, as before', async () => {
    const { storage, scans } = countingStorage();
    await sharedKnowledgeManifests(storage, NODE);
    withListener(() => emitChange('memory'));
    await sharedKnowledgeManifests(storage, NODE);
    expect(scans()).toBe(2);
  });

  it('a change of more keys than one event names drops it', async () => {
    const { storage, scans } = countingStorage();
    await sharedKnowledgeManifests(storage, NODE);
    const many = Array.from({ length: CHANGE_KEYS_MAX + 1 }, (_, i) => `notes/n${i}`);
    const seen = withListener(() => emitChange('memory', undefined, many));
    expect(seen[0]?.keys).toBeUndefined();
    await sharedKnowledgeManifests(storage, NODE);
    expect(scans()).toBe(2);
  });

  it('an owner-only write keeps its owner-only mark and names its key', () => {
    const seen = withListener(() => emitRecordChangeAt(['notes/mine'], 'memory', ALICE, 'private', 'owner'));
    expect(seen[0]).toMatchObject({ domain: 'memory', ownerGaii: ALICE, ownerOnly: true, keys: ['notes/mine'] });
  });

  it('an owner-only write under packages/ drops the scan, since a private manifest can be shared with members', async () => {
    const { storage, scans } = countingStorage();
    await sharedKnowledgeManifests(storage, NODE);
    withListener(() => emitRecordChangeAt(['packages/p2/manifest'], 'memory', ALICE, 'private', 'private'));
    await sharedKnowledgeManifests(storage, NODE);
    expect(scans()).toBe(2);
  });
});
