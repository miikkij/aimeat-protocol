/**
 * @file test/unit/publication-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_publication and aimeat_publication_follow on the CLI dispatch (federation phase E):
 *   each action reaches its route of routes/federation-peer/publications.ts with every parameter it takes.
 * @usage pnpm exec vitest run test/unit/publication-dispatch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (federation phase E).
 */
import { describe, it, expect } from 'vitest';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';
import type { JsonObject } from '../../src/tool-dispatch/tool-call-helpers.js';

interface Sent { method: string; path: string; body?: unknown }

function run(name: string, input: JsonObject): Promise<Sent[]> {
  const sent: Sent[] = [];
  const ok = { ok: true, data: {} } as never;
  const push = (method: string, path: string, body?: unknown) => { sent.push({ method, path, body }); return Promise.resolve(ok); };
  const ctx = {
    client: {
      get: (p: string) => push('GET', p), post: (p: string, b?: unknown) => push('POST', p, b),
      patch: (p: string, b?: unknown) => push('PATCH', p, b), delete: (p: string) => push('DELETE', p),
    },
    config: { agent: 'probe', owner: 'prober', node_url: 'http://node.test' },
    agentPath: 'probe',
  };
  const tool = CONNECT_CLI_TOOLS.find(t => t.name === name);
  if (!tool) throw new Error(`${name} is not in the CLI dispatch table`);
  return Promise.resolve(tool.handler(ctx as never, input)).then(() => sent);
}
const pub = (input: JsonObject) => run('aimeat_publication', input);
const fol = (input: JsonObject) => run('aimeat_publication_follow', input);
const tags = { lang: ['pt-PT'] };

describe('aimeat_publication on the CLI dispatch', () => {
  it('list, create and update', async () => {
    expect(await pub({ action: 'list' })).toEqual([{ method: 'GET', path: '/v1/publications', body: undefined }]);
    expect(await pub({ action: 'create', id: 'manual', title: 'T', narrowing: true, feedback_route: 'chain' }))
      .toEqual([{ method: 'POST', path: '/v1/publications', body: { id: 'manual', title: 'T', narrowing: true, feedback_route: 'chain' } }]);
    expect(await pub({ action: 'update', id: 'manual', title: 'U', narrowing: false, feedback_route: 'direct' }))
      .toEqual([{ method: 'PATCH', path: '/v1/publications/manual', body: { title: 'U', narrowing: false, feedback_route: 'direct' } }]);
  });

  it('issue sends every credential field; revoke names the serial in the path', async () => {
    const [i] = await pub({ action: 'issue', id: 'manual', publications: ['manual'], holder_key: 'K', holder_pq_key: 'Q', holder_node: 'n', label: 'L', tags, may_narrow: true, days: 9 });
    expect(i).toEqual({ method: 'POST', path: '/v1/publications/manual/credentials', body: { publications: ['manual'], holder_key: 'K', holder_pq_key: 'Q', holder_node: 'n', label: 'L', tags, may_narrow: true, days: 9 } });
    expect(await pub({ action: 'revoke', id: 'manual', serial: 's1' })).toEqual([{ method: 'DELETE', path: '/v1/publications/manual/credentials/s1', body: undefined }]);
  });

  it('post puts section and lang under ref; acks names the number', async () => {
    const [p] = await pub({ action: 'post', id: 'manual', kind: 'safety', title: 'T', text: 'x', version: '3', section: '4.1', lang: 'pt-PT', audience: tags });
    expect(p).toEqual({ method: 'POST', path: '/v1/publications/manual/changes', body: { kind: 'safety', title: 'T', text: 'x', version: '3', audience: tags, ref: { section: '4.1', lang: 'pt-PT' } } });
    expect(await pub({ action: 'acks', id: 'manual', seq: 4 })).toEqual([{ method: 'GET', path: '/v1/publications/manual/changes/4/acks', body: undefined }]);
  });

  it('feedback filters by status; feedback_update sends the answer and the known issue', async () => {
    expect(await pub({ action: 'feedback', id: 'manual', status: 'new' })).toEqual([{ method: 'GET', path: '/v1/publications/manual/feedback?status=new', body: undefined }]);
    const [u] = await pub({ action: 'feedback_update', id: 'manual', item_id: 'i1', status: 'fixed', reply: 'r', fixed_version: '3.3', duplicate_of: 'i0', known_title: 'K', known_audience: tags, acknowledge: true });
    expect(u).toEqual({ method: 'PATCH', path: '/v1/publications/manual/feedback/i1', body: { status: 'fixed', reply: 'r', fixed_version: '3.3', duplicate_of: 'i0', acknowledge: true, known: { title: 'K', audience: tags } } });
    const [c] = await pub({ action: 'feedback_update', id: 'manual', item_id: 'i1', clear_known: true });
    expect(c.body).toEqual({ known: null });
  });
});

