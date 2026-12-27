/**
 * @file test/unit/design-spec-guard.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A design spec write cannot remove another builder's text unseen: a text that replaces
 *   a spec names expected_revision (409 REVISION_REQUIRED otherwise), the answer lists the lines the
 *   write removed, and the replaced revisions are kept and read back (spec_history), never an earlier
 *   spec's; the erasure deletes them and the export reads them. SQLite in memory, the caller as data.
 * @usage cd aimeat && pnpm exec vitest run test/unit/design-spec-guard.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-spec-set-kirjoitus-olemassa-olevan-specin-p-lle-vaatii-expec).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { AppOpCaller, AppOpOutcome } from '../../src/services/app-record/op-outcome.js';
import { writeDesignSpecFor, readDesignSpecHistoryFor, clearDesignSpecFor } from '../../src/services/app/design-spec-ops.js';
import {
  SPEC_HISTORY_KEEP, appDesignSpecHistoryOf, appDesignSpecKey, eraseAppDesignSpecsOf, removedSpecLines,
} from '../../src/services/app/design-spec.js';
import { putDevGrant, APP_DEV_LEVELS } from '../../src/services/app-rights/dev-grant.js';
import { appManageMemberAction } from '../../src/mcp/app-manage-members.js';

const NODE = 'specguard-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050', appAuditKeepDefault: 0, appOriginEnabled: false } as AimeatConfig;
const club = { owner: 'alice', filename: 'club.html' };
const agentOf = (owner: string): AppOpCaller => ({ sub: `claude#${owner}@${NODE}`, owner, roles: ['agent'], scopes: ['*'] });

const V1 = '# Club\n\n## Decisions\n\n1. Members pay once a year.\n2. A business subscription counts as the club\'s own service.\n';
const V2 = '# Club\n\n## Decisions\n\n1. Members pay once a year.\n';

async function world(): Promise<Storage> {
  const s = new SqliteStorage(':memory:');
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
      verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  }
  await s.createApp({
    ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename: 'club.html', versionNumber: 1,
    manifest: { name: 'club', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
  });
  return s;
}

const data = (out: AppOpOutcome) => { expect(out.ok, out.ok ? '' : `${out.code}: ${out.message}`).toBe(true); return (out.ok ? out.data : {}) as Record<string, any>; };
const refusal = (out: AppOpOutcome) => (out.ok ? { status: 0, code: '' } : { status: out.status, code: out.code });

describe('spec_set over a spec that is there', () => {
  it('a first spec needs no revision; a different text without one is refused with the spec as it stands', async () => {
    const s = await world();
    expect((await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 })).ok).toBe(true);
    const out = await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V2 });
    expect(refusal(out)).toEqual({ status: 409, code: 'REVISION_REQUIRED' });
    expect(!out.ok && out.message).toMatch(/expected_revision 1/);
    expect(!out.ok && (out.details as any)?.design_spec?.markdown).toBe(V1);
  });

  it('the same text again without a revision is a confirmation, not a refusal', async () => {
    const s = await world();
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 });
    expect(data(await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 }))).toMatchObject({ unchanged: true });
  });

  it('a builder of another account is held to the same rule', async () => {
    const s = await world();
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 });
    await putDevGrant(s, { appId: 'alice/club.html', account: 'bob', level: APP_DEV_LEVELS.drafter, grantedBy: `alice@${NODE}` });
    expect(refusal(await writeDesignSpecFor(s, config, agentOf('bob'), club, { markdown: V2 }))).toEqual({ status: 409, code: 'REVISION_REQUIRED' });
    expect(data(await writeDesignSpecFor(s, config, agentOf('bob'), club, { markdown: V2, expected_revision: 1 }))).toMatchObject({ replaced_revision: 1 });
  });

  it('a write that drops lines names them, and says where the replaced revision is', async () => {
    const s = await world();
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 });
    const d = data(await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V2, expected_revision: 1 }));
    expect(d.removed_lines).toEqual({ count: 1, lines: ['2. A business subscription counts as the club\'s own service.'] });
    expect(d.meaning).toMatch(/spec_history with revision 1/);
    const longer = data(await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: `${V2}2. A new line.\n`, expected_revision: 2 }));
    expect(longer.removed_lines).toBeUndefined();
  });
});

describe('spec_history', () => {
  it('lists the replaced revisions newest first, without their text, and gives one with its text', async () => {
    const s = await world();
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 });
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V2, expected_revision: 1 });
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V2 }); // a confirmation keeps revision 2
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: `${V2}3. Third.\n`, expected_revision: 2 });
    const list = data(await readDesignSpecHistoryFor(s, config, agentOf('alice'), club, {}));
    expect(list).toMatchObject({ current_revision: 3, kept: 2, keep_at_most: SPEC_HISTORY_KEEP });
    expect(list.revisions.map((r: any) => r.revision)).toEqual([2, 1]);
    expect(list.revisions[0].markdown).toBeUndefined();
    const one = data(await readDesignSpecHistoryFor(s, config, agentOf('alice'), club, { revision: '1' }));
    expect(one.revisions).toHaveLength(1);
    expect(one.revisions[0].markdown).toBe(V1);
  });

  it('refuses the current revision, one not kept, a bad number and an app with no spec', async () => {
    const s = await world();
    expect(refusal(await readDesignSpecHistoryFor(s, config, agentOf('alice'), club, {}))).toEqual({ status: 404, code: 'NO_DESIGN_SPEC' });
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 });
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V2, expected_revision: 1 });
    expect(refusal(await readDesignSpecHistoryFor(s, config, agentOf('alice'), club, { revision: 2 }))).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(refusal(await readDesignSpecHistoryFor(s, config, agentOf('alice'), club, { revision: 9 }))).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(refusal(await readDesignSpecHistoryFor(s, config, agentOf('alice'), club, { revision: 'x' }))).toEqual({ status: 400, code: 'INVALID_INPUT' });
    expect(refusal(await readDesignSpecHistoryFor(s, config, agentOf('bob'), club, {}))).toEqual({ status: 403, code: 'FORBIDDEN' });
  });

  it('never answers the revisions of a spec that was removed', async () => {
    const s = await world();
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 });
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V2, expected_revision: 1 });
    expect(data(await clearDesignSpecFor(s, config, agentOf('alice'), club))).toEqual({ removed: true });
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: '# A new club spec\n' });
    const list = data(await readDesignSpecHistoryFor(s, config, agentOf('alice'), club, {}));
    expect(list).toMatchObject({ current_revision: 1, kept: 0 });
  });

  it(`keeps the newest ${SPEC_HISTORY_KEEP} writes`, async () => {
    const s = await world();
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: '# Club 0\n' });
    for (let i = 1; i <= SPEC_HISTORY_KEEP + 5; i++) {
      await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: `# Club ${i}\n`, expected_revision: i });
    }
    const list = data(await readDesignSpecHistoryFor(s, config, agentOf('alice'), club, {}));
    expect(list.kept).toBe(SPEC_HISTORY_KEEP);
    expect(list.revisions[0].revision).toBe(SPEC_HISTORY_KEEP + 5);
  });

  it('is the MCP action spec_history, with revision', async () => {
    const s = await world();
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 });
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V2, expected_revision: 1 });
    const out = await appManageMemberAction(s, config, agentOf('alice'), 'spec_history', { filename: 'club.html', revision: 1 });
    expect(out?.isError, out?.content[0]?.text).toBeFalsy();
    expect(JSON.parse(out!.content[0]!.text).revisions[0].markdown).toBe(V1);
  });
});

describe('the erasure and the export', () => {
  it('the export reads the kept revisions, and the erasure deletes them with the spec', async () => {
    const s = await world();
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V1 });
    await writeDesignSpecFor(s, config, agentOf('alice'), club, { markdown: V2, expected_revision: 1 });
    expect((await appDesignSpecHistoryOf(s, 'alice')).map(v => v.markdown)).toEqual([V1]);
    expect(await eraseAppDesignSpecsOf(s, 'alice')).toBe(1);
    expect(await s.listMemoryHistory('app-design-spec', appDesignSpecKey('alice/club.html'))).toEqual([]);
  });
});

describe('removedSpecLines', () => {
  it('reports a removed line, not a line made longer, and nothing for a first spec', () => {
    expect(removedSpecLines(null, V1)).toEqual({ count: 0, lines: [] });
    expect(removedSpecLines(V1, V2).count).toBe(1);
    expect(removedSpecLines(V2, V2.replace('a year.', 'a year. The fee is ten euros.')).count).toBe(0);
    expect(removedSpecLines(V2, V2.replace('a year.', 'a month.')).lines).toEqual(['1. Members pay once a year.']);
  });
});
