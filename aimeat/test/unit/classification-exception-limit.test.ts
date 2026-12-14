/**
 * @file test/unit/classification-exception-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The monthly limit of a classification exceptions record (services/classification/
 *   exceptions.ts) against SqliteStorage(':memory:') (secaudit 2026-12, F-ca4c55657e): one member of
 *   an organism no longer uses up the organism's month for every other member and admin, and a
 *   withdrawn exception no longer holds a place. The designed use stays: an exception within the
 *   limit is made, and an owner's own record keeps its whole month.
 * @usage cd aimeat && pnpm exec vitest run test/unit/classification-exception-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, F-ca4c55657e).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import {
  addException, listExceptions, withdrawException, ExceptionError, MAX_PER_MONTH, type NewException,
} from '../../src/services/classification/exceptions.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';

const N = 'test-node';
const ORG_SCOPE = 'organism:o1';
const ALICE = `alice@${N}`;

const person = (by: string, scope: string, i: number): NewException => ({
  by, byKind: 'human', scope, target: { kind: 'memory', key: `organism.o1.notes.n${i}` }, label: 'luottamuksellinen',
  action: 'leave', reason: `needed outside, item ${i}`, auto: false,
});

async function code(p: Promise<unknown>): Promise<string> {
  try { await p; return 'OK'; } catch (e) { return e instanceof ExceptionError ? e.code : String(e); }
}

describe('the monthly exception limit (F-ca4c55657e)', () => {
  let storage: SqliteStorage;
  const deps = () => ({ storage, config: { nodeId: N }, now: () => '2026-12-14T12:00:00.000Z' });
  beforeEach(() => { storage = new SqliteStorage(':memory:'); resetClassificationAudit(); });
  afterEach(() => { storage.close(); resetClassificationAudit(); });

  it('one member cannot use up the organism\'s month: another member still makes an exception', async () => {
    let refusedAt = -1;
    for (let i = 0; i < MAX_PER_MONTH; i++) {
      if ((await code(addException(deps(), person(`bob@${N}`, ORG_SCOPE, i)))) !== 'OK') { refusedAt = i; break; }
    }
    expect(refusedAt).toBeGreaterThan(0);
    expect(await code(addException(deps(), person(`carol@${N}`, ORG_SCOPE, 9000)))).toBe('OK');
    expect(await code(addException(deps(), person(`dave@${N}`, ORG_SCOPE, 9001)))).toBe('OK');
    const listed = await listExceptions(deps(), { level: 'organism', subject: 'o1', limit: 1000 });
    expect(listed.some(e => e.by === `carol@${N}`)).toBe(true);
  });

  it('a withdrawn exception does not hold a place: the owner makes a new one in a full month', async () => {
    const made: string[] = [];
    for (let i = 0; i < MAX_PER_MONTH; i++) made.push((await addException(deps(), person(ALICE, ALICE, i))).id);
    expect(await code(addException(deps(), person(ALICE, ALICE, 900)))).toBe('EXCEPTION_LIMIT');
    await withdrawException(deps(), 'owner', ALICE, made[0]!, ALICE);
    expect(await code(addException(deps(), person(ALICE, ALICE, 901)))).toBe('OK');
  });

  it('an owner\'s own record keeps its whole month, as before', async () => {
    for (let i = 0; i < MAX_PER_MONTH; i++) expect(await code(addException(deps(), person(ALICE, ALICE, i)))).toBe('OK');
    expect(await code(addException(deps(), person(ALICE, ALICE, 999)))).toBe('EXCEPTION_LIMIT');
  });
}, 120_000);
