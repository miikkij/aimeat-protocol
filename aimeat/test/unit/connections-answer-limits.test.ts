/**
 * @file test/unit/connections-answer-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two limits of the outbound connections. Splitting a person's text into a thread or an
 *   article takes time in proportion to its length, whatever the text is, and splits as it did before.
 *   And an outside server's answer is read up to a limit in every reader of the unit: publishing, its
 *   refusals, metrics, attaching, renewing and mail (security review portion 54, F-dcd0c2d759,
 *   F-7f5fb20de3, F-446f6cbab7, F-b2cd5be8a9).
 *
 *   The time cases bound the thread's CPU time, not the clock (test/helpers/thread-cpu.ts), and size
 *   their input so that the earlier reading took many times the bound. The answer cases count the
 *   megabytes the reader took of an answer of 64.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connections-answer-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionNode, endlessBody, installUpstream, jsonAnswer, type ConnectionNode, type Upstream, type UpstreamCall } from '../helpers/connection-fixture.js';
import { cpuMs } from '../helpers/thread-cpu.js';
import { splitThread, toDraftBlocks } from '../../src/services/connections/internal/publish-x-long.js';
import { publishToProvider } from '../../src/services/connections/internal/publish.js';
import { readMetrics } from '../../src/services/connections/metrics.js';
import { mintSession } from '../../src/services/connections/attach.js';
import { ensureFreshCredential } from '../../src/services/connections/refresh.js';
import { sendThroughMailbox } from '../../src/services/connections/send-mail.js';
import { findProvider } from '../../src/services/connections/providers.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const CEILING_MS = 400;

describe('splitting a text for X', () => {
  it('takes time in proportion to the length of the text', () => {
    // 60 000 characters is under the caption limit of the request body, and took seconds before.
    const gaps = `a${'\n'.repeat(60_000)}b`;
    expect(cpuMs(() => splitThread(gaps, {})), 'empty lines').toBeLessThan(CEILING_MS);
    expect(cpuMs(() => splitThread(`a\n${' '.repeat(60_000)}b`, {})), 'spaces').toBeLessThan(CEILING_MS);
    expect(cpuMs(() => splitThread('\n---'.repeat(15_000), {})), 'rules').toBeLessThan(CEILING_MS);
    const wide = `## ${' '.repeat(60_000)}x\u2028y`;
    expect(cpuMs(() => toDraftBlocks(wide)), 'a heading of spaces').toBeLessThan(CEILING_MS);
  });

  it('splits a caption where it did before, on every arrangement of short lines', () => {
    // The former rule, on inputs too short for its cost to show.
    const former = (caption: string) => caption.split(/\n\s*---\s*\n/).map(p => p.trim()).filter(Boolean);
    const lines = ['', ' ', 'one', '---', ' --- ', '----', 'two ---'];
    const walk = (rest: number, taken: string[]): void => {
      if (taken.length) {
        const caption = taken.join('\n');
        expect(splitThread(caption, {}), JSON.stringify(caption)).toEqual(former(caption));
      }
      if (rest) for (const l of lines) walk(rest - 1, [...taken, l]);
    };
    walk(5, []);
  });

  it('keeps the parts the caller gave and the blocks an article is made of', () => {
    expect(splitThread('ignored', { parts: ['one', ' two ', '', 3] })).toEqual(['one', 'two']);
    expect(toDraftBlocks('# Title\n\n## Part\r\ntext  \n- a\n* b\n1. c\n2) d\n#tag\n-dash')).toEqual([
      { text: 'Title', type: 'header-one' }, { text: 'Part', type: 'header-two' }, { text: 'text', type: 'unstyled' },
      { text: 'a', type: 'unordered-list-item' }, { text: 'b', type: 'unordered-list-item' },
      { text: 'c', type: 'ordered-list-item' }, { text: 'd', type: 'ordered-list-item' },
      { text: '#tag', type: 'unstyled' }, { text: '-dash', type: 'unstyled' },
    ]);
  });
});

describe('an outside answer without an end', () => {
  /** The limit is four megabytes; one more may be on its way when the reader stops. */
  const MOST = 5;
  let node: ConnectionNode;
  let up: Upstream;
  beforeEach(() => { node = connectionNode(); up = installUpstream(); });
  afterEach(() => { up.restore(); });

  /** Answer the calls `when` picks with 64 MB and everything else with `first`; say how much was read. */
  function endless(when: (c: UpstreamCall) => boolean, first: Response | null = null, status = 200): () => number {
    const body = endlessBody(64, status);
    up.answer = (c) => (when(c) ? body.response : first ?? jsonAnswer({}));
    return body.taken;
  }

  const publish = async (provider: string, over: Record<string, unknown> = {}, file: { bytes: Buffer; mimeType: string; name: string } | null = null) => {
    const connection = await node.connect({ provider, ...over });
    return publishToProvider({
      provider: findProvider(node.providers, provider)!, connection, caption: 'hello', params: {}, file,
      credential: { shape: 'oauth2', accessToken: 'at', extra: { pds: 'https://bsky.social', did: 'did:plc:alice' } },
    });
  };

  it.each([
    ['Mastodon', 'mastodon', { instance: 'https://mastodon.social' }],
    ['Bluesky', 'bluesky', { externalId: 'did:plc:alice' }],
    ['X', 'x', {}],
  ])('is read up to the limit when a post is made at %s', async (_label, provider, over) => {
    const taken = endless(() => true);
    const out = await publish(provider, over);
    expect(up.calls.length).toBeGreaterThan(0);
    expect(out.ok).toBe(false);
    expect(taken()).toBeGreaterThan(0);
    expect(taken()).toBeLessThanOrEqual(MOST);
  });

  it('is read up to the limit when the provider refuses a post', async () => {
    const taken = endless(() => true, null, 403);
    expect(await publish('x')).toMatchObject({ ok: false, permanent: true });
    expect(taken()).toBeGreaterThan(0);
    expect(taken()).toBeLessThanOrEqual(MOST);
  });

  it('is read up to the limit when LinkedIn starts an image upload', async () => {
    const taken = endless(() => true);
    const out = await publish('linkedin', { externalId: 'li-1' }, { bytes: Buffer.from('png'), mimeType: 'image/png', name: 'a.png' });
    expect(out.ok).toBe(false);
    expect(taken()).toBeGreaterThan(0);
    expect(taken()).toBeLessThanOrEqual(MOST);
  });

  it.each([
    ['Mastodon', 'mastodon', { instance: 'https://mastodon.social' }, 'https://mastodon.social/@alice/1130001'],
    ['YouTube', 'youtube', {}, 'https://youtu.be/abcdefghijk'],
    ['X', 'x', {}, 'https://x.com/alice/status/1900000000000000001'],
  ])('is read up to the limit when the numbers of a post are asked at %s', async (_label, provider, over, externalRef) => {
    const taken = endless(() => true);
    const connection = await node.connect({ provider, ...over });
    const out = await readMetrics({
      provider: findProvider(node.providers, provider)!, connection, credential: { shape: 'oauth2', accessToken: 'at' }, externalRef,
    });
    expect(out.ok).toBe(false);
    expect(taken()).toBeGreaterThan(0);
    expect(taken()).toBeLessThanOrEqual(MOST);
  });

  it('is read up to the limit when an account is attached', async () => {
    const taken = endless(() => true);
    expect(await mintSession('bluesky', { identifier: 'alice.example', password: 'app-pass' }, '')).toHaveProperty('error');
    expect(taken()).toBeGreaterThan(0);
    expect(taken()).toBeLessThanOrEqual(MOST);
  });

  it('is read up to the limit when a token is renewed', async () => {
    const taken = endless(() => true);
    const conn = await node.connect({ provider: 'x', expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await ensureFreshCredential(node.ctx, conn.id)).toMatchObject({ ok: false, code: 'REFRESH_FAILED' });
    expect(taken()).toBeGreaterThan(0);
    expect(taken()).toBeLessThanOrEqual(MOST);
  });

  it('is read up to the limit when a mailbox refuses a message', async () => {
    const taken = endless(() => true, null, 400);
    const conn = await node.connect({ provider: 'google-mail-send' });
    expect(await sendThroughMailbox(node.ctx,
      { connectionId: conn.id, provider: 'google-mail-send', fromAddress: 'alice@example.com', accountAddress: 'alice@example.com' },
      { to: 'bob@example.com', subject: 's', html: '<p>h</p>', text: 'h' })).toEqual({ ok: false, error: 'MAILBOX_HTTP_400' });
    expect(taken()).toBeGreaterThan(0);
    expect(taken()).toBeLessThanOrEqual(MOST);
  });

  it('and an ordinary answer is read whole', async () => {
    up.answer = () => jsonAnswer({ data: { id: '1900000000000000001', text: 'hello' } }, 201);
    expect(await publish('x')).toEqual({ ok: true, externalRef: 'https://x.com/alice/status/1900000000000000001' });
  });
});
