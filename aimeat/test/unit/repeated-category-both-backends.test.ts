/**
 * @file test/unit/repeated-category-both-backends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lists of actions on a whole node of each storage provider: `category` given twice is
 *   an error of the request, 400 INVALID_INPUT with the parameter's name. PostgreSQL answered 500, because
 *   the array reached the query, and SQLite answered 200 with an empty list.
 *   public-catalogue-answers.test.ts holds the other parameters on the backend of the run.
 * @usage cd aimeat && pnpm exec vitest run test/unit/repeated-category-both-backends.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 58).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { bootNode, type BootedNode } from '../helpers/boot-node.js';
import { ownNodeDb } from '../helpers/own-node-db.js';

requirePostgresWhenAsked('repeated-category-both-backends');
const BACKENDS: Array<[string, number]> = [['sqlite', 28_492], ...(process.env.DATABASE_URL ? [['postgres-kysely', 28_493] as [string, number]] : [])];
const LISTS = ['/v1/catalogue', '/v1/catalogue/actions', '/v1/actions'];

describe.each(BACKENDS)('the lists of actions: %s', (backend, port) => {
  let node: BootedNode;
  beforeAll(async () => {
    const db = backend === 'sqlite'
      ? { storageProvider: 'sqlite' as const, sqlitePath: ':memory:', dbUrl: null }
      : (await ownNodeDb(`category-${port}`, { backend: 'postgres-kysely' })).config;
    node = await bootNode({ port, nodeId: `aimeat-unit-001-category-${port}`, configure: c => { Object.assign(c, db); } });
    const at = new Date().toISOString();
    for (const [id, category] of [['sum', 'maths'], ['draw', 'art']]) {
      await node.storage.createAction({
        id, displayName: id, description: id, providerGaii: `helper#alice@${node.nodeId}`, category, inputSchema: {}, outputSchema: {},
        pricing: { model: 'per_call', morsels: 0 }, tags: [], visibility: 'public', status: 'active', createdAt: at, updatedAt: at,
      } as never);
    }
  }, 120_000);
  afterAll(async () => { node?.scheduler?.stop?.(); await new Promise(r => { if (node) node.server.close(r); else r(null); }); });

  const ask = async (path: string) => {
    const res = await fetch(`${node.baseUrl}${path}`);
    return { status: res.status, body: await res.json() as { data?: { actions: Array<{ id: string }> }; error?: { code: string; message: string } } };
  };

  it.each(LISTS)('%s refuses a category given twice and names it', async path => {
    const { status, body } = await ask(`${path}?category=maths&category=art`);
    expect({ status, code: body.error?.code }).toEqual({ status: 400, code: 'INVALID_INPUT' });
    expect(body.error?.message).toContain('"category" is given more than once');
  });

  it.each(LISTS)('use kept: %s lists one category when it is given once, and all without it', async path => {
    const ids = async (query: string) => (await ask(`${path}${query}`)).body.data?.actions.map(a => a.id).sort();
    expect(await ids('?category=maths')).toEqual(['sum']);
    expect(await ids('')).toEqual(['draw', 'sum']);
  });
});
