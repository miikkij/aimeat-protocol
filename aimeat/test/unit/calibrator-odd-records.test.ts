/**
 * @file test/unit/calibrator-odd-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Prompt Calibrator's reads of its own records: a project, version, batch or dimension
 *   of another form is left out or reads incomplete, and the page's list, its detail and an update still
 *   answer, with what fits as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/calibrator-odd-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-11).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { readerFor } from '../../src/services/classification/reader.js';
import {
  createBatch, createProject, createVersion, getProject, listBatches, listProjects, listVersions, projectDetail, updateBatch,
} from '../../src/services/calibrator/projects.js';

const ODD: unknown[] = [null, 5, 'text', [], {}, [null]];
const WORDS = '我能吞下玻璃而不傷身體 مرحبا 👩‍👩‍👧‍👦 𝄞';
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-02T10:00:00.000Z';
let node: AiUnitNode;
let n = 0;
let reader: ReturnType<typeof readerFor>;
beforeEach(async () => {
  node = await aiUnitNode({ nodeId: `aimeat-cal-odd-${n++}` });
  reader = readerFor(node, { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never);
});
afterEach(() => node.close());
const put = (key: string, value: unknown, tag: string) => node.storage.setMemory({
  key: `calibrator.${key}`, ownerGaii: node.owner, value, visibility: 'private', tags: ['calibrator', tag], ttlHours: null, version: 1, createdAt: T1, updatedAt: T1,
} as never);
const data = <T>(r: { ok: true; data: T } | { ok: false; code: string }): T => { if (!r.ok) throw new Error(r.code); return r.data; };
const batch = (id: string, over: Record<string, unknown> = {}) => ({ batchId: id, projectId: 'p', promptVersion: 1, createdAt: T1, status: 'done', models: [{ modelId: 'm', modelLabel: WORDS, step2_analysis: { overallScore: 4 } }], ...over });

describe('the calibrator with records of another form', () => {
  beforeEach(async () => {
    for (const [i, v] of ODD.entries()) {
      await put(`odd${i}.project`, v, 'project');
      await put(`p.version.odd${i}`, v, 'version');
      await put(`p.batch.odd${i}`, v, 'batch');
    }
    await put('p.project', { projectId: 'p', name: WORDS, createdAt: T2, status: 'active', candidateModels: [null, 5, { id: 'm', label: 'M', modelId: 'x/m' }], currentVersion: 1, analysisPromptTemplate: { a: 1 }, later_field: 1 }, 'project');
    await put('q.project', { projectId: 5, name: 'Q', createdAt: 5, candidateModels: 'x' }, 'project');
    await put('p.version.1', { version: 1, prompt: WORDS, changelog: 'Initial version', createdAt: T1 }, 'version');
    await put('p.version.2', { version: 2, prompt: WORDS, changelog: 'Next', createdAt: T1 }, 'version');
    await put('p.batch.b1', batch('b1'), 'batch');
    await put('p.batch.b2', batch('b2', { createdAt: T2, models: [null, 'x', { modelId: 'm', step2_analysis: { overallScore: 'high' } }] }), 'batch');
    await put('p.batch.b3', batch('b3', { createdAt: {}, models: { a: 1 } }), 'batch');
    await put('p.dimensions', { a: 1 }, 'dimensions');
  });

  it('lists the projects that can be read, newest first, with their numbers', async () => {
    const { projects } = data(await listProjects(node, node.owner, reader));
    expect(projects.map(p => p.name)).toEqual([WORDS, 'Q']);
    expect(projects[0]).toMatchObject({ projectId: 'p', later_field: 1, latestAvgScore: 4, modelCount: 1 });
    expect(projects[1]).toMatchObject({ projectId: 'q', batchCount: 0, modelCount: 0 });
  });

  it('opens the project, its versions and its batches', async () => {
    expect(data(await getProject(node, node.owner, reader, 'p')).project).toMatchObject({ name: WORDS, later_field: 1 });
    expect((await getProject(node, node.owner, reader, 'odd2')).ok).toBe(false);
    expect((await projectDetail(node, node.owner, reader, 'odd2')).ok).toBe(false);
    const detail = data(await projectDetail(node, node.owner, reader, 'p'));
    const versions = data(await listVersions(node, node.owner, reader, 'p')).versions;
    const batches = data(await listBatches(node, node.owner, reader, 'p')).batches;
    expect(versions.map(v => v.version)).toEqual([1, 2]);
    expect(batches.map(b => b.batchId)).toEqual(['b2', 'b1', 'b3']);
    expect(batches[0]).toMatchObject({ modelCount: 1, scores: [{ modelId: 'm', overallScore: null }] });
    expect(batches[1]).toMatchObject({ modelCount: 1, scores: [{ modelId: 'm', modelLabel: WORDS, overallScore: 4 }] });
    expect(detail.versions).toEqual(versions);
    expect(detail.batches).toEqual(batches);
    expect(detail.currentVersion).toMatchObject({ prompt: WORDS });
  });

  it('starts a batch and adds the dimensions an update found', async () => {
    const made = data(await createBatch(node, node.owner, reader, 'p', { promptVersion: 1 })).batch;
    expect(made.models).toHaveLength(1);
    const models = [null, { modelId: 'm', step2_analysis: { dimensions: [null, 5, { name: WORDS }] } }];
    expect((await updateBatch(node, node.owner, reader, 'p', made.batchId as string, { models })).ok).toBe(true);
    expect(data(await getProject(node, node.owner, reader, 'p')).dimensions).toMatchObject([{ name: WORDS }]);
    expect((await updateBatch(node, node.owner, reader, 'p', made.batchId as string, { models: 5 })).ok).toBe(true);
  });

  it('a new project works from end to end', async () => {
    const id = data(await createProject(node, node.owner, { name: WORDS })).project.projectId as string;
    expect(data(await createVersion(node, node.owner, reader, id, { prompt: WORDS })).version).toMatchObject({ version: 1, prompt: WORDS });
    data(await createBatch(node, node.owner, reader, id, { promptVersion: 1 }));
    expect(data(await listProjects(node, node.owner, reader)).projects[0]).toMatchObject({ projectId: id, batchCount: 1, latestAvgScore: null });
  });
});
