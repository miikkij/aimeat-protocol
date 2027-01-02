/**
 * @file test/unit/hidden-answers-core.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three Core requirements about what an answer tells. AUTHZ-16: a skill of the node's library
 *   that the reader may not read answers as a missing one, with the same code and words. DATA-27: the list
 *   of public records asks the classification of every record, for an AI, a caller with no account and the
 *   operator, and a page is filled with what the reader may see. PROV-12: an answer with several pieces of
 *   content names the provenance record of each in a Link header, at most ten of them. Also PACE-10 for a
 *   board post: the refusal for too few morsels says how to get more.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hidden-answers-core.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Response } from 'express';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishSkill, resolveSkillRef } from '../../src/services/skills.js';
import { discoverMemory } from '../../src/services/discovery/public-memory.js';
import { readerFor, type ReaderAuth } from '../../src/services/classification/reader.js';
import { memoryTarget } from '../../src/services/classification/labels.js';
import { PROVENANCE_LINKS_MAX, setProvenanceLinks, type ServedProvenance } from '../../src/services/ai/provenance-marks.js';
import { createBoardPost } from '../../src/services/boards/post.js';
import { hideFromAiOnNode, HIDDEN_LABEL } from './classification-fixtures.js';

const NODE = 'n';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, classificationMode: 'all' } as AimeatConfig;
let storage: Storage;
beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

describe('a library skill that is not public (AUTHZ-16)', () => {
  const md = (name: string) => `---\nname: ${name}\ndescription: How to run the node. Use when asked for it.\n---\n\nBody.\n`;
  const refusal = async (ref: string, who: { ownerName: string | null }) => {
    try { await resolveSkillRef(storage, config, ref, who); return null; } catch (e) { return { code: (e as { code: string }).code, message: (e as Error).message }; }
  };
  beforeEach(async () => {
    for (const [name, visibility] of [['inside', 'members'], ['open', 'public']] as const) {
      await publishSkill(storage, config, { scope: 'node', owner: 'system', publisher: `system@${NODE}`, files: new Map([['SKILL.md', md(name)]]), visibility } as never);
    }
  });

  it('answers a caller with no account as a name that does not exist', async () => {
    const hidden = await refusal('node:inside', { ownerName: null });
    const absent = await refusal('node:nowhere', { ownerName: null });
    expect(hidden?.code).toBe('NOT_FOUND');
    expect(hidden!.message.replace('inside', 'X')).toBe(absent!.message.replace('nowhere', 'X'));
  });

  it('a public skill its classification hides answers as a name that does not exist too', async () => {
    await publishSkill(storage, config, { scope: 'user', owner: 'alice', publisher: ALICE, files: new Map([['SKILL.md', md('hidden')]]), visibility: 'public' } as never);
    expect((await resolveSkillRef(storage, config, 'user:alice/hidden', { ownerName: null })).fileContents['SKILL.md']).toContain('Body.');
    await hideFromAiOnNode(storage, NODE);
    const t = memoryTarget(ALICE, 'skills.hidden.manifest');
    await storage.putContentLabel({
      kind: t.kind, scope: t.scope, key: t.key, id: `${t.scope}|${t.key}`, ownerGaii: null, label: HIDDEN_LABEL, source: 'human', locked: true,
      suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: '2027-01-02T00:00:00Z',
    });
    const hidden = await refusal('user:alice/hidden', { ownerName: null });
    const absent = await refusal('user:alice/nowhere', { ownerName: null });
    expect(hidden?.code).toBe('NOT_FOUND');
    expect(hidden!.message.replace('hidden', 'X')).toBe(absent!.message.replace('nowhere', 'X'));
  });

  it('kept: a signed-in person reads it, and a public one opens to everybody', async () => {
    expect((await resolveSkillRef(storage, config, 'node:inside', { ownerName: 'bob' })).fileContents['SKILL.md']).toContain('Body.');
    expect((await resolveSkillRef(storage, config, 'node:open', { ownerName: null })).fileContents['SKILL.md']).toContain('Body.');
  });
});

describe('the list of public records and the classification (DATA-27)', () => {
  const agent = `claude#${ALICE}`;
  const reader = (auth: ReaderAuth | null) => readerFor({ storage, config }, auth);
  const keys = async (over: Record<string, unknown> = {}, limit = 10) =>
    (await discoverMemory(storage, config, `bob@${NODE}`, { limit, offset: 0, ...over } as never)).map(r => r.key).sort();

  beforeEach(async () => {
    await hideFromAiOnNode(storage, NODE);
    for (let i = 1; i <= 4; i++) {
      const at = new Date(Date.UTC(2027, 0, 1, 0, 0, 10 - i)).toISOString();
      await storage.setMemory({ key: `notes.n${i}`, ownerGaii: ALICE, value: { t: i }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    }
    for (const key of ['notes.n1', 'notes.n2']) {
      const t = memoryTarget(ALICE, key);
      await storage.putContentLabel({
        kind: t.kind, scope: t.scope, key: t.key, id: `${t.scope}|${t.key}`, ownerGaii: null, label: HIDDEN_LABEL, source: 'human', locked: true,
        suggestion: null, justification: null, humanSaid: null, history: [], setBy: ALICE, updatedAt: '2027-01-02T00:00:00Z',
      });
    }
  });

  it('leaves a record hidden from AI out for an agent, and a page is filled with what it may see', async () => {
    const content = reader({ sub: agent, owner: 'alice', roles: ['agent'] });
    expect(await keys({ content })).toEqual(['notes.n3', 'notes.n4']);
    expect(await keys({ content }, 2)).toEqual(['notes.n3', 'notes.n4']);
  });

  it('asks it for an operator\'s agent too: the operator role opens the list, not the label', async () => {
    expect(await keys({ content: reader({ sub: agent, owner: 'alice', roles: ['agent', 'operator'] }), readerIsOperator: true })).toEqual(['notes.n3', 'notes.n4']);
  });

  it('kept: the person reads all four', async () => {
    expect(await keys({ content: reader({ sub: 'alice', owner: 'alice', roles: ['owner'] }) })).toEqual(['notes.n1', 'notes.n2', 'notes.n3', 'notes.n4']);
  });
});

describe('several pieces of content in one answer (PROV-12)', () => {
  const linksOf = (served: Array<ServedProvenance | undefined>): string[] => {
    const links: string[] = [];
    setProvenanceLinks({ append: (name: string, value: string) => { if (name === 'Link') links.push(value); } } as unknown as Response, served);
    return links;
  };
  const record = (n: number) => ({ recordUrl: `https://n.test/v1/provenance/p${n}` }) as ServedProvenance;

  it('names each record once, and nothing for a piece without a statement', () => {
    expect(linksOf([record(1), undefined, record(2), record(1)])).toEqual([1, 2].map(n => `<https://n.test/v1/provenance/p${n}>; rel="ai-provenance"`));
    expect(linksOf([undefined])).toEqual([]);
  });

  it('names at most ten, so the headers stay under what a proxy takes', () => {
    const links = linksOf(Array.from({ length: 300 }, (_, n) => record(n)));
    expect(links).toHaveLength(PROVENANCE_LINKS_MAX);
    expect(PROVENANCE_LINKS_MAX).toBe(10);
  });
});

describe('a board post the writer has too few morsels for (PACE-10)', () => {
  it('is refused with how to get more, and nothing is posted', async () => {
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({
      username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', totpEnabled: false,
      morselBalance: 2, loginCount: 0, createdAt: at, updatedAt: at,
    } as never);
    await storage.createBoard({ id: 'b1', name: 'B', description: '', visibility: 'public', ownerGaii: `bob@${NODE}`, allowedGaiis: [], postCost: 9, createdAt: at, updatedAt: at } as never);
    const out = await createBoardPost({ storage, config }, { gaii: ALICE, roles: ['owner'] }, { boardId: 'b1', title: 't', body: 'x', pipeline: 'test' });
    expect(out).toMatchObject({ ok: false, status: 402, code: 'INSUFFICIENT_MORSELS' });
    expect((out as { message: string }).message).toContain('POST /v1/wallet/request');
    expect((await storage.getGHII(ALICE))?.morselBalance).toBe(2);
  });
});
