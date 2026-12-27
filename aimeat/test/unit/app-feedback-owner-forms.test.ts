/**
 * @file test/unit/app-feedback-owner-forms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app feedback service finds the app from every reference the node MCP tools take:
 *   `user:alice`, `alice@this-node` and the name without `.html` (services/app/feedback-ops.ts
 *   feedbackApp, through services/app-record/app-ref.ts). The REST route and the CLI dispatch hand the
 *   reference to this service as sent, so they answered NOT_FOUND where the node MCP found the app
 *   (security review portion 75, coherence C1). Another node's identity still finds nothing here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-feedback-owner-forms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 75, C1).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, GHIIRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { readFeedbackFor } from '../../src/services/app/feedback-ops.js';
import { runAsNode } from '../../src/utils/gaii.js';

const NODE = 'node-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost:1', appMaxSizeMb: 5 } as unknown as AimeatConfig;
const alice = { sub: `alice@${NODE}`, owner: 'alice', roles: ['owner'], scopes: ['*'] };
let storage: Storage;

async function person(name: string): Promise<void> {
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

/** The status the service answers alice for this reference: 200 when it found the app. */
const statusFor = (owner: string, filename: string) => runAsNode(NODE, async () => {
  const out = await readFeedbackFor(storage, config, alice, { owner, filename });
  return (out as { status?: number }).status ?? 200;
});

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await person('alice');
  await storage.createApp(app());
});

describe('feedbackApp reads the owner and the name as the node MCP tools do', () => {
  it('finds the app from `user:alice`, `alice@this-node` and the name without .html', async () => {
    expect({
      userForm: await statusFor('user:alice', 'club'),
      thisNode: await statusFor(`alice@${NODE}`, 'club.html'),
      bareName: await statusFor('alice', 'club'),
    }).toEqual({ userForm: 200, thisNode: 200, bareName: 200 });
  });

  it('keeps the forms that worked: the filename, `me`, and an upper-case owner', async () => {
    expect({
      filename: await statusFor('alice', 'club.html'),
      me: await statusFor('me', 'club.html'),
      meBare: await statusFor('me', 'club'),
      upper: await statusFor('Alice', 'club.html'),
    }).toEqual({ filename: 200, me: 200, meBare: 200, upper: 200 });
  });

  it('another node\'s alice, an app alice does not have, and a name that is not one still find nothing', async () => {
    expect({
      otherNode: await statusFor('alice@other-node', 'club.html'),
      missing: await statusFor('alice', 'choir'),
      invalid: await statusFor('alice', '../club.html'),
    }).toEqual({ otherNode: 404, missing: 404, invalid: 400 });
  });
});
