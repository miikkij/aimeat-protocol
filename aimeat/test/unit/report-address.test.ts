/**
 * @file report-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person types as the address of what they report (services/moderation/target.ts
 *   targetOfLink): an app at its address on the node, at its app origin and at a domain of its own is the
 *   same app, so an upheld report hides it whichever address was reported; text that is no web address is
 *   refused. FIRST FAIL: `abc` was read as an address of this node, and an own domain was only a link.
 * @usage cd aimeat && pnpm exec vitest run test/unit/report-address.test.ts
 * @version-history
 *   2026-12-27 — One thing has one id: the forms a post, a skill, a page and an account are written in.
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalTargetId, targetOfLink } from '../../src/services/moderation/target.js';
import { setServedDomainsForTest } from '../../src/services/app-domains-record/registry.js';

const config = { nodeId: 'node.example', baseUrl: 'https://node.example', appHost: 'apps.node.example', portfolioHost: undefined };
const storage = { getSubdomainSite: async (label: string) => (label === 'cal' ? { kind: 'app', target: 'alice/cal.html' } : null) } as unknown as Parameters<typeof targetOfLink>[0];
const read = (link: string) => targetOfLink(storage, config as unknown as Parameters<typeof targetOfLink>[1], link);

afterEach(() => { setServedDomainsForTest([]); });

describe('the id of what is reported', () => {
  const id = (type: string, text: string) => canonicalTargetId(type, text, { nodeId: 'node.example' });
  it('is one for one thing, whichever form it is written in', () => {
    for (const text of ['post-1', 'board-1::post-1', ' board-1::post-1 ']) expect(id('board_post', text), text).toBe('post-1');
    for (const text of ['alice/tide', 'alice::tide', 'alice@node.example/tide', 'alice@node.example::tide', 'claude#alice@node.example::tide']) {
      expect(id('skill', text), text).toBe('alice@node.example::tide');
      expect(id('data_package', text), text).toBe('alice@node.example::tide');
    }
    for (const text of ['alice', 'alice@node.example', 'claude#alice@node.example']) {
      expect(id('account', text), text).toBe('alice@node.example');
      expect(id('portfolio', text), text).toBe('alice@node.example');
    }
  });
  it('FAILURE: a person of another node never becomes the local one of the same name', () => {
    expect(id('account', 'alice@other.example')).toBe('alice@other.example');
    expect(id('skill', 'alice@other.example::tide')).toBe('alice@other.example::tide');
  });
});

describe('the address of what is reported', () => {
  it('names the app at each of its addresses', async () => {
    setServedDomainsForTest([{ domain: 'calendar.example.com', owner: 'alice', filename: 'cal.html', label: 'cal', primary: true, others: 'site' }]);
    for (const link of [
      'https://node.example/v1/apps/alice/cal.html', '/v1/apps/alice/cal.html', 'node.example/v1/apps/alice/cal.html?x=1',
      'https://cal.apps.node.example/page', 'cal.apps.node.example', 'https://calendar.example.com/pay', ' calendar.example.com ',
    ]) expect(await read(link), link).toEqual({ type: 'app', id: 'alice/cal.html' });
  });
  it('keeps an address it does not know as a link', async () => {
    expect(await read('https://elsewhere.example/x')).toEqual({ type: 'link', id: 'https://elsewhere.example/x' });
  });
  it('FAILURE: text that is no web address is no target', async () => {
    for (const link of ['abc', 'two words', 'javascript:alert(1)', 'mailto:a@b.example', '//']) expect(await read(link), link).toBeNull();
  });
});