describe('aimeat_publication_follow on the CLI dispatch', () => {
  const base = '/v1/publications/following/pubnode/manual';
  it('list, follow, read, unfollow and pull', async () => {
    expect(await fol({ action: 'list' })).toEqual([{ method: 'GET', path: '/v1/publications/following', body: undefined }]);
    const cred = [{ text: 't', signature: 's' }];
    expect(await fol({ action: 'follow', publisher_url: 'http://p', publication: 'manual', credential: cred }))
      .toEqual([{ method: 'POST', path: '/v1/publications/following', body: { publisher_url: 'http://p', publication: 'manual', credential: cred } }]);
    expect(await fol({ action: 'read', publisher: 'pubnode', publication: 'manual' })).toEqual([{ method: 'GET', path: base, body: undefined }]);
    expect(await fol({ action: 'unfollow', publisher: 'pubnode', publication: 'manual' })).toEqual([{ method: 'DELETE', path: base, body: undefined }]);
    expect(await fol({ action: 'pull', publisher: 'pubnode', publication: 'manual' })).toEqual([{ method: 'POST', path: `${base}/pull`, body: {} }]);
  });

  it('feedback puts where under target; status, known, ack, notify and revoke go to ask', async () => {
    const [f] = await fol({ action: 'feedback', publisher: 'pubnode', publication: 'manual', kind: 'bug', text: 'x', same_as: 'k1', version: '3', section: '4', lang: 'pt-PT', region: 'BR', device: '17' });
    expect(f).toEqual({ method: 'POST', path: `${base}/ask`, body: { what: 'feedback', kind: 'bug', text: 'x', same_as: 'k1', target: { version: '3', section: '4', lang: 'pt-PT', region: 'BR', device: '17' } } });
    expect((await fol({ action: 'status', publisher: 'pubnode', publication: 'manual' }))[0].body).toEqual({ what: 'status' });
    expect((await fol({ action: 'known', publisher: 'pubnode', publication: 'manual' }))[0].body).toEqual({ what: 'known' });
    expect((await fol({ action: 'ack', publisher: 'pubnode', publication: 'manual', seq: 4 }))[0].body).toEqual({ what: 'ack', seq: 4 });
    expect((await fol({ action: 'notify', publisher: 'pubnode', publication: 'manual', url: 'http://n' }))[0].body).toEqual({ what: 'notify', url: 'http://n' });
    expect((await fol({ action: 'notify', publisher: 'pubnode', publication: 'manual' }))[0].body).toEqual({ what: 'notify', url: null });
    const narrowed = { text: 't', signature: 's' };
    expect((await fol({ action: 'revoke', publisher: 'pubnode', publication: 'manual', narrowed }))[0].body).toEqual({ what: 'revoke', narrowed });
  });

  it('narrow sends every field of the new credential', async () => {
    const [n] = await fol({ action: 'narrow', publisher: 'pubnode', publication: 'manual', holder_key: 'K', holder_pq_key: 'Q', holder_node: 'r', label: 'L', tags, days: 5, may_narrow: false, may_send_feedback: false });
    expect(n).toEqual({ method: 'POST', path: `${base}/narrow`, body: { holder_key: 'K', holder_pq_key: 'Q', holder_node: 'r', label: 'L', tags, days: 5, may_narrow: false, may_send_feedback: false } });
  });
});
