/**
 * @file test/unit/compliance-questionnaire-version.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 52 (F-83690b617c): the version GET /v1/admin/compliance/questionnaire
 *   answers belongs to the question set it answers, also when another writer stores a set during the read.
 * @usage pnpm vitest run test/unit/compliance-questionnaire-version.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, after the change proof).
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminComplianceRouter } from '../../src/routes/admin/compliance.js';
import { effectiveQuestionnaire, readQuestionnaire, writeQuestionnaire } from '../../src/services/compliance-record/register.js';

let node: AdminNode;
beforeAll(async () => {
  node = await startAdminNode('questionnaire-version', (c, s) => [adminComplianceRouter(c, s)], undefined as never, ['compliance:read', 'compliance:write']);
}, 60_000);
afterAll(async () => { await node.stop(); });

it('a set another writer stored during the read is not replaced by the set that was read', async () => {
  const { storage, nodeId } = node;
  const set = await effectiveQuestionnaire(storage, nodeId);
  await writeQuestionnaire(storage, nodeId, { ...set, version: 'a' });
  const get = storage.getMemory.bind(storage);
  let once = true;
  storage.getMemory = async (owner: string, key: string) => {
    const rec = await get(owner, key);
    if (key === 'compliance.questionnaire' && once) { once = false; await writeQuestionnaire(storage, nodeId, { ...set, version: 'other-writer' }); }
    return rec;
  };
  const read = await node.call('GET', '/v1/admin/compliance/questionnaire', node.opToken);
  storage.getMemory = get;
  expect(once).toBe(false);
  const { questionnaire, record_version } = read.body.data;
  expect(questionnaire.version).toBe('a');
  const put = await node.call('PUT', '/v1/admin/compliance/questionnaire', node.opToken, { ...questionnaire, version: 'a2', record_version });
  expect([put.status, (await readQuestionnaire(storage, nodeId))!.version]).toEqual([409, 'other-writer']);
});
