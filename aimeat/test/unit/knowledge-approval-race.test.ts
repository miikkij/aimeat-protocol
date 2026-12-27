/**
 * @file test/unit/knowledge-approval-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An approved knowledge publish request writes on the versions it checked (security review
 *   2026-12-14, the appliers' "check, then write without the version"). apply-knowledge.ts compared each
 *   entry's version and digest, then services/knowledge/sharing.ts set the entry's record public on
 *   whatever version stood: an entry rewritten between the check and that write was published with
 *   content the owner never saw. Now the entry's record is written only on the version checked; a moved
 *   entry ends the request outdated, its record stays private and its manifest line is set back. Kept: an
 *   unchanged entry is approved and is public. Real SQLite, through decidePublishRequest as the owner.
 * @usage cd aimeat && pnpm exec vitest run test/unit/knowledge-approval-race.test.ts
 * @version-history
 *   2026-12-14 — Initial: the race case was red on the code before the writes were bound (the
 *     rewritten entry became public).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { fileAsk } from '../../src/services/publish-requests/ask.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const N = 'n';
const ALICE = `alice@${N}`;
const AGENT = `claude#${ALICE}`;
const ENTRY = 'packages/p1/e1';
const MANIFEST = 'packages/p1/manifest';

let base: Storage;
let config: AimeatConfig;

function rec(key: string, value: unknown, tags: string[]): MemoryRecord {
  const at = new Date().toISOString();
  return { key, ownerGaii: ALICE, value, visibility: 'private', tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at };
}

beforeEach(async () => {
  base = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: N, baseUrl: 'https://n.test', publishGate: 'agents' } as AimeatConfig;
  await base.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  await base.setMemory(rec(MANIFEST, {
    type: 'knowledge-package', name: 'Field notes', version: '1.0.0', author: 'alice', content_type: 'research',
    tags: [], language: 'en', synthesis: { level: 'original', description: 'notes' },
    sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
    entries: [{ key: ENTRY, title: 'e1', visibility: 'private' }],
  }, ['knowledge-package']));
  await base.setMemory(rec(ENTRY, { text: 'asked' }, ['knowledge-entry']));
});

async function fileAndApprove(storage: Storage) {
  const filed = await fileAsk({ storage: base, config }, 'alice', { principal: AGENT, kind: 'agent', sub: AGENT }, {
    kind: 'knowledge', target: { namespace: ALICE, package_id: 'p1', version: 1, entries: JSON.stringify({ [ENTRY]: 1 }) },
    title: 'the entry e1 of Field notes', name: 'e1', change: { field: 'entries', from: 'private', to: 'public' },
  });
  if (!filed.ok) throw new Error(filed.message);
  const owner = { caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] }, N, storage) };
  return decidePublishRequest({ storage, config }, owner, filed.request.id, 'approve');
}

describe('an approved knowledge request', () => {
  it('does not publish an entry rewritten between the check and the write', async () => {
    // The writer rewrites the entry just as the approval writes the manifest, after the checks ran.
    let rewritten = false;
    const storage = new Proxy(base, {
      get(t, p) {
        if (p === 'setMemory' || p === 'setMemoryIfVersion') {
          const fn = Reflect.get(t, p) as (r: MemoryRecord, v?: number) => Promise<unknown>;
          return async (r: MemoryRecord, v?: number) => {
            if (r.key === MANIFEST && !rewritten) { rewritten = true; await t.setMemory(rec(ENTRY, { text: 'unseen' }, ['knowledge-entry'])); }
            return fn.call(t, r, v);
          };
        }
        const v = Reflect.get(t, p);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    }) as Storage;
    const out = await fileAndApprove(storage);
    expect(rewritten).toBe(true);
    expect(out).toMatchObject({ ok: false, code: 'OUTDATED' });
    // Read back: the rewritten entry is private, and its line in the manifest says so.
    const entry = await base.getMemory(ALICE, ENTRY);
    expect([entry?.visibility, entry?.value]).toEqual(['private', { text: 'unseen' }]);
    const line = ((await base.getMemory(ALICE, MANIFEST))?.value as { entries: Array<{ visibility: string }> }).entries[0]!.visibility;
    expect(line).toBe('private');
  });

  it('kept: the owner approves an unchanged entry and it is public', async () => {
    expect(await fileAndApprove(base)).toMatchObject({ ok: true });
    const entry = await base.getMemory(ALICE, ENTRY);
    expect([entry?.visibility, entry?.value]).toEqual(['public', { text: 'asked' }]);
    const line = ((await base.getMemory(ALICE, MANIFEST))?.value as { entries: Array<{ visibility: string }> }).entries[0]!.visibility;
    expect(line).toBe('public');
  });
});
