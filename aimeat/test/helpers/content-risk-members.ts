/**
 * @file test/helpers/content-risk-members.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Several members' records at one workspace key, for the unit tests of the content risk marks:
 *   the workspace of content-risk-world.ts with shared writes held and a bin of seven days, a write, a
 *   delete and a restore as each member, and whether another person's AI is kept from a record.
 * @structure KEY · KEY_REF · refOf · doc · hashOf · makeMembers
 * @usage const m = await makeMembers(); await m.write(BOB, doc(INJECTION)); expect(await m.held(BOB, 'carol')).toBe(true);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import { expect } from 'vitest';
import { deleteMemoryRecord, restoreMemoryRecord, type MemoryBinRequest } from '../../src/services/memory-bin/bin.js';
import { setMemoryRemovalHooks } from '../../src/services/memory/removal-hooks.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { contentAfterMemoryRemove, contentAfterMemoryRestore, flushContentIntake } from '../../src/services/content/intake.js';
import { hashText } from '../../src/services/content/internal/risk-core.js';
import { riskTextOf } from '../../src/services/content-risk/risk-text.js';
import { listRiskItemsFor, type RiskItem, type RiskItemStatus } from '../../src/services/content/internal/risk-hold.js';
import { heldFromReaderMany, recordRiskItem, riskForRead } from '../../src/services/content/risk-read.js';
import { contentRiskAfterWrite, flushContentRisk } from '../../src/services/content/risk-intake.js';
import { ORG, ROOT, SYSTEM, WS, aiOf, ghii, makeRiskWorld, type RiskWorld } from './content-risk-world.js';

/** The published copy of the document these tests use. */
export const KEY = `${ROOT}.shared.notes.n1.latest`;
/** The ref a list gave for it until 2026-12-23, which names no holder. */
export const KEY_REF = `w:${ORG}:${WS}:memory:${KEY}`;
/** The ref of one holder's record. */
export const refOf = (holder: string, key = KEY): string => `w:${ORG}:${WS}:memory:${holder}:${key}`;
export const doc = (markdown: string): { id: string; title: string; markdown: string } => ({ id: 'n1', title: 'Plan', markdown });
export const hashOf = (v: unknown): string => hashText(riskTextOf(v));

export interface Members {
  w: RiskWorld;
  settled(): Promise<void>;
  /** A write of a member's own record; `checked`: with the shared-write check that a publish asks for. */
  write(who: string, value: unknown, checked?: boolean): Promise<void>;
  remove(name: string): Promise<void>;
  restore(name: string): Promise<void>;
  /** Whether the record of `holder` is held from the AI of `reader`; a stream and a read must agree. */
  held(holder: string, reader?: string, key?: string): Promise<boolean>;
  /** What alice, who created the workspace, decides. */
  list(status?: RiskItemStatus): Promise<RiskItem[]>;
  /** The ids and entries of the workspace's risk record as they are stored. */
  stored(): Promise<Record<string, { holder?: string }>>;
  /** The ids of those entries with the holder in each, sorted: the only entry at a key is stored with it as a field. */
  ids(): Promise<string[]>;
  close(): Promise<void>;
}

export async function makeMembers(): Promise<Members> {
  const w = await makeRiskWorld({ memoryDeleteGraceDays: 7 });
  setMemoryRemovalHooks({ afterRemove: contentAfterMemoryRemove, afterRestore: contentAfterMemoryRestore });
  await w.workspaceRisk({ on_shared_write: 'hold' });
  const settled = async (): Promise<void> => { await flushContentIntake(); await flushContentRisk(); };
  const stored: Members['stored'] = async () =>
    ((await w.storage.getMemory(SYSTEM, `${ROOT}.meta.contentrisk`))?.value as { items?: Record<string, { holder?: string }> } | undefined)?.items ?? {};
  const req = (name: string): MemoryBinRequest => ({ caller: ghii(name), ownerName: name, key: KEY, roles: ['owner'], scopes: [] });
  return {
    w, settled,
    async write(who, value, checked = true) {
      const roles = [who.includes('#') ? 'agent' : 'owner'];
      const r = await writeMemoryRecord(w.deps, { principal: who, targetGaii: who, scopes: ['memory:read', 'memory:write'], roles }, { key: KEY, value, visibility: 'private', pipeline: 'rest.memory' });
      expect(r.ok).toBe(true);
      if (checked) contentRiskAfterWrite(w.deps, { kind: 'memory', owner: who, key: KEY }, { point: 'shared-write', writer: who, text: riskTextOf(value) });
      await settled();
    },
    async remove(name) { expect(await deleteMemoryRecord(w.deps, req(name))).toMatchObject({ ok: true }); await settled(); },
    async restore(name) { expect(await restoreMemoryRecord(w.deps, req(name))).toMatchObject({ ok: true }); await settled(); },
    async held(holder, reader = 'erin', key = KEY) {
      const item = recordRiskItem((await w.storage.getMemory(holder, key))!);
      const read = !!(await riskForRead(w.deps, aiOf(reader), [item])).items[0]?.held;
      await settled();
      expect((await heldFromReaderMany(w.deps, aiOf(reader), [item]))[0]).toBe(read);
      await settled();
      return read;
    },
    list: (status) => listRiskItemsFor(w.deps, w.decider('alice'), status),
    stored,
    ids: async () => Object.entries(await stored()).map(([id, e]) => (e.holder ? id.replace('memory:', `memory:${e.holder}:`) : id)).sort(),
    async close() { setMemoryRemovalHooks({}); await settled(); w.close(); },
  };
}
