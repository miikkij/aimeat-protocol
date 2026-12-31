/**
 * @file test/unit/moderation-test-kit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the moderation unit files share: five accounts on a real storage (alice and bob
 *   ordinary, carol and dave moderators, erin the operator), and short ways to keep a record, report it,
 *   open it, decide about it and read what its owner was told. Used by
 *   test/unit/moderation-who-decides.test.ts, moderation-decision-cycle.test.ts and
 *   moderation-target-names.test.ts.
 * @usage const k = await moderationKit(storageOf(which)); await k.report(k.bob, 'memory', id);
 * @version-history
 *   v1.1.1 — 2026-12-31 — The tag has 8 characters, as in the other unit files. The tests of a file share one
 *     storage, and with 6 two of them once drew the same tag in CI: NAME_TAKEN at the first account.
 *   v1.1.0 — 2026-12-28 — `report` is one by somebody who could read the target, because a report by anybody
 *     else opens nothing to a moderator (portion 85, A-9). onlyStaffOf and `person`, because who else may decide
 *     an appeal is asked of the node's staff (A-4). No assertion changed.
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 85).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../src/config.js';
import type { CortexExtensionRecord, ExtensionRecord, FlagRecord, OrganismRecord } from '../../src/storage/interface.js';
import { decideContent, readContent } from '../../src/services/content-review/decide.js';
import { createModerationFlag } from '../../src/services/moderation/flags.js';
import type { ModerationAuth } from '../../src/services/moderation/review.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { TestStorage } from './erasure-test-kit.js';

export const NODE = 'moderation-kit';
export const REASON = 'It asks people for their password.';
export const at = (who: ModerationAuth): string => `${who.owner}@${NODE}`;
/** Let the clock move on, so two moments of one test are two times in the store. */
export const tick = (): Promise<void> => new Promise(r => { setTimeout(r, 5); });

/**
 * The operators and moderators of this test alone. The tests of a file share one storage, so the staff of the
 * tests before stay in it, and who else may decide an appeal would depend on the order of the tests.
 */
export function onlyStaffOf(s: TestStorage, names: () => string[]): void {
  s.listOperatorNames = async ({ limit, role = 'operator' }) => {
    const accounts = await Promise.all(names().map(name => s.getOwner(name)));
    return accounts.filter(a => a && !a.disabledAt && a.roles.includes(role)).map(a => a!.name).sort().slice(0, limit);
  };
}

export interface Notice { type: string; title: string; body: string }

export async function moderationKit(s: TestStorage, settings: Partial<AimeatConfig> = {}) {
  setThisNodeId(NODE);
  const config = {
    nodeId: NODE, baseUrl: 'https://node.example', autoHideThreshold: 3, reporterMinAgeDays: 0, bindingDecisions: false,
    hideClosedContent: false, memoryDeleteGraceDays: 30, publicReports: true, ...settings,
  } as unknown as AimeatConfig;
  const deps = { storage: s, config, closeMcpSessions: () => 0 };
  const tag = randomUUID().slice(0, 8);
  const made = new Date().toISOString();
  const people: string[] = [];
  onlyStaffOf(s, () => people);

  const person = async (who: string, ...roles: string[]): Promise<ModerationAuth> => {
    const name = `${who}${tag}`;
    people.push(name);
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner', ...roles], createdAt: made });
    await s.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made } as never);
    return { sub: name, owner: name, roles: ['owner', ...roles] };
  };
  const alice = await person('alice'), bob = await person('bob');
  const carol = await person('carol', 'moderator'), dave = await person('dave', 'moderator'), erin = await person('erin', 'operator');

  /** Keep a record, and answer its target id. */
  const remember = async (holder: string, key: string, more: { value?: unknown; visibility?: 'private' | 'public'; tags?: string[] } = {}): Promise<string> => {
    await s.setMemory({
      key, ownerGaii: holder, value: more.value ?? { text: `kept ${tag}` }, visibility: more.visibility ?? 'private', tags: more.tags ?? [],
      ttlHours: null, version: 1, createdAt: made, updatedAt: made,
    });
    return `${holder}::${key}`;
  };
  const extension = (name: string, installedBy: string, more: Partial<ExtensionRecord> = {}) => s.createExtension({
    name, version: '1.0.0', description: 'x', author: installedBy, status: 'active', requiredApis: [], actions: [], config: {},
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] }, installedAt: made, installedBy, ...more,
  } as unknown as ExtensionRecord);
  const cortex = (name: string, installedBy: string, more: Partial<CortexExtensionRecord> = {}) => s.createCortexExtension({
    name, namespace: 'kit', shortName: name, apiVersion: 'v1', version: '1.0.0', description: 'x', author: installedBy, tags: [], labels: {}, manifest: 'kind: Cortex',
    components: [], activationArtifacts: {}, status: 'active', visibility: 'public', installedAt: made, installedBy, ...more,
  } as unknown as CortexExtensionRecord);
  const organism = async (owners: ModerationAuth[], id = `org-${randomUUID()}`): Promise<string> => {
    const names = owners.map(o => o.owner);
    await s.createOrganism({
      id, name: 'Garden', description: 'x', type: 'community', interests: [], creatorGhii: names[0], owners: names, admins: names, members: names,
      agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'public',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: true }, memoryNamespace: `organism.${id}`, createdAt: made, updatedAt: made,
    } as unknown as OrganismRecord);
    return id;
  };

  /** A report by somebody who could read the target. moderation-reporter-could-read.test.ts asks the real gates. */
  const report = async (who: ModerationAuth, type: string, id: string): Promise<FlagRecord> => {
    const out = await createModerationFlag(deps, who.sub, { targetType: type, targetId: id, reason: 'spam' }, { couldRead: async () => true });
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out.flag;
  };
  const open = (who: ModerationAuth, type: string, id: string) => readContent(deps, who, type, id);
  const decide = (who: ModerationAuth, type: string, id: string, act: string, reason: string = REASON) => decideContent(deps, who, { type, id, act, reason });
  /** What a person was told, oldest first. */
  const told = async (who: ModerationAuth): Promise<Notice[]> =>
    (await s.listMemory(at(who), { prefix: 'notif.' })).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(r => r.value as Notice);

  return { s, config, deps, tag, person, alice, bob, carol, dave, erin, remember, extension, cortex, organism, report, open, decide, told };
}
export type ModerationKit = Awaited<ReturnType<typeof moderationKit>>;
