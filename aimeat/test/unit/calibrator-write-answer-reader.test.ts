/**
 * @file test/unit/calibrator-write-answer-reader.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Prompt Calibrator's changes answer (routes/calibrator.ts over
 *   services/calibrator/projects.ts, which aimeat_calibrator runs too), on SQLite with a real
 *   classification policy: a project or batch the owner labelled so an AI may not see it answers
 *   NOT_FOUND to the owner's agent on an update and a new batch, as it does on a read, and the record
 *   is left as it was; the owner in person and the agent on an unlabelled project change and read as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/calibrator-write-answer-reader.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-29 — A new prompt version of a labelled project (security review portion 92, J-1).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 69: F-844ba5766a).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { calibratorRouter } from '../../src/routes/calibrator.js';
import { memoryTarget, setLabel, type LabelActor } from '../../src/services/classification/labels.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const NODE = 'aimeat-unit-calwrite-001';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, classificationMode: 'all' } as AimeatConfig;
const AS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
  bot: { sub: `bot#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['memory:read-as-owner', 'memory:write-as-owner'] },
};
const actor: LabelActor = { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human' };

let storage: Storage;
let server: Server;
let base = '';

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  await hideFromAiOnNode(storage, NODE);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const as = req.headers['x-as']; if (typeof as === 'string') req.auth = AS[as] as never; next(); });
  app.use(calibratorRouter(config, storage));
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise(resolve => server.close(resolve));
  (storage as unknown as SqliteStorage).close();
});

async function ask(as: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', 'x-as': as }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const parsed = await res.json() as { data?: Record<string, any>; error?: { code: string } };
  return { status: res.status, data: parsed.data as Record<string, any>, code: parsed.error?.code, text: JSON.stringify(parsed) };
}

/** A project of alice's with a prompt version, a candidate model and one batch. */
async function project(name: string) {
  const made = await ask('alice', 'POST', '/v1/calibrator', { name });
  expect(made.status).toBe(201);
  const id = made.data.project.projectId as string;
  expect((await ask('alice', 'PUT', `/v1/calibrator/${id}`, { candidateModels: [{ id: `model-${name}`, label: `secret-model-${name}` }] })).status).toBe(200);
  expect((await ask('alice', 'POST', `/v1/calibrator/${id}/versions`, { prompt: `secret-prompt-${name}` })).status).toBe(201);
  const batch = await ask('alice', 'POST', `/v1/calibrator/${id}/batches`, { promptVersion: 1 });
  expect(batch.status).toBe(201);
  return { id, batchId: batch.data.batch.batchId as string };
}
const hide = (key: string) => setLabel({ storage, config }, actor, memoryTarget(ALICE, key), { label: HIDDEN_LABEL });

describe('a labelled project and batch, to the owner\'s agent', () => {
  it('an update, a batch update and a new batch answer NOT_FOUND, as the reads do, and change nothing', async () => {
    const { id, batchId } = await project('labelled');
    await hide(`calibrator.${id}.project`);
    await hide(`calibrator.${id}.batch.${batchId}`);
    const projectBefore = (await storage.getMemory(ALICE, `calibrator.${id}.project`))!;
    const batchBefore = (await storage.getMemory(ALICE, `calibrator.${id}.batch.${batchId}`))!;
    // The reads withhold both records from the agent.
    expect((await ask('bot', 'GET', `/v1/calibrator/${id}`)).code).toBe('NOT_FOUND');
    expect((await ask('bot', 'GET', `/v1/calibrator/${id}/batches/${batchId}`)).code).toBe('NOT_FOUND');

    const update = await ask('bot', 'PUT', `/v1/calibrator/${id}`, {});
    expect(update.text).not.toContain('secret-model-labelled');
    expect(update).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    const batchUpdate = await ask('bot', 'PUT', `/v1/calibrator/${id}/batches/${batchId}`, {});
    expect(batchUpdate).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    const newBatch = await ask('bot', 'POST', `/v1/calibrator/${id}/batches`, { promptVersion: 1 });
    expect(newBatch.text).not.toContain('secret-model-labelled');
    expect(newBatch).toMatchObject({ status: 404, code: 'NOT_FOUND' });

    // Nothing was written: the two records are as they were, and no second batch was made.
    expect(await storage.getMemory(ALICE, `calibrator.${id}.project`)).toMatchObject({ version: projectBefore.version, value: projectBefore.value });
    expect(await storage.getMemory(ALICE, `calibrator.${id}.batch.${batchId}`)).toMatchObject({ version: batchBefore.version, value: batchBefore.value });
    expect((await ask('alice', 'GET', `/v1/calibrator/${id}/batches`)).data.batches).toHaveLength(1);
  });
});

