/**
 * @file test/unit/publish-request-waiting-cap.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The cap of twenty waiting publish requests on one account (publish-requests/store.ts),
 *   finding F-21875afb9b. Another account's principal files questions in this account (a workspace
 *   workflow naming this person for its steps, a channel delegation); the cap counted every request
 *   together, so twenty of those stopped the owner's own agents from asking anything for up to seven
 *   days. The account's own principals and other accounts' are now counted apart, each up to twenty.
 *   Proved: the other account's twenty-first question is still refused and changes nothing; the
 *   owner's agent is filed past them, and the owner approves it and the record is public. Real SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-request-waiting-cap.test.ts
 * @version-history
 *   2026-12-14 — Initial (F-21875afb9b): red on the code before the count was split (the owner's
 *     agent got TOO_MANY_REQUESTS).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { fileAsk } from '../../src/services/publish-requests/ask.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { filePublishRequest, listPublishRequests } from '../../src/services/publish-requests/store.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const NODE = 'n';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const AGENT = `claude#${ALICE}`;

let storage: Storage;
let config: AimeatConfig;
const ctx = () => ({ storage, config });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://n.test', publishGate: 'agents' } as AimeatConfig;
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  }
});

/** One question bob files in alice's account: a workflow step that names her, as team-consent.ts files it. */
const bobAsks = (i: number) => filePublishRequest(ctx(), ALICE, {
  kind: 'workflow-step',
  target: { organism: 'org-1', ws: 'ws-1', workflow: 'wf', step: `s${i}`, fingerprint: `f${i}`, kind: 'ai' },
  title: `the step "s${i}" of the workspace workflow "wf"`, name: `s${i}`,
  change: { field: 'workflow.step.doer', from: null, to: 'allowed' },
  requested_by: { principal: BOB, kind: 'person', sub: 'bob' },
  approval: {
    approver: 'owner', asks: `let the step s${i} run on your AI account`, why: 'bob named you for it.',
    approve_scope: 'ai:use', i18n: { key: 'approval_workflow_step_ai', vars: { publisher: 'bob', workflow: 'wf', step: `s${i}` } },
  },
});

describe('the waiting cap of an account', () => {
  it('another account filling twenty slots leaves the owner\'s own agent able to ask, and the owner approves it', async () => {
    for (let i = 0; i < 20; i++) expect((await bobAsks(i)).ok).toBe(true);
    // The other account's next question is refused, and nothing more waits.
    expect(await bobAsks(20)).toMatchObject({ ok: false, code: 'TOO_MANY_REQUESTS' });
    expect((await listPublishRequests(storage, ALICE)).filter(r => r.requested_by.principal === BOB)).toHaveLength(20);

    // The owner's own agent asks to make a record public.
    await storage.setMemory({
      key: 'notes.a', ownerGaii: ALICE, value: { text: 'mine' }, visibility: 'private', tags: [], ttlHours: null,
      version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    });
    const filed = await fileAsk(ctx(), 'alice', { principal: AGENT, kind: 'agent', sub: AGENT }, {
      kind: 'memory', target: { namespace: ALICE, key: 'notes.a', version: 1 }, title: 'notes.a', name: 'notes.a',
      change: { field: 'visibility', from: 'private', to: 'public' },
    });
    expect(filed.ok).toBe(true);
    if (!filed.ok) return;
    const owner = { caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] }, NODE, storage) };
    expect(await decidePublishRequest(ctx(), owner, filed.request.id, 'approve')).toMatchObject({ ok: true });
    expect((await storage.getMemory(ALICE, 'notes.a'))?.visibility).toBe('public');
  });

  it('kept: the owner\'s own principals are still held to twenty waiting at once', async () => {
    const ask = (i: number) => filePublishRequest(ctx(), ALICE, {
      kind: 'memory', target: { namespace: ALICE, key: `notes.${i}`, version: 1 }, title: `notes.${i}`, name: `notes.${i}`,
      change: { field: 'visibility', from: 'private', to: 'public' },
      requested_by: { principal: AGENT, kind: 'agent', sub: AGENT },
    });
    for (let i = 0; i < 20; i++) expect((await ask(i)).ok).toBe(true);
    expect(await ask(20)).toMatchObject({ ok: false, code: 'TOO_MANY_REQUESTS' });
    expect(await listPublishRequests(storage, ALICE)).toHaveLength(20);
  });
});
