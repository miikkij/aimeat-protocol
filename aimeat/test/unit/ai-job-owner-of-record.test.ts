/**
 * @file test/unit/ai-job-owner-of-record.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A live AI job belongs to the account whose namespace holds it (security review
 *   portion 31, u004 lead). The account holder may write `ai.jobs.<id>` through a memory route, and a
 *   restart rebuilds a waiting job from that record: the `owner` field named who paid and where the
 *   answer went, so a record naming another account ran on that account's key. Real SQLite, the
 *   real memory route, the real restart pass.
 *   - DENIAL: a job record rewritten to name another account is run for the account that holds it;
 *   - USAGE: an unchanged waiting job is queued again for its own account, as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-job-owner-of-record.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-22 -- Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { reclaimJobs } from '../../src/services/ai-jobs/internal/reclaim.js';
import { writeJob, addToActiveIndex, listLiveJobs, readJob } from '../../src/services/ai-jobs/internal/store.js';
import type { AiJobRecord } from '../../src/services/ai-jobs/types.js';

const N = 'aimeat-aijob-test-001';
const ALICE = `alice@${N}`;
const BOB = `bob@${N}`;
const ID = '11111111-2222-4333-8444-555555555555';

const job = (over: Partial<AiJobRecord> = {}): AiJobRecord => ({
  id: ID, state: 'queued', owner: ALICE, prompt: 'Write one line.', result_key: 'notes.answer', created_at: '2026-12-22T00:00:00.000Z', ...over,
} as AiJobRecord);

describe('a live AI job is run for the account that holds its record', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;
  const s = (): Storage => storage as unknown as Storage;

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N } as AimeatConfig;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
    app.use(memoryRouter(config, s()));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await writeJob(s(), job());
    await addToActiveIndex(s(), N, { jobId: ID, ownerGhii: ALICE });
  });
  afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

  const restart = async (): Promise<AiJobRecord[]> => {
    const run: AiJobRecord[] = [];
    await reclaimJobs({ storage: s(), config, isLive: () => false, enqueue: async j => { run.push(j); } }, 'boot');
    return run;
  };

  it('DENIAL: a record rewritten to name another account is not run on that account\'s key', async () => {
    const res = await fetch(`${base}/v1/memory`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: `ai.jobs.${ID}`, value: job({ owner: BOB }) }) });
    await res.text();
    const run = await restart();
    expect(run.map(j => j.owner)).toEqual([ALICE]);
    expect((await readJob(s(), ALICE, ID))?.owner).toBe(ALICE);
    expect((await listLiveJobs(s(), ALICE)).map(j => j.owner)).toEqual([ALICE]);
  });

  it('USAGE: an unchanged waiting job is queued again for its own account', async () => {
    const run = await restart();
    expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ id: ID, owner: ALICE, state: 'queued', result_key: 'notes.answer' });
  });
});