describe('a new prompt version', () => {
  const versions = async (id: string) => (await storage.listMemory(ALICE, { prefix: `calibrator.${id}.version.` })).map(m => m.key).sort();

  it('of a project the agent may not see answers NOT_FOUND, with a prompt or without, and stores nothing', async () => {
    const { id } = await project('closed');
    await hide(`calibrator.${id}.project`);
    const before = (await storage.getMemory(ALICE, `calibrator.${id}.project`))!;
    for (const body of [{ prompt: 'from the agent' }, {}]) {
      expect(await ask('bot', 'POST', `/v1/calibrator/${id}/versions`, body)).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    }
    expect(await storage.getMemory(ALICE, `calibrator.${id}.project`)).toMatchObject({ version: before.version, value: before.value });
    expect(await versions(id)).toEqual([`calibrator.${id}.version.1`]);
  });

  it('KEPT: the owner makes one of the labelled project, the agent of an unlabelled one, and two at once get two numbers', async () => {
    const closed = await project('mine');
    await hide(`calibrator.${closed.id}.project`);
    expect(await ask('alice', 'POST', `/v1/calibrator/${closed.id}/versions`, { prompt: 'second' })).toMatchObject({ status: 201, data: { version: { version: 2 } } });

    const open = await project('open');
    expect((await ask('bot', 'POST', `/v1/calibrator/${open.id}/versions`, {})).code).toBe('INVALID_BODY');
    const two = await Promise.all(['a', 'b'].map(prompt => ask('bot', 'POST', `/v1/calibrator/${open.id}/versions`, { prompt })));
    expect(two.map(r => r.status)).toEqual([201, 201]);
    expect(two.map(r => r.data.version.version).sort()).toEqual([2, 3]);
    expect((await ask('bot', 'GET', `/v1/calibrator/${open.id}`)).data.project.currentVersion).toBe(3);
  });
});

describe('the uses that stay', () => {
  it('the owner in person updates the labelled project and batch, and reads the change', async () => {
    const { id, batchId } = await project('own');
    await hide(`calibrator.${id}.project`);
    await hide(`calibrator.${id}.batch.${batchId}`);
    const up = await ask('alice', 'PUT', `/v1/calibrator/${id}`, { name: 'renamed' });
    expect(up).toMatchObject({ status: 200, data: { project: { name: 'renamed' } } });
    expect((await ask('alice', 'GET', `/v1/calibrator/${id}`)).data.project.name).toBe('renamed');
    expect((await ask('alice', 'PUT', `/v1/calibrator/${id}/batches/${batchId}`, { status: 'running' })).data.batch.status).toBe('running');
    expect((await ask('alice', 'GET', `/v1/calibrator/${id}/batches/${batchId}`)).data.batch.status).toBe('running');
    const more = await ask('alice', 'POST', `/v1/calibrator/${id}/batches`, { promptVersion: 1 });
    expect(more.status).toBe(201);
    expect(more.data.batch.models[0].modelLabel).toBe('secret-model-own');
  });

  it('the agent updates an unlabelled project and batch and makes a new batch, and reads them', async () => {
    const { id, batchId } = await project('plain');
    const up = await ask('bot', 'PUT', `/v1/calibrator/${id}`, { name: 'by-agent' });
    expect(up).toMatchObject({ status: 200, data: { project: { name: 'by-agent' } } });
    expect((await ask('bot', 'GET', `/v1/calibrator/${id}`)).data.project.name).toBe('by-agent');
    expect((await ask('bot', 'PUT', `/v1/calibrator/${id}/batches/${batchId}`, { status: 'done' })).data.batch.status).toBe('done');
    expect((await ask('bot', 'GET', `/v1/calibrator/${id}/batches/${batchId}`)).data.batch.status).toBe('done');
    const more = await ask('bot', 'POST', `/v1/calibrator/${id}/batches`, { promptVersion: 1 });
    expect(more).toMatchObject({ status: 201, data: { batch: { models: [{ modelLabel: 'secret-model-plain' }] } } });
    expect((await ask('bot', 'GET', `/v1/calibrator/${id}/batches`)).data.batches).toHaveLength(2);
  });
});
