/**
 * @file test/unit/refinery-batch-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A page of a refinery batch, and the start of one, on a real SQLite store: a message
 *   that fails by its own fault is filed and does not hold the batch on its page (F-e2a4c3f1fc), a
 *   failure of the batch still gives the page back, and a start on REST and on MCP counts one call
 *   against the account's AI call limit (F-1e7a9592ea).
 *
 *   WHAT IS A STAND-IN. The mailbox (connections/read.ts, connections/access.ts) and the row store
 *   (workspace-rows/row-service.ts), as in atomic-once-jobs.test.ts. A rule of the definition names
 *   the kind of every message, a kind without fields, so no model is asked.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refinery-batch-page.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceRowError } from '../../src/services/workspace-rows/row-space.js';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';

type Json = Record<string, unknown>;
interface Answer { ok: boolean; code?: string; status?: number; message?: string; data?: unknown }

const box = vi.hoisted(() => ({
  pages: {} as Record<string, { ids: string[]; next: string }>,
  mail: {} as Record<string, unknown>,
  rows: new Map<string, Record<string, unknown>>(),
  occurred: new Map<string, unknown>(),
  refuseRows: null as null | ((row: { rowId?: string; body: Record<string, unknown> }) => Error | null),
}));

vi.mock('../../src/services/connections/read.js', async (original) => ({
  ...(await original<object>()),
  readResource: async (_ctx: unknown, _id: string, resource: string, params: Json): Promise<Answer> => {
    if (resource === 'messages') {
      const page = box.pages[String(params.page_token ?? '')];
      return { ok: true, data: { messages: page.ids.map((id) => ({ id })), nextPageToken: page.next } };
    }
    if (resource === 'attachment') return box.mail[`att:${String(params.attachment_id)}`] as Answer;
    return (box.mail[String(params.id)] as Answer | undefined) ?? { ok: false, code: 'PROVIDER_ERROR', status: 404, message: 'no such message' };
  },
}));
vi.mock('../../src/services/connections/access.js', async (original) => ({
  ...(await original<object>()), requireOwnConnection: async () => true,
}));
vi.mock('../../src/services/workspace-rows/row-service.js', async (original) => ({
  ...(await original<object>()),
  readRow: async (_d: unknown, _c: unknown, _o: string, _w: string, _s: string, rowId: string) => {
    const row = box.rows.get(rowId);
    if (!row) throw new WorkspaceRowError('NOT_FOUND', 404, 'no such row');
    return { row: { body: row } };
  },
  appendRows: async (_d: unknown, _c: unknown, input: { space: string; rows: Array<{ rowId?: string; occurredAt?: string; body: Json }> }) => {
    for (const row of input.rows) {
      const refused = box.refuseRows?.(row);
      if (refused) throw refused;
      if (input.space === 'viesti') { box.rows.set(String(row.rowId), row.body); box.occurred.set(String(row.rowId), row.occurredAt); }
    }
    return { namespace: 'mail.items' };
  },
}));
vi.mock('../../src/services/content/risk-intake.js', async (original) => ({
  ...(await original<object>()), contentRiskAfterWrite: () => {},
}));

const good = (id: string, date?: string): Answer => ({ ok: true, data: {
  id, ...(date === undefined ? { internalDate: String(Date.UTC(2026, 11, 20)) } : {}),
  payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'bob <bob@news.example>' }, { name: 'Subject', value: `Letter ${id}` }, ...(date === undefined ? [] : [{ name: 'Date', value: date }])],
    body: { data: Buffer.from('Hello.').toString('base64url') } },
} });
const TOO_LARGE: Answer = { ok: false, code: 'TOO_LARGE', message: 'That is more than 4 MB of answer.' };
const DOWN: Answer = { ok: false, code: 'UNREACHABLE', message: 'The mailbox could not be reached.' };

let node: AiUnitNode;
let caller: Parameters<typeof import('../../src/services/refinery/runs.js')['startRun']>[1];
let turn = 0;

// The first load of the route's modules takes seconds on a busy machine, so it is not on a test's clock.
beforeAll(async () => { await import('../../src/routes/refinery.js'); await import('../../src/mcp/refinery.js'); }, 120_000);
beforeEach(async () => {
  box.pages = {}; box.mail = {}; box.rows.clear(); box.occurred.clear(); box.refuseRows = null;
  const { refineryRouter } = await import('../../src/routes/refinery.js');
  // A node id of its own for each test: the AI call limit counts an account for the life of the process.
  node = await aiUnitNode({ nodeId: `aimeat-refinery-page-${++turn}`, settings: null,
    config: { encryptionKey: 'ab'.repeat(32), rateLimits: { openrouter: { windowMs: 60_000, max: 2 } } } as never,
    routers: (config, storage) => [refineryRouter(config, storage)] });
  caller = { ownerGhii: node.owner, owner: 'alice', principal: node.owner, roles: ['owner'], scopes: [], isOwner: true };
  await node.record('mail.config', {
    connectionId: 'c1', provider: 'google-mail', since: '2026-12-01', query: '', organismId: 'org-1', workspaceId: 'ws-1', batchSize: 3,
    classes: ['newsletter'], rules: [{ match: 'domain', value: 'news.example', klass: 'newsletter' }],
  });
});
afterEach(async () => { await node.close(); });

const batch = async (messageIds?: string[]) => {
  const { startRun } = await import('../../src/services/refinery/runs.js');
  return startRun({ storage: node.storage, config: node.config }, caller, 'mail', { messageIds }).done;
};
const cursorPage = async (): Promise<unknown> => ((await node.storage.getMemory(node.owner, 'mail.cursor'))?.value as Json | undefined)?.page;
const lastRun = async (): Promise<Json> => ((await node.storage.getMemory(node.owner, 'mail.runs'))!.value as Json[])[0];

describe('a message that fails by its own fault', () => {
  it.each([
    ['larger than the node reads', TOO_LARGE, 'TOO_LARGE'],
    ['gone from the mailbox', undefined, 'PROVIDER_ERROR'],
  ])('is filed as Unclear when it is the only one of its page, and the next batch goes on: %s', async (_what, answer, code) => {
    box.pages = { '': { ids: ['big'], next: 'p2' }, p2: { ids: ['m1'], next: '' } };
    box.mail = { ...(answer ? { big: answer } : {}), m1: good('m1') };
    const first = await batch();
    expect(first.status).toBe('done');
    expect(first.counts).toMatchObject({ seen: 0, unclear: 1 });
    expect(box.rows.get('google-mail:big')).toMatchObject({ queue: 'epaselva', klass: 'ERROR' });
    expect(String(box.rows.get('google-mail:big')!.error)).toContain(code);
    expect(await cursorPage()).toBe('p2');
    expect(await lastRun()).toMatchObject({ failed: 1 });
    expect((await batch()).counts.seen).toBe(1);
    expect(box.rows.has('google-mail:m1')).toBe(true);
  });

  it('does not hold a page whose other messages were filed before', async () => {
    box.pages = { '': { ids: ['m1', 'big', 'm2'], next: 'p2' } };
    box.mail = { m1: good('m1'), m2: good('m2'), big: TOO_LARGE };
    box.rows.set('google-mail:m1', {}).set('google-mail:m2', {});
    const run = await batch();
    expect(run.status).toBe('done');
    expect(run.counts).toMatchObject({ seen: 0, unclear: 1, skipped_seen: 2 });
    expect(await cursorPage()).toBe('p2');
  });

  it('is filed when its row is larger than a row may be', async () => {
    box.pages = { '': { ids: ['m1'], next: 'p2' } };
    box.mail = { m1: good('m1') };
    box.refuseRows = (row) => (row.body.klass === 'newsletter' ? new WorkspaceRowError('ROW_TOO_LARGE', 413, 'rows[0] is too large') : null);
    expect((await batch()).status).toBe('done');
    expect(box.rows.get('google-mail:m1')).toMatchObject({ klass: 'ERROR' });
  });

  it('is filed at the time of filing when its date is no date', async () => {
    box.pages = { '': { ids: ['m1'], next: 'p2' } };
    box.mail = { m1: good('m1', 'the day after tomorrow') };
    expect((await batch()).counts.seen).toBe(1);
    expect(box.occurred.get('google-mail:m1')).toBeUndefined();
  });
});

describe('the attachments of one message', () => {
  const pdf = (id: string, words: string) => { box.mail[`att:${id}`] = { ok: true, provider: 'google-mail', data: { data: Buffer.from(words).toString('base64url') } }; };
  const store = async () => {
    const { readAttachments } = await import('../../src/services/refinery/pipeline.js');
    const ctx = { deps: { storage: node.storage, config: node.config }, caller, def: { connectionId: 'c1', keepText: false }, conn: {} };
    return readAttachments(ctx as never, { id: 'm1', attachments: ['a1', 'a2'].map((id) => ({ id, filename: 'invoice.pdf', mime: 'application/pdf', size: 9 })) } as never);
  };

  it('with one name are two stored files, each with its own content', async () => {
    pdf('a1', 'first'); pdf('a2', 'second');
    const keys = (await store()).stored.map((s) => String(s.key));
    expect(keys).toEqual(['mail/google-mail/m1/invoice.pdf', 'mail/google-mail/m1/2-invoice.pdf']);
    const held = await Promise.all(keys.map(async (k) => (await node.storage.getStorageFile(node.owner, k))?.data.toString()));
    expect(held).toEqual(['first', 'second']);
    // The same message run again writes the same two files.
    await store();
    expect((await node.storage.listStorageFiles(node.owner)).map((f) => f.key).sort()).toEqual([...keys].sort());
  });

  it('that do not fit in the storage say so on the row, and cost nothing', async () => {
    pdf('a1', 'first'); pdf('a2', 'second');
    (node.config as { storageQuotaMb: number }).storageQuotaMb = 0;
    const { stored } = await store();
    expect(stored).toHaveLength(2);
    for (const s of stored) expect(String(s.error)).toContain('Storage quota exceeded');
    expect(await node.storage.listStorageFiles(node.owner)).toHaveLength(0);
  });
});

describe('a failure of the batch', () => {
  it('gives the page back when the mailbox does not answer, as before', async () => {
    box.pages = { '': { ids: ['m1', 'm2'], next: 'p2' } };
    box.mail = { m1: DOWN, m2: DOWN };
    const run = await batch();
    expect(run.status).toBe('failed');
    expect(run.error).toContain('BATCH_FAILED');
    expect(await cursorPage()).toBe('');
    expect(box.rows.size).toBe(0);
    box.mail = { m1: good('m1'), m2: good('m2') };
    expect((await batch()).counts.seen).toBe(2);
  });

  it('gives the page back when one message is too large and the others meet a mailbox that is down', async () => {
    box.pages = { '': { ids: ['big', 'm1'], next: 'p2' } };
    box.mail = { big: TOO_LARGE, m1: DOWN };
    expect((await batch()).status).toBe('failed');
    expect(await cursorPage()).toBe('');
    box.mail = { big: TOO_LARGE, m1: good('m1') };
    expect((await batch()).counts).toMatchObject({ seen: 1, skipped_seen: 1 });
  });

  it('gives the page back when the failure cannot be filed either', async () => {
    box.pages = { '': { ids: ['big'], next: 'p2' } };
    box.mail = { big: TOO_LARGE };
    box.refuseRows = () => new WorkspaceRowError('NOT_FOUND', 404, 'the workspace is gone');
    expect((await batch()).status).toBe('failed');
    expect(await cursorPage()).toBe('');
  });

  it('files nothing when every message a person named fails, as before', async () => {
    const run = await batch(['zz1', 'zz2']);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('BATCH_FAILED');
    expect(box.rows.size).toBe(0);
  });

  it('files the one that failed among good ones, as before', async () => {
    box.pages = { '': { ids: ['m1', 'm2'], next: 'p2' } };
    box.mail = { m1: good('m1'), m2: DOWN };
    expect((await batch()).counts).toMatchObject({ seen: 1, unclear: 1 });
    expect(box.rows.get('google-mail:m2')).toMatchObject({ klass: 'ERROR' });
  });
});

describe('a start counts against the AI call limit of the account', () => {
  const start = () => fetch(`${node.base}/v1/refinery/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefix: 'mail' }) });
  const idle = async (id: string): Promise<void> => {
    for (let i = 0; i < 200; i++) {
      const r = await (await fetch(`${node.base}/v1/refinery/runs/${id}`)).json() as { data: { run: { status: string } } };
      if (r.data.run.status !== 'running') return;
      await new Promise((ok) => setTimeout(ok, 10));
    }
    throw new Error('the batch did not end');
  };
  beforeEach(() => { box.pages = { '': { ids: [], next: '' } }; });

  it('on REST: the start over the limit is refused with the time to come back, and starts nothing', async () => {
    for (let i = 0; i < 2; i++) {
      const res = await start();
      expect(res.status).toBe(202);
      await idle(((await res.json()) as { data: { run: { id: string } } }).data.run.id);
    }
    const over = await start();
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await node.storage.getMemory(node.owner, 'mail.runs'))!.value as Json[]).toHaveLength(2);
  });

  it('on MCP: the same count, and the tool says RATE_LIMITED', async () => {
    const tools: Record<string, (args: Json) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>> = {};
    const { registerRefineryTools } = await import('../../src/mcp/refinery.js');
    const mcp = { registerTool: (name: string, _d: unknown, run: never) => { tools[name] = run; } };
    registerRefineryTools(mcp as never, node.storage, node.config, () => `robot#${node.owner}`, ['*'], (() => ({
      owner: 'alice', ownerGhii: node.owner, principal: `robot#${node.owner}`, roles: ['agent'], scopes: ['*', 'connections:read-as-owner'], inPerson: false,
    })) as never);
    for (let i = 0; i < 2; i++) {
      const id = (JSON.parse((await tools.aimeat_refinery_run({ prefix: 'mail' })).content[0].text) as { run: { id: string } }).run.id;
      await idle(id);
    }
    const over = await tools.aimeat_refinery_run({ prefix: 'mail' });
    expect(over.isError).toBe(true);
    expect(over.content[0].text).toContain('RATE_LIMITED');
  });

  it('a schedule keeps its batches, and a second start of a working batch counts nothing', async () => {
    for (let i = 0; i < 4; i++) expect((await batch()).status).toBe('done');
    let open = (): void => {};
    const wait = new Promise<void>((r) => { open = r; });
    box.pages = { '': { ids: ['m1'], next: '' } };
    const get = node.storage.getMemory.bind(node.storage);
    node.storage.getMemory = async (owner, key, ...rest) => { if (key === 'mail.config') await wait; return get(owner, key, ...rest as []); };
    const first = await start();
    expect(first.status).toBe(202);
    for (let i = 0; i < 4; i++) {
      const again = await start();
      expect(again.status).toBe(200);
      expect(((await again.json()) as { data: { already_running: boolean } }).data.already_running).toBe(true);
    }
    box.mail = { m1: good('m1') };
    open();
    await idle(((await first.json()) as { data: { run: { id: string } } }).data.run.id);
    // One turn of two was used: the next start goes through.
    const next = await start();
    expect(next.status).toBe(202);
    await idle(((await next.json()) as { data: { run: { id: string } } }).data.run.id);
  });
});
