/**
 * @file test/unit/classification-label-access-effective.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may read or move a label, and who sees it in the explorer, decided on the content's
 *   EFFECTIVE label as well as its own (secaudit 2026-12, F-b4b65367ba, F-45808bbcd1), against
 *   SqliteStorage(':memory:'). A workspace labelled for the board only keeps a member outside the
 *   board from reading, changing, reviewing or making an exception on the label of a document in it,
 *   as the reader keeps them from the document; an AI does not list an item whose workspace label
 *   hides it from AI. The designed use stays: a person in the audience reads and changes the label,
 *   and a manager lists every row.
 * @usage cd aimeat && pnpm exec vitest run test/unit/classification-label-access-effective.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, F-b4b65367ba, F-45808bbcd1).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ContentLabelTarget, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import {
  setLabel, reviewLabel, readContentLabel, labelForException, memoryTarget, ClassificationError, type LabelActor,
} from '../../src/services/classification/labels.js';
import { workspaceTarget } from '../../src/services/classification/containers.js';
import { writePolicy } from '../../src/services/classification/policy-admin.js';
import { listLabels, explorerQueryOf } from '../../src/services/classification/explorer.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const N = 'test-node';
const ALICE = `alice@${N}`;
const ORG = 'o1';
const DOC = `organism.${ORG}.w.ws1.doc.a`;
const all = { classificationMode: 'all' as const, nodeId: N };
const stamp = '2026-12-14T12:00:00.000Z';

const person = (name: string): LabelActor => ({ principal: `${name}@${N}`, ownerGhii: `${name}@${N}`, ownerName: name, kind: 'human', roles: ['owner'] });
const agentOf = (name: string): LabelActor => ({ principal: `claude#${name}@${N}`, ownerGhii: `${name}@${N}`, ownerName: name, kind: 'ai', roles: ['agent'] });
const alice = person('alice');
const bob = person('bob');

async function code(p: Promise<unknown>): Promise<string> {
  try { await p; return 'OK'; } catch (e) { return e instanceof ClassificationError ? e.code : String(e); }
}

describe('label access decided on the effective label (F-b4b65367ba, F-45808bbcd1)', () => {
  let storage: SqliteStorage;
  const deps = () => ({ storage, config: all, now: () => stamp });
  const T: ContentLabelTarget = memoryTarget(ALICE, DOC);

  const put = (ownerGaii: string, key: string, value: unknown) => storage.setMemory({
    key, ownerGaii, value, visibility: `organism:${ORG}`, tags: [], ttlHours: null, version: 1, createdAt: stamp, updatedAt: stamp,
  });

  /** alice creates o1 and ws1; bob is a member, dave an admin. The organism adds the board label 'hallitus' (alice only). */
  async function organism(): Promise<void> {
    for (const name of ['alice', 'bob', 'dave']) {
      await storage.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: stamp, updatedAt: stamp } as never);
    }
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE],
      admins: [ALICE], members: [ALICE], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: stamp, updatedAt: stamp,
    } as OrganismRecord);
    const roles: Array<[string, string]> = [['alice', 'creator'], ['bob', 'member'], ['dave', 'admin']];
    for (const [name, role] of roles) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: stamp } as OrganismMembershipRecord);
    }
    await put(ALICE, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Board', createdAt: stamp, createdBy: 'alice' }] });
    await put(ALICE, `organism.${ORG}.w.ws1.meta.manifest`, { manifestVersion: '1', name: 'Board', kind: 'project', objectTypes: [] });
    await put(ALICE, DOC, { text: 'minutes' });
    await writePolicy(deps(), alice, 'organism', ORG, { labels: [{ id: 'hallitus', rank: 45, name: { en: 'Board' }, audience: { people: ['alice'] } }] });
  }

  beforeEach(() => { storage = new SqliteStorage(':memory:'); resetClassificationAudit(); });
  afterEach(() => { storage.close(); resetClassificationAudit(); });

  it('an admin outside the workspace label\'s audience neither reads nor moves the label of a document in it', async () => {
    await organism();
    const dave = person('dave');
    // dave reads and sets the document's label before the workspace is classified: the designed use.
    expect(await code(readContentLabel(deps(), dave, T))).toBe('OK');
    expect(await code(setLabel(deps(), dave, T, { label: 'luottamuksellinen' }))).toBe('OK');
    await setLabel(deps(), { principal: `system@${N}`, ownerGhii: ALICE, ownerName: 'alice', kind: 'rule' }, T, { label: 'erittain-luottamuksellinen', reason: 'rule' });
    // alice labels the workspace for the board; the reader now hides the document from dave.
    expect(await code(setLabel(deps(), alice, workspaceTarget(ORG, 'ws1'), { label: 'hallitus' }))).toBe('OK');
    const shown = await readerFor({ storage, config: all }, { sub: 'dave', owner: 'dave', roles: ['owner'] }).show([T], t => t);
    expect(shown).toEqual([]);
    // The label is as hidden from dave as the document.
    expect(await code(readContentLabel(deps(), dave, T))).toBe('NOT_FOUND');
    expect(await code(setLabel(deps(), dave, T, { label: 'julkinen', justification: 'nothing secret here' }))).toBe('NOT_FOUND');
    expect(await code(reviewLabel(deps(), dave, T, { decision: 'reject' }))).toBe('NOT_FOUND');
    expect(await code(labelForException(deps(), dave, T))).toBe('NOT_FOUND');
    // bob, a member, reads the document's label neither.
    expect(await code(readContentLabel(deps(), bob, T))).toBe('NOT_FOUND');
    // Nothing changed: the label is dave's own from before, and the rule's suggestion still waits.
    const row = await storage.getContentLabel(T);
    expect(row?.label).toBe('luottamuksellinen');
    expect(row?.suggestion?.label).toBe('erittain-luottamuksellinen');
  });

  it('a person inside the audience reads, changes and reviews the label as before', async () => {
    await organism();
    await setLabel(deps(), alice, workspaceTarget(ORG, 'ws1'), { label: 'hallitus' });
    const view = await readContentLabel(deps(), alice, T);
    expect(view.effective).toMatchObject({ label: 'hallitus', from: 'workspace' });
    expect(await code(setLabel(deps(), alice, T, { label: 'luottamuksellinen' }))).toBe('OK');
    await setLabel(deps(), { principal: `system@${N}`, ownerGhii: ALICE, ownerName: 'alice', kind: 'rule' }, T, { label: 'erittain-luottamuksellinen', reason: 'rule' });
    expect(await code(reviewLabel(deps(), alice, T, { decision: 'accept' }))).toBe('OK');
    expect((await storage.getContentLabel(T))?.label).toBe('erittain-luottamuksellinen');
    expect(await code(labelForException(deps(), alice, T))).toBe('OK');
  });

  it('the explorer leaves out a row whose workspace label keeps the manager out, and lists it to one inside', async () => {
    await organism();
    await setLabel(deps(), alice, T, { label: 'luottamuksellinen' });
    await setLabel(deps(), alice, workspaceTarget(ORG, 'ws1'), { label: 'hallitus' });
    const q = explorerQueryOf({ level: 'organism', organism_id: ORG, kind: 'memory' });
    expect((await listLabels(deps(), alice, q)).items.map(i => i.key)).toEqual([DOC]);
    expect((await listLabels(deps(), person('dave'), q)).items.map(i => i.key)).toEqual([]);
  });

  it('the explorer does not tell an AI about a row whose workspace label hides it from AI; the person still sees it', async () => {
    await organism();
    await hideFromAiOnNode(storage, N);
    await setLabel(deps(), alice, T, { label: 'luottamuksellinen' });
    await setLabel(deps(), alice, workspaceTarget(ORG, 'ws1'), { label: HIDDEN_LABEL });
    const q = explorerQueryOf({ level: 'organism', organism_id: ORG, kind: 'memory' });
    expect((await listLabels(deps(), person('dave'), q)).items.map(i => i.key)).toEqual([DOC]);
    expect((await listLabels(deps(), agentOf('dave'), q)).items.map(i => i.key)).toEqual([]);
  });
});
