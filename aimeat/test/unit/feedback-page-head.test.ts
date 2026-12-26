/**
 * @file test/unit/feedback-page-head.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The head of an app's feedback page, GET /v1/feedback/:owner/:filename (security review
 *   portion 64, F-a756387565): an app anyone may open is named, and a parked, hidden, code-locked or
 *   signed-in-only app is answered as an app that does not exist, by its address alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/feedback-page-head.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { portalRouter } from '../../src/routes/portal.js';
import { provenanceUnitNode, ghiiOf, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

let node: ProvenanceUnitNode;
beforeAll(async () => {
  node = await provenanceUnitNode((config, storage) => [portalRouter(config, storage)], { contentAccess: 'open' });
  await node.owner('alice');
}, 60_000);
afterAll(async () => { await node.close(); });

const publish = (filename: string, more: Record<string, unknown> = {}) => node.storage.createApp({
  ownerGaii: ghiiOf('alice'), ownerName: 'alice', filename, versionNumber: 1,
  manifest: { name: 'Moonlight Ledger', description: 'd', version: '1', category: 'tool', tags: [] },
  mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: new Date().toISOString(), ...more,
} as never);
const head = async (filename: string) => {
  const r = await node.call(`/v1/feedback/alice/${filename}`);
  return { status: r.status, title: /<title>([^<]*)<\/title>/.exec(String(r.body))?.[1] ?? '', page: String(r.body) };
};

describe('the head of an app\'s feedback page', () => {
  it('names an app that anyone may open', async () => {
    await publish('open.html');
    const r = await head('open.html');
    expect(r.status).toBe(200);
    expect(r.title).toContain('Feedback on Moonlight Ledger');
  });

  it.each([
    ['parked', 'parked.html', { parked: true }],
    ['hidden by the operator', 'hidden.html', { operatorHidden: true }],
    ['open to signed-in people only', 'members.html', { access: 'signed-in' }],
    ['open to one organism only', 'club.html', { access: 'organism:org-1' }],
    ['behind an access code', 'code.html', { accessCode: 'x' }],
  ])('gives an app that is %s the head of an app that does not exist', async (_what, filename, more) => {
    const before = await head(filename);
    await publish(filename, more);
    const row = await node.storage.getAppByOwnerName('alice', filename);
    expect(row).toMatchObject(more);
    const after = await head(filename);
    expect(after.page).not.toContain('Moonlight Ledger');
    expect({ status: after.status, title: after.title }).toEqual({ status: before.status, title: before.title });
    expect(after.title).toContain(`Feedback on ${filename}`);
  });
});
