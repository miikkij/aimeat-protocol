/**
 * @file test/unit/approvals-export.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of the approvals export that decide what an auditor can trust, driven
 *   without a server:
 *   - the cut at the row limit (services/approvals-export/internal/rows.ts cutRows): the boundary falls
 *     between two times, so the next export asked with `to` = next_to holds exactly what was left out;
 *   - a decision-log sentence becomes a verdict and a kind, and the text of a suggestion is not copied;
 *   - which trail entries are approval acts;
 *   - the CSV cell (files.ts): quoting, and a cell a spreadsheet program would run as a formula;
 *   - the files and their checksums: checksums.txt lists every other file, and one changed byte
 *     changes the signed value;
 *   - the decision-log archive (services/workspace/operations/decision-archive.ts) on real in-memory SQLite: a
 *     row is stored once, a full record continues in the next part, and an old month is dropped;
 *   - the two sources the E2E suite does not write (reviews of AI decisions, answers to workflow
 *     questions): their rows for one account and for the whole node, which reads no list of accounts;
 *   - a node statement (services/attestation/attestation.ts createNodeAttestation): it verifies, and it does not
 *     verify with its payload altered, with its seal taken from another node, or without its seal.
 * @usage cd aimeat && pnpm exec vitest run test/unit/approvals-export.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-23 — The run fixture's `principal` is the object production stores ({ kind, id }). It was a string, so it
 *     did not show that `asked_by` was always empty (coherence review of portion 39, C6; approvals-export-workflow-answers.test.ts).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { createT } from '../../src/i18n.js';
import { cutRows, isApprovalAct, kindOfIdentity, readDecisionSummary, type ApprovalRow } from '../../src/services/approvals-export/internal/rows.js';
import { buildExportFiles, csvCell, csvOf, sha256Hex, type ExportMeta } from '../../src/services/approvals-export/internal/files.js';
import { collectApprovalRows } from '../../src/services/approvals-export/internal/sources.js';
import {
  BYTES_PER_RECORD, ROWS_PER_RECORD, archivePrefix, archiveTrimmedDecisions, dropExpiredArchive, readDecisionArchive,
} from '../../src/services/workspace/operations/decision-archive.js';
import { createNodeAttestation, verifyAttestation, type AttestationRecord } from '../../src/services/attestation/attestation.js';

const row = (at: string, ref: string, over: Partial<ApprovalRow> = {}): ApprovalRow => ({
  at, source: 'organism-approvals', verdict: 'approved', kind: 'data-egress', decided_by: 'alice@node', decided_by_kind: 'person',
  asked_by: 'bot#alice@node', asked_at: at, place: 'org-1', ref, subject: '', ground: 'approver role owner; risk low', reason: '', from_archive: '', ...over,
});
const t = (n: number): string => new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString();

describe('cutRows: the newest rows, with a boundary between two times', () => {
  it('keeps everything, newest first, when the rows fit', () => {
    const out = cutRows([row(t(1), 'a'), row(t(3), 'c'), row(t(2), 'b')], 5);
    expect(out.cut).toBe(false);
    expect(out.rows.map(r => r.ref)).toEqual(['c', 'b', 'a']);
    expect(out.next_to).toBeUndefined();
  });

  it('keeps the newest and names the time to ask the rest with', () => {
    const all = [1, 2, 3, 4, 5, 6].map(n => row(t(n), `r${n}`));
    const out = cutRows(all, 4);
    expect(out.cut).toBe(true);
    expect(out.rows.map(r => r.ref)).toEqual(['r6', 'r5', 'r4', 'r3']);
    expect(out.next_to).toBe(t(3));
    // The next export, asked with to = next_to (exclusive), is exactly what was left out.
    expect(all.filter(r => r.at < out.next_to!).map(r => r.ref).sort()).toEqual(['r1', 'r2']);
  });

  it('drops the rows that share the time of the first row left out, so none is lost between two exports', () => {
    const all = [row(t(5), 'e'), row(t(4), 'd'), row(t(3), 'c1'), row(t(3), 'c2'), row(t(3), 'c3'), row(t(1), 'a')];
    const out = cutRows(all, 3);
    expect(out.rows.map(r => r.ref)).toEqual(['e', 'd']);
    expect(out.next_to).toBe(t(4));
    const rest = all.filter(r => r.at < out.next_to!).map(r => r.ref).sort();
    expect(rest).toEqual(['a', 'c1', 'c2', 'c3']);
    expect([...out.rows.map(r => r.ref), ...rest].sort()).toEqual(all.map(r => r.ref).sort());
  });

  it('keeps the limit\'s worth when every row has one time', () => {
    const out = cutRows([row(t(1), 'a'), row(t(1), 'b'), row(t(1), 'c')], 2);
    expect(out.cut).toBe(true);
    expect(out.rows).toHaveLength(2);
  });
});

describe('readDecisionSummary: a log sentence as a verdict and a kind', () => {
  it('reads the gate sentences', () => {
    expect(readDecisionSummary('approved gate: data-egress')).toEqual({ verdict: 'approved', kind: 'gate:data-egress' });
    expect(readDecisionSummary('rejected gate: team:delete')).toEqual({ verdict: 'rejected', kind: 'gate:team:delete' });
    expect(readDecisionSummary('edited & approved gate: publish')).toEqual({ verdict: 'edited', kind: 'gate:publish' });
    expect(readDecisionSummary('auto-approved action: flow:advance')).toEqual({ verdict: 'auto-approved', kind: 'gate:flow:advance' });
  });
  it('reads a publish', () => {
    expect(readDecisionSummary('published shared.notes.n3 v2')).toEqual({ verdict: 'published', kind: 'publish' });
    expect(readDecisionSummary('published 12 record(s) in shared.notes')).toEqual({ verdict: 'published', kind: 'publish' });
  });
  it('never copies the text of a suggestion', () => {
    const read = readDecisionSummary('approved a suggestion: rename the customer column to Secret Client Name');
    expect(read).toEqual({ verdict: 'approved', kind: 'suggestion' });
    expect(readDecisionSummary('declined a suggestion: drop the table')).toEqual({ verdict: 'declined', kind: 'suggestion' });
  });
  it('a sentence it does not know is recorded, and its text is not copied', () => {
    expect(readDecisionSummary('something a member wrote by hand')).toEqual({ verdict: 'recorded', kind: 'decision' });
  });
});

describe('isApprovalAct: which trail entries are approval acts', () => {
  it('takes the tools and routes that approve, decline, review, decide or answer', () => {
    for (const code of [
      'aimeat_decision_review', 'aimeat_workflow_answer', 'aimeat_organism_join_request_review', 'aimeat_exchange_proposal_decide',
      'POST /v1/organisms/:id/approvals/:aid', 'POST /v1/ai/decisions/:id/review', 'POST /v1/agents/v2/agent-proposals/:id/approve',
      'POST /v1/agents/v2/agent-proposals/:id/decline', 'POST /v1/workflows/:id/runs/:runId/steps/:stepId/answer',
    ]) expect(isApprovalAct(code), code).toBe(true);
  });
  it('takes the trail\'s own agent.approved event, whatever the route', () => {
    expect(isApprovalAct('POST /v1/agents', 'agent.approved')).toBe(true);
    expect(isApprovalAct('POST /v1/agents')).toBe(false);
  });
  it('leaves out a call that asks the decision model, and ordinary calls', () => {
    for (const code of ['aimeat_decide', 'POST /v1/ai/decide', 'aimeat_memory_write', 'GET /v1/organisms/:id/approvals', 'POST /v1/memory', 'aimeat_trail_list']) {
      expect(isApprovalAct(code), code).toBe(false);
    }
  });
});

describe('kindOfIdentity', () => {
  it('reads the form of an identity', () => {
    expect(kindOfIdentity('alice@node')).toBe('person');
    expect(kindOfIdentity('bot#alice@node')).toBe('agent');
    expect(kindOfIdentity('eco:news#alice@node')).toBe('app');
    expect(kindOfIdentity('timeout-default')).toBe('node');
  });
});

describe('the CSV cell', () => {
  it('quotes a cell with a comma, a quote or a line break', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "yes"')).toBe('"say ""yes"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
  });
  it('makes a cell a spreadsheet program would run as a formula into text', () => {
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
    expect(csvCell('+1')).toBe('\'+1');
    expect(csvCell('-2')).toBe('\'-2');
    expect(csvCell('@SUM(A1)')).toBe('\'@SUM(A1)');
  });
  it('writes a header line, CRLF rows and a byte order mark', () => {
    const text = csvOf([row(t(1), 'a', { reason: 'Yes, this once.' })]);
    expect(text.charCodeAt(0)).toBe(0xFEFF);
    const lines = text.slice(1).split('\r\n');
    expect(lines[0]).toBe('at,source,verdict,kind,decided_by,decided_by_kind,asked_by,asked_at,place,ref,subject,ground,reason,from_archive');
    expect(lines[1]).toContain('"Yes, this once."');
    expect(lines[2]).toBe('');
  });
});

describe('the files of an export and their checksums', () => {
  const meta: ExportMeta = { node: 'node', job: 'apx-1-00000000', madeAt: t(9), reach: 'own', subject: 'alice@node', maxRows: 100, cut: false, stopped: [] };

  it('checksums.txt lists every other file with its SHA-256, and its own SHA-256 is the export\'s checksum', async () => {
    const built = await buildExportFiles([row(t(1), 'a'), row(t(2), 'b', { source: 'workflow-answers' })], meta, createT('en'));
    const names = built.files.map(f => f.name);
    expect(names).toEqual([
      'ai-decision-reviews.csv', 'organism-approvals.csv', 'team-approvals.csv', 'organism-decision-log.csv', 'workflow-answers.csv', 'action-trail.csv',
      'summary.md', 'summary.pdf', 'checksums.txt',
    ]);
    const sums = built.files.find(f => f.name === 'checksums.txt')!;
    const listed = sums.data.toString('utf8').trim().split('\n');
    expect(listed).toHaveLength(8);
    for (const f of built.files.slice(0, 8)) expect(listed).toContain(`${sha256Hex(f.data)}  ${f.name}`);
    expect(built.checksumsSha256).toBe(sha256Hex(sums.data));
    expect(built.bySource).toMatchObject({ 'organism-approvals': 1, 'workflow-answers': 1, 'team-approvals': 0 });
    // The PDF is a PDF, with the same summary as the text file.
    expect(built.files.find(f => f.name === 'summary.pdf')!.data.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });

  it('one changed row changes that file\'s checksum, and so the signed value', async () => {
    const sumOf = async (r: ApprovalRow): Promise<string> => (await buildExportFiles([r], meta, createT('en'))).files.find(f => f.name === 'organism-approvals.csv')!.sha256;
    expect(await sumOf(row(t(1), 'a'))).toBe(await sumOf(row(t(1), 'a')));
    expect(await sumOf(row(t(1), 'a'))).not.toBe(await sumOf(row(t(1), 'a', { verdict: 'rejected' })));
  });

  it('the summary is written in the asked language and says when rows were left out', async () => {
    const cut: ExportMeta = { ...meta, cut: true, nextTo: t(3), maxRows: 2 };
    const text = async (lang: 'en' | 'fi' | 'es'): Promise<string> => (await buildExportFiles([row(t(4), 'a'), row(t(5), 'b')], cut, createT(lang))).files.find(f => f.name === 'summary.md')!.data.toString('utf8');
    expect(await text('en')).toContain('one export holds at most 2 rows');
    expect(await text('fi')).toContain('yhteen vientiin mahtuu enintään 2 riviä');
    expect(await text('es')).toContain('caben como máximo 2 filas');
    for (const lang of ['en', 'fi', 'es'] as const) {
      const s = await text(lang);
      expect(s).toContain(t(3));
      // Every word was found: a key that is missing comes back as the key itself.
      expect(s).not.toContain('approvalsExport.');
      expect(s).not.toContain('{{');
    }
  });
});

describe('the decision-log archive', () => {
  const ORG = 'org-archive';
  let storage: Storage;
  beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

  const logRow = (id: string, by: string, ts: string, summary = 'published shared.notes.n1 v1'): MemoryRecord => ({
    key: `organism.${ORG}.meta.decisions.${id}`, ownerGaii: by, value: { ts, kind: 'decision', by, summary, refs: ['shared.notes.n1'] },
    visibility: 'private', tags: ['gate'], ttlHours: null, version: 1, createdAt: ts, updatedAt: ts,
  } as MemoryRecord);

  it('keeps a trimmed row under its writer and its month, and gives it back with who wrote it', async () => {
    await archiveTrimmedDecisions(storage, ORG, [
      logRow('u1', 'alice@node', '2026-10-30T10:00:00.000Z', 'approved gate: data-egress'),
      logRow('u2', 'bot#alice@node', '2026-11-02T10:00:00.000Z'),
      logRow('u3', 'alice@node', '2026-11-03T10:00:00.000Z'),
    ]);
    const keys = (await storage.listMemoryKeysByPrefix(archivePrefix(ORG))).map(k => `${k.ownerGaii} ${k.key.slice(archivePrefix(ORG).length)}`).sort();
    expect(keys).toEqual(['alice@node 2026-10', 'alice@node 2026-11', 'bot#alice@node 2026-11']);
    const rows = (await readDecisionArchive(storage, ORG)).sort((a, b) => a.id.localeCompare(b.id));
    expect(rows.map(r => [r.id, r.by, r.summary])).toEqual([
      ['u1', 'alice@node', 'approved gate: data-egress'],
      ['u2', 'bot#alice@node', 'published shared.notes.n1 v1'],
      ['u3', 'alice@node', 'published shared.notes.n1 v1'],
    ]);
  });

  it('stores a row once when a trim runs twice', async () => {
    const rows = [logRow('u1', 'alice@node', '2026-11-02T10:00:00.000Z'), logRow('u2', 'alice@node', '2026-11-02T11:00:00.000Z')];
    await archiveTrimmedDecisions(storage, ORG, rows);
    await archiveTrimmedDecisions(storage, ORG, [...rows, logRow('u3', 'alice@node', '2026-11-02T12:00:00.000Z')]);
    expect((await readDecisionArchive(storage, ORG)).map(r => r.id).sort()).toEqual(['u1', 'u2', 'u3']);
  });

  it('continues a full month in the next part, so no record passes its size', async () => {
    const many = Array.from({ length: ROWS_PER_RECORD + 5 }, (_, i) => logRow(`m${i}`, 'alice@node', '2026-11-05T10:00:00.000Z'));
    await archiveTrimmedDecisions(storage, ORG, many);
    const keys = (await storage.listMemoryKeysByPrefix(archivePrefix(ORG))).map(k => k.key.slice(archivePrefix(ORG).length)).sort();
    expect(keys).toEqual(['2026-11', '2026-11-p2']);
    const first = await storage.getMemory('alice@node', `${archivePrefix(ORG)}2026-11`);
    expect((first!.value as { rows: unknown[] }).rows).toHaveLength(ROWS_PER_RECORD);
    expect(await readDecisionArchive(storage, ORG)).toHaveLength(ROWS_PER_RECORD + 5);
  });

  it('closes a part at its size too, so rows that name many records never make one value too large', async () => {
    const wide = (id: string): MemoryRecord => ({
      ...logRow(id, 'alice@node', '2026-11-06T10:00:00.000Z', 'published 50 record(s) in shared.notes'),
      value: { ts: '2026-11-06T10:00:00.000Z', kind: 'decision', by: 'alice@node', summary: 'published 50 record(s) in shared.notes', refs: Array.from({ length: 50 }, (_, i) => `shared.notes.${'x'.repeat(180)}${i}`) },
    } as MemoryRecord);
    await archiveTrimmedDecisions(storage, ORG, Array.from({ length: 120 }, (_, i) => wide(`w${i}`)));
    const keys = await storage.listMemoryKeysByPrefix(archivePrefix(ORG));
    expect(keys.length).toBeGreaterThan(1);
    for (const k of keys) {
      const rec = await storage.getMemory(k.ownerGaii, k.key);
      expect(JSON.stringify(rec!.value).length).toBeLessThan(BYTES_PER_RECORD + 1000);
    }
    expect(await readDecisionArchive(storage, ORG)).toHaveLength(120);
  });

  it('drops the months older than the months kept, and keeps every month when the setting is 0', async () => {
    await archiveTrimmedDecisions(storage, ORG, [
      logRow('old', 'alice@node', '2020-01-15T10:00:00.000Z'),
      logRow('edge', 'alice@node', '2026-09-15T10:00:00.000Z'),
      logRow('new', 'alice@node', '2026-11-15T10:00:00.000Z'),
    ]);
    const now = new Date('2026-12-05T00:00:00.000Z');
    expect(await dropExpiredArchive(storage, ORG, 0, now)).toBe(0);
    expect(await readDecisionArchive(storage, ORG)).toHaveLength(3);
    // Three months kept from December: September stays, anything older goes.
    expect(await dropExpiredArchive(storage, ORG, 3, now)).toBe(1);
    expect((await readDecisionArchive(storage, ORG)).map(r => r.id).sort()).toEqual(['edge', 'new']);
  });
});

describe('the sources the E2E suite does not write: reviews of AI decisions and workflow answers', () => {
  const NODE = 'node';
  const ALICE = `alice@${NODE}`;
  const BOB = `bob@${NODE}`;
  let storage: Storage;
  const deps = () => ({ storage, config: { nodeId: NODE } as never });

  const decision = (id: string, ownerGhii: string, createdAt: string) => ({
    id, ownerGhii, principal: `claude#${ownerGhii}`, appId: null, subject: 'lead-42', cacheKey: `ck-${id}`, model: 'm-1', createdAt,
    rule: 'send-reply', ruleVersion: 3, outcome: 'ask' as const, keyScope: 'own' as const, provider: 'typesafe', providerKind: 'hosted' as const,
    record: {
      spec: 'aimeat.decision/v1' as const, model: 'm-1', provider: 'typesafe',
      questions: { urgent: { type: 'noul' as const, instructions: 'Is the customer angry about the SECRET-QUESTION?' } },
      answers: { urgent: { type: 'noul' as const, value: 0.5 } },
      thresholds: null, gates: 'send the SECRET-GATE reply', subject: 'lead-42', stateHash: `sha256:${'a'.repeat(64)}`,
      scrub: { removed: {}, total: 0 }, usage: { inputTokens: 1, costUsd: 0 }, requestId: null, keyScope: 'own' as const,
      gate: { on: true as const, stopped: true, task: 't1' },
    },
  });
  const mem = (ownerGaii: string, key: string, value: unknown): MemoryRecord => ({
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: t(0), updatedAt: t(0),
  } as MemoryRecord);
  const run = (workflowId: string, runId: string, by: string, pick: string, answeredAt: string) => ({
    runId, workflowId, principal: { kind: 'agent', id: `runner#${by.includes('@') ? by : ALICE}` }, defSnapshot: { id: workflowId, title: 'Publish', steps: [] }, resolved: [], vars: {},
    mode: 'full-live', status: 'done', startedAt: t(1),
    steps: {
      ask: { state: 'green', writes: [], human: { question: { question: 'Publish the SECRET-DRAFT?', options: [] }, askedAt: t(2), answeredAt, answer: { picks: [pick], pick, other: 'looks fine', by } } },
      work: { state: 'green', writes: [] },
    },
  });

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    await storage.createAiDecision(decision('d1', ALICE, t(10)) as never);
    await storage.createAiDecision(decision('d2', ALICE, t(11)) as never);
    await storage.createAiDecision(decision('d3', BOB, t(12)) as never);
    await storage.setAiDecisionReview('d1', ALICE, { outcome: 'overridden', by: ALICE, at: t(20), note: 'it was billing', override: { urgent: 'SECRET-OVERRIDE' } });
    await storage.setAiDecisionReview('d3', BOB, { outcome: 'confirmed', by: `helper#${BOB}`, at: t(21) });
    await storage.setMemory(mem(ALICE, 'workflows.def.publish', { id: 'publish', title: 'Publish', steps: [] }));
    await storage.setMemory(mem(ALICE, 'workflows.run.publish.r1', run('publish', 'r1', ALICE, 'approve', t(30))));
    await storage.setMemory(mem(BOB, 'workflows.def.weekly', { id: 'weekly', title: 'Weekly', steps: [] }));
    await storage.setMemory(mem(BOB, 'workflows.run.weekly.r9', run('weekly', 'r9', 'timeout-default', 'skip', t(31))));
  });

  it('own reach: the account\'s reviewed decisions and answered questions, with the ground and never the content', async () => {
    const { rows } = await collectApprovalRows(deps(), { reach: 'own', ownerGhii: ALICE, span: {}, maxRows: 100 });
    const review = rows.find(r => r.source === 'ai-decision-reviews');
    expect(review).toMatchObject({
      at: t(20), verdict: 'overridden', kind: 'ai-decision:send-reply', decided_by: ALICE, decided_by_kind: 'person',
      asked_by: `claude#${ALICE}`, asked_at: t(10), place: ALICE, ref: 'd1', subject: 'lead-42',
      ground: 'rule send-reply v3; outcome ask; the gate stopped the action', reason: 'it was billing',
    });
    const answer = rows.find(r => r.source === 'workflow-answers');
    expect(answer).toMatchObject({
      at: t(30), verdict: 'answered:approve', kind: 'workflow-question', decided_by: ALICE, decided_by_kind: 'person',
      asked_at: t(2), place: ALICE, ref: 'publish/r1/ask', ground: 'workflow publish, step ask', reason: 'looks fine',
    });
    // The unreviewed decision and bob's rows are not alice's.
    expect(rows.filter(r => r.source === 'ai-decision-reviews')).toHaveLength(1);
    expect(rows.filter(r => r.source === 'workflow-answers')).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/SECRET-/);
  });

  it('the span narrows by the time of the review, not of the decision', async () => {
    const inside = await collectApprovalRows(deps(), { reach: 'own', ownerGhii: ALICE, span: { from: t(15), to: t(25) }, maxRows: 100 });
    expect(inside.rows.map(r => r.ref)).toEqual(['d1']);
    const before = await collectApprovalRows(deps(), { reach: 'own', ownerGhii: ALICE, span: { to: t(15) }, maxRows: 100 });
    expect(before.rows).toEqual([]);
  });

  it('node reach: every account\'s rows with no list of accounts read, and the subject and the note left empty', async () => {
    const whole = storage.listOwners.bind(storage);
    let ownerListReads = 0;
    storage.listOwners = (() => { ownerListReads += 1; return whole(); }) as typeof storage.listOwners;
    const { rows } = await collectApprovalRows(deps(), { reach: 'node', span: {}, maxRows: 100 });
    expect(ownerListReads).toBe(0);
    expect(rows.filter(r => r.source === 'ai-decision-reviews').map(r => `${r.ref}:${r.verdict}:${r.decided_by_kind}`).sort()).toEqual(['d1:overridden:person', 'd3:confirmed:agent']);
    expect(rows.filter(r => r.source === 'workflow-answers').map(r => `${r.ref}:${r.verdict}:${r.decided_by_kind}`).sort())
      .toEqual(['publish/r1/ask:answered:approve:person', 'weekly/r9/ask:default-after-timeout:skip:node']);
    expect(rows.every(r => r.subject === '' && r.reason === '')).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/SECRET-|it was billing|looks fine|lead-42/);
  });
});

describe('a node statement: the signed checksum of an export', () => {
  const config = { nodeId: 'aimeat-test-001-export' };
  let storage: Storage;
  let att: AttestationRecord;
  const copy = (a: AttestationRecord): AttestationRecord => JSON.parse(JSON.stringify(a));

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const kp = await generateKeyPair();
    await storage.setNodeKey(kp.publicKey, kp.privateKey);
    att = await createNodeAttestation(storage, config, { kind: 'approvals-export', payload: { checksums_sha256: 'a'.repeat(64), rows: 3 }, reference: 'apx-1-00000000' });
  });

  it('is complete at once, signed with both node keys, and verifies', async () => {
    expect(att.state).toBe('complete');
    expect(att.kind).toBe('approvals-export');
    expect(att.parties).toEqual([config.nodeId]);
    expect(att.seal?.alg).toBe('Ed25519');
    expect(att.seal?.pq.alg).toBe('ML-DSA-65');
    expect(await verifyAttestation(storage, att)).toBe(true);
  });

  it('does not verify with its payload altered', async () => {
    const forged = copy(att);
    (forged.payload as { rows: number }).rows = 4;
    expect(await verifyAttestation(storage, forged)).toBe(false);
  });

  it('does not verify with either half of the signature changed', async () => {
    const other = await createNodeAttestation(storage, config, { kind: 'approvals-export', payload: { checksums_sha256: 'b'.repeat(64) } });
    const ed = copy(att);
    ed.seal!.signature = other.seal!.signature;
    expect(await verifyAttestation(storage, ed)).toBe(false);
    const pq = copy(att);
    pq.seal!.pq.signature = other.seal!.pq.signature;
    expect(await verifyAttestation(storage, pq)).toBe(false);
  });

  it('does not verify when another node\'s keys signed it, or without its seal', async () => {
    const elsewhere = new SqliteStorage(':memory:') as unknown as Storage;
    const kp = await generateKeyPair();
    await elsewhere.setNodeKey(kp.publicKey, kp.privateKey);
    const foreign = await createNodeAttestation(elsewhere, config, { kind: 'approvals-export', payload: att.payload });
    const swapped = copy(att);
    swapped.seal = foreign.seal;
    expect(await verifyAttestation(storage, swapped)).toBe(false);
    const bare = copy(att);
    delete bare.seal;
    expect(await verifyAttestation(storage, bare)).toBe(false);
  });
});
