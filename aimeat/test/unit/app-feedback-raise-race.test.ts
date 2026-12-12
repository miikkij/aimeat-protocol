/**
 * @file test/unit/app-feedback-raise-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One feedback item becomes one wish. Two raises of the same item at the same moment
 *   (two tabs, the owner and their agent) must leave one wish on the roadmap and refuse the second
 *   with ALREADY_RAISED, as a raise after the first one is refused (services/app/feedback-ops.ts
 *   raiseFeedbackFor; test/e2e-app-feedback.ts "once").
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-feedback-raise-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run on the app feedback channel).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, GHIIRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { changeAppFeedback, readAppFeedback } from '../../src/services/app/feedback.js';
import { raiseFeedbackFor } from '../../src/services/app/feedback-ops.js';
import { readAppRoadmap } from '../../src/services/app/roadmap.js';

const NODE = 'node-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost:1', appMaxSizeMb: 5 } as unknown as AimeatConfig;

async function person(storage: Storage, name: string): Promise<void> {
  const now = new Date().toISOString();
  const ghii: GHIIRecord = {
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name,
    verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false,
  };
  await storage.createGHII(ghii);
}

function app(): AppRecord {
  const content = '<!doctype html><h1>club</h1>';
  return {
    ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename: 'club.html', versionNumber: 1,
    manifest: {
      name: 'Club', description: 'a club', version: '1.0.0', category: 'tool', tags: [],
      authorDisplay: 'alice', usesCortex: [], marks: { feedback: 'on' },
    } as AppRecord['manifest'],
    mimeType: 'text/html', size: content.length, data: Buffer.from(content), createdAt: new Date().toISOString(),
  };
}

describe('raiseFeedbackFor under two concurrent raises', () => {
  it('leaves one wish on the roadmap and refuses the second raise', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    await person(storage, 'alice');
    await person(storage, 'bob');
    await storage.createApp(app());
    const appId = 'alice/club.html';
    const at = new Date().toISOString();
    await changeAppFeedback(storage, appId, rec => {
      rec.items.unshift({ id: 'fb-1', kind: 'wish', text: 'Dark mode, please.', by: `bob@${NODE}`, at, status: 'new', statusAt: at });
    });
    const alice = { sub: `alice@${NODE}`, owner: 'alice', roles: ['owner'], scopes: ['*'] };

    const [a, b] = await Promise.all([
      raiseFeedbackFor(storage, config, alice, { owner: 'alice', filename: 'club.html' }, 'fb-1', {}),
      raiseFeedbackFor(storage, config, alice, { owner: 'alice', filename: 'club.html' }, 'fb-1', {}),
    ]);

    const road = await readAppRoadmap(storage, appId);
    const wishes = (road?.entries ?? []).filter(e => e.state === 'wanted' && e.what === 'Dark mode, please.');
    const item = (await readAppFeedback(storage, appId))!.items.find(i => i.id === 'fb-1')!;
    const statuses = [a, b].map(o => (o as { status?: number }).status ?? 200).sort();

    expect({ wishes: wishes.length, statuses, itemPointsAtAWish: wishes.some(w => w.id === item.roadmapEntryId) })
      .toEqual({ wishes: 1, statuses: [200, 409], itemPointsAtAWish: true });
  });
});
