/**
 * @file test/unit/moderation-reporter-read-gates.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mark `reporterCouldRead` agrees with the read the reporter has: a file of a data package opened
 *   to their organism, and a key of an app's own space opened to signed-in people. A moderator opens both on
 *   that person's report.
 * @usage pnpm exec vitest run test/unit/moderation-reporter-read-gates.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../../src/config.js';
import { reportContent } from '../../src/services/content-review/report.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readSpaceKey } from '../../src/services/app-space/memory.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { packageFileVerdict } from '../../src/services/datapackage/file-read.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { appSpaceOwner } from '../../src/utils/app-id.js';
import { twoProviders } from './erasure-test-kit.js';
import { NODE, at, moderationKit, type ModerationKit } from './moderation-test-kit.js';

const { names, storageOf } = twoProviders(['sqlite']);

describe.each(names)('%s', (which) => {
  let k: ModerationKit;
  beforeEach(async () => {
    k = await moderationKit(storageOf(which), { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', consentEnabled: true, classificationMode: 'off', aiProvenance: false, reporterMinAgeDays: 0 } as never);
  });

  it('a file of a data package opened to an organism, reported by a member', async () => {
    await recordDatapackageAudiencesOnce(k.s, { nodeId: NODE });
    const org = await k.organism([k.alice]);
    for (const [who, role] of [[k.alice, 'creator'], [k.bob, 'member']] as const) {
      await k.s.createMembership({ id: randomUUID(), organismId: org, ghii: who.owner, role, status: 'active', joinedAt: new Date().toISOString() } as never);
    }
    const out = await publishPackage(k.deps, at(k.alice), { name: `rows-${k.tag}`, changes: 'first', visibility: `organism:${org}`, resources: [{ name: 'rows', rows: [{ a: 1 }], schema: 'infer' }] }, { gaii: at(k.alice), kind: 'manual' });
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    const key = decodeURIComponent(new URL(out.resources[0]!.url).pathname.split('/').slice(4).join('/'));
    // GET /v1/pub asks this one: the member reads the file, a stranger does not.
    expect(await packageFileVerdict(k.s, at(k.alice), key, k.bob, NODE)).toEqual({ kind: 'open' });
    expect(await packageFileVerdict(k.s, at(k.alice), key, k.dave, NODE)).toEqual({ kind: 'closed' });

    const id = `${at(k.alice)}::${key}`;
    expect(await reportContent(k.deps, k.bob.sub, { targetType: 'file', targetId: id, reason: 'spam' })).toMatchObject({ ok: true });
    // The target exists: an operator opens it. The moderator's answer follows the mark on the flag.
    expect(await k.open(k.erin, 'file', id)).toMatchObject({ ok: true });
    const [flag] = await k.s.getFlagsByTarget('file', id);
    expect({ marked: flag!.reporterCouldRead, moderator: (await k.open(k.carol, 'file', id)).ok }).toEqual({ marked: true, moderator: true });
  });

  it('a key of an app\'s own space opened to signed-in people, reported by one', async () => {
    const stamp = new Date().toISOString(), filename = `game-${k.tag}.html`;
    await k.s.createApp({ ownerGaii: at(k.alice), ownerName: k.alice.owner, filename, versionNumber: 1, manifest: { name: 'Game' }, mimeType: 'text/html', size: 4, data: Buffer.from('<p/>'), createdAt: stamp, updatedAt: stamp } as never);
    const { appId } = (await k.s.getAppIdentityByApp(at(k.alice), filename))!;
    await k.remember(at(k.alice), appDataMapKey(`game-${k.tag}`), { visibility: 'public', value: {
      spec: DATA_MAP_SPEC, what: 'x', usedFor: 'x', form: 'static', arrangement: 'x', machinery: [], leaves: [], held: [], elsewhere: [], source: 'declared', at: stamp,
      space: { parts: [{ kind: 'keys', prefix: 'board.', audience: 'signed-in' }] },
    } });
    const { SPACE_KEY_PREFIX } = await import('../../src/services/app-space-record/prefixes.js');
    const id = await k.remember(appSpaceOwner(appId, 'live'), `${SPACE_KEY_PREFIX}board.top`);
    const bob = callerFromAuth({ ...k.bob, scopes: [] }, NODE, k.s);
    expect(await readSpaceKey(k.deps, { caller: bob, appId, key: 'board.top' })).toMatchObject({ ok: true });

    expect(await reportContent(k.deps, k.bob.sub, { targetType: 'memory', targetId: id, reason: 'spam' })).toMatchObject({ ok: true });
    // The target exists: an operator opens it. The moderator's answer follows the mark on the flag.
    expect(await k.open(k.erin, 'memory', id)).toMatchObject({ ok: true });
    const [flag] = await k.s.getFlagsByTarget('memory', id);
    expect({ marked: flag!.reporterCouldRead, moderator: (await k.open(k.carol, 'memory', id)).ok }).toEqual({ marked: true, moderator: true });
  });
});
