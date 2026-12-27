/**
 * @file home-account.test.ts
 * @description What a home account may do in the person's account, and when the permission ends
 *   (services/home-link-record/account-rights.ts, account-contract.ts, store.ts). Two real nodes prove the flow
 *   in test/e2e-home-account.ts; here are the rules that need a clock or every tool.
 * @structure rights · the words of a call · the signed request · 90 days · no money
 * @usage pnpm exec vitest run test/unit/home-account.test.ts
 * @version-history
 *   2026-12-24 — Initial.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_RIGHTS, homeAccountInput, homeAccountWords, rightOf, wordsOfCall } from '../../src/services/home-link-record/account-rights.js';
import { HOME_ACCOUNT_IDLE_DAYS, accountRequestText, decodeAccountRequest, encodeAccountRequest } from '../../src/services/home-link-record/account-contract.js';
import { accessView, liveAccess, type HomeAccess } from '../../src/services/home-link-record/store.js';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../src/tool-catalog/definitions.js';
import { memberMoneyRefusal, withMemberMoney } from '../../src/services/federation/member-act/money.js';

const NONE = { write: false, notes: false, messages: false };
const ALL = { write: true, notes: true, messages: true };

describe('the rights of a home account', () => {
  it('starts with writing, notes and messages on, and the approval page ticks the same', () => {
    expect(DEFAULT_RIGHTS).toEqual({ write: true, notes: true, messages: true });
    const page = readFileSync(new URL('../../public/home-account.html', import.meta.url), 'utf8');
    const ticked = Object.fromEntries([...page.matchAll(/choice\('(\w+)', (true|false)\)/g)].map(m => [m[1], m[2] === 'true']));
    expect(ticked).toEqual(DEFAULT_RIGHTS);
  });

  it.each(['aimeat_exchange_accept', 'aimeat_organism_leave', 'aimeat_organism_delete', 'aimeat_memory_write', 'aimeat_memory_delete',
    'aimeat_agents_list', 'aimeat_agent_propose', 'aimeat_workspace_object_delete', 'aimeat_dm_delete_as_owner', 'aimeat_account_export',
    'aimeat_admin_config_set', 'aimeat_board_members', 'aimeat_wallet_balance', 'aimeat_checkout_complete', 'no_such_tool'])('%s is under no right', (tool) => {
    expect(rightOf(tool)).toBeNull();
  });

  it('puts only tools that change nothing under reading and notes', () => {
    const under = CLI_FALLBACK_TOOL_DEFINITIONS.filter(d => ['read', 'notes'].includes(rightOf(d.name) ?? ''));
    expect(under.length).toBeGreaterThan(20);
    expect(under.filter(d => d.annotations?.readOnlyHint !== true).map(d => d.name)).toEqual([]);
    expect(CLI_FALLBACK_TOOL_DEFINITIONS.filter(d => rightOf(d.name) && d.annotations?.destructiveHint === true).map(d => d.name)).toEqual([]);
  });

  it('gives no word of a right that is off, and none the caller lacks at home', () => {
    const none = homeAccountWords(NONE, ['*']);
    expect(none).toEqual(['memory:read', 'organism:read']);
    expect(homeAccountWords(ALL, ['*'])).toContain('messages:send-as-owner');
    expect(homeAccountWords(ALL, ['organism:read'])).toEqual(['organism:read']);
    expect(homeAccountWords(ALL, [])).toEqual([]);
  });

  it('never gives a word of payments, agents, deletion or the operator', () => {
    const words = homeAccountWords(ALL, ['*', 'operator:admin']);
    expect(words.filter(w => /^(operator|agent|agents|wallet|commerce|account|consent|tunnel)[:.]|delete|\*/.test(w))).toEqual([]);
  });

  it('searches without the word for the notes when that right is off', () => {
    expect(wordsOfCall('aimeat_discover', NONE, ['memory:read', 'organism:read'])).toEqual(['organism:read']);
    expect(wordsOfCall('aimeat_discover', ALL, ['memory:read', 'organism:read'])).toContain('memory:read');
  });

  it('reads the person\'s own note, whatever the caller wrote', () => {
    expect(homeAccountInput('aimeat_memory_read', { key: 'a', owner_scope: false })).toEqual({ key: 'a', owner_scope: true });
    expect(homeAccountInput('aimeat_workspace_read', { ws: 'w' })).toEqual({ ws: 'w' });
  });
});

describe('the signed request', () => {
  const r = { to: 'aimeat-online', node_id: 'aimeat-home', ghii: 'alice@aimeat-home', created_at: '2026-01-01T00:00:00.000Z', at: '2026-12-24T10:00:00.000Z', signature: 'sig' };
  it('reads back what it wrote, and signs every field but the signature', () => {
    expect(decodeAccountRequest(encodeAccountRequest(r))).toEqual(r);
    for (const f of ['to', 'node_id', 'ghii', 'created_at', 'at'] as const) {
      expect(accountRequestText({ ...r, [f]: 'other' })).not.toBe(accountRequestText(r));
    }
  });
  it.each(['', 'not base64!', Buffer.from('{}').toString('base64url'), Buffer.from('["a","b"]').toString('base64url'),
    Buffer.from('["a","b","c","d","e",6]').toString('base64url'), 'A'.repeat(2001)])('refuses %#', (text) => {
    expect(decodeAccountRequest(text)).toBeNull();
  });
});

describe('90 days without use', () => {
  const day = 86_400_000;
  const allowed = Date.parse('2026-01-01T00:00:00.000Z');
  const access: HomeAccess = { ghii: 'alice@h', created_at: 'x', rights: DEFAULT_RIGHTS, allowed_at: new Date(allowed).toISOString() };
  it('ends it, counted from the last use', () => {
    expect(HOME_ACCOUNT_IDLE_DAYS).toBe(90);
    expect(liveAccess({ access }, allowed + 90 * day - 1)).toEqual(access);
    expect(liveAccess({ access }, allowed + 90 * day)).toBeNull();
    const used = { ...access, used_at: new Date(allowed + 80 * day).toISOString() };
    expect(liveAccess({ access: used }, allowed + 169 * day)).toEqual(used);
    expect(liveAccess({ access: used }, allowed + 170 * day)).toBeNull();
  });
  it('is not shown after it ended', () => {
    expect(accessView({ access })).toBeNull();
    expect(accessView({})).toBeFalsy();
  });
});

describe('money', () => {
  it('a home computer\'s call pays nothing, and a free use passes', async () => {
    const a = { relayGaii: 'r#alice@o', home: 'h', requestId: '1', room: null };
    await withMemberMoney({ ...a, noMoney: true }, async () => {
      expect(memberMoneyRefusal(a.relayGaii, 1, 'EUR')).toBe('home_computer_no_money');
      expect(memberMoneyRefusal(a.relayGaii, 0, 'EUR')).toBeNull();
    });
    await withMemberMoney(a, async () => { expect(memberMoneyRefusal(a.relayGaii, 1, 'EUR')).toBeNull(); });
  });
});
