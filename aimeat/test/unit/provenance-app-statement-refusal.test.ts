/**
 * @file test/unit/provenance-app-statement-refusal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app without provenance:write that states `ai_provenance` is answered 403 SCOPE_DENIED
 *   also by the routes that do not catch the refusal themselves (security review portion 38, round 1).
 * @usage cd aimeat && pnpm exec vitest run test/unit/provenance-app-statement-refusal.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Router, type ErrorRequestHandler } from 'express';
import { provenanceUnitNode, ghiiOf, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';
import { dataPackagesRouter } from '../../src/routes/datapackages.js';
import { designbookRouter } from '../../src/routes/designbook.js';
import { appUiRouter } from '../../src/routes/app-ui.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { errorHandler } from '../../src/middleware/fallback-handlers.js';

let node: ProvenanceUnitNode;
let alice: string;
const thrown: string[] = [];
const seen: ErrorRequestHandler = (err, _req, _res, next) => { thrown.push((err as Error).name); next(err); };
/** The router with the node's own error handler behind it, as the running node has it. */
const withErrors = (r: Router): Router => { const w = Router(); w.use(r); w.use(seen); w.use(errorHandler('aimeat-provenance-unit') as ErrorRequestHandler); return w; };

const STATEMENT = { level: 'ai-generated', human_involvement: 'none', method: 'fully-generated' };
const LAYOUT = { v: 1, blocks: [{ id: 'history-intro', component: 'section', props: { title: 'History' } }] };
const pkg = (name: string) => ({ name, changes: 'first', visibility: 'private', resources: [{ name: 'rows', rows: [{ city: 'Oulu', n: 1 }] }] });
const part = (id: string) => ({ id, kind: 'genre', title: 'Ledgerline', summary: 'A ruled ledger page.', body: { template: 'genre-almanac' } });
const SCOPES = ['memory:read', 'memory:write', 'storage:write', 'storage:read'];
const said = (r: { status: number; body: unknown }): unknown[] => [r.status, (r.body as { error?: { code?: string } }).error?.code];

beforeEach(async () => {
  thrown.length = 0;
  node = await provenanceUnitNode((c, s) => [memoryRouter, dataPackagesRouter, designbookRouter, appUiRouter].map(f => withErrors(f(c, s))),
    { publishGate: 'off', aiLabelPublic: 'light' } as never);
  alice = await node.owner('alice');
  const at = new Date().toISOString();
  await node.storage.createApp({
    ownerGaii: ghiiOf('alice'), ownerName: 'alice', filename: 'week.html', versionNumber: 1, contentHash: 'h', size: 1, mimeType: 'text/html',
    title: 'Week', description: '', visibility: 'public', createdAt: at, updatedAt: at, manifest: {}, tags: [],
  } as never);
});
afterEach(async () => { await node.close(); });

describe('an app without provenance:write that states ai_provenance', () => {
  it('CONTROL: the memory write is refused with 403 SCOPE_DENIED', async () => {
    const app = await node.app('alice', 'week.html', SCOPES);
    const r = await node.call('/v1/memory', { method: 'POST', token: app, body: { key: 'week.note', value: 'x', visibility: 'private', ai_provenance: STATEMENT } });
    expect(said(r)).toEqual([403, 'SCOPE_DENIED']);
  });

  it('CONTROL: without a statement, and by the person with one, all three are written', async () => {
    const app = await node.app('alice', 'week.html', SCOPES);
    const status = async (path: string, method: string, token: string, body: unknown): Promise<number> => (await node.call(path, { method, token, body })).status;
    expect([
      await status('/v1/datapackages', 'POST', app, pkg('plain')),
      await status('/v1/apps/alice/week.html/ui', 'PUT', app, { layout: LAYOUT }),
      await status('/v1/designbook', 'POST', app, { part: part('genre-ledger-a') }),
      await status('/v1/datapackages', 'POST', alice, { ...pkg('mine'), ai_provenance: STATEMENT }),
      await status('/v1/apps/alice/week.html/ui', 'PUT', alice, { layout: LAYOUT, ai_provenance: STATEMENT }),
      await status('/v1/designbook', 'POST', alice, { part: part('genre-ledger-c'), ai_provenance: STATEMENT }),
    ]).toEqual([201, 200, 201, 201, 200, 201]);
  });

  it('POST /v1/datapackages: 403 SCOPE_DENIED', async () => {
    const app = await node.app('alice', 'week.html', SCOPES);
    const r = await node.call('/v1/datapackages', { method: 'POST', token: app, body: { ...pkg('stated'), ai_provenance: STATEMENT } });
    expect(said(r), thrown.join(' | ')).toEqual([403, 'SCOPE_DENIED']);
  });

  it('PUT /v1/apps/:owner/:filename/ui: 403 SCOPE_DENIED', async () => {
    const app = await node.app('alice', 'week.html', SCOPES);
    const r = await node.call('/v1/apps/alice/week.html/ui', { method: 'PUT', token: app, body: { layout: LAYOUT, ai_provenance: STATEMENT } });
    expect(said(r), thrown.join(' | ')).toEqual([403, 'SCOPE_DENIED']);
  });

  it('POST /v1/designbook: 403 SCOPE_DENIED', async () => {
    const app = await node.app('alice', 'week.html', SCOPES);
    const r = await node.call('/v1/designbook', { method: 'POST', token: app, body: { part: part('genre-ledger-b'), ai_provenance: STATEMENT } });
    expect(said(r), thrown.join(' | ')).toEqual([403, 'SCOPE_DENIED']);
  });
});
