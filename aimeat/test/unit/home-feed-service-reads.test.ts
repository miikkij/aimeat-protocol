/**
 * @file test/unit/home-feed-service-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home page's sentence for a service_read_entries row (public/views/home/feed.js), in
 *   every shipped language: the service, its agent, and the entry or the count, with no unfilled word
 *   (security review, item 49.5).
 * @usage pnpm exec vitest run test/unit/home-feed-service-reads.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 49.5).
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

type Tree = Record<string, unknown>;
const LOCALES = Object.fromEntries(['en', 'fi', 'es'].map(tag =>
  [tag, JSON.parse(readFileSync(fileURLToPath(new URL(`../../locales/${tag}.json`, import.meta.url)), 'utf8')) as Tree]));
let lang = 'en';
const textOf = (key: string): string => {
  const tree = LOCALES[lang]!;
  const found = tree[key] ?? key.split('.').reduce<unknown>((at, part) => (at as Tree | undefined)?.[part], tree);
  return typeof found === 'string' ? found : key;
};

vi.mock('/js/i18n.js', () => ({
  t: textOf, tOr: (k: string, f: string) => (textOf(k) === k ? f : textOf(k)), tn: textOf, tEn: (k: string) => k,
  getLocale: () => lang, onLocaleChange: () => () => {}, localText: (v: unknown) => v,
}));
vi.mock('/js/services/auth.js', () => ({ getSession: () => ({ jwt: 'owner-token' }) }));

// @ts-expect-error a browser module under public/ with no declaration file
const { line, kindCategory } = await import('../../public/views/home/feed.js');

const say = (data: Record<string, string>): string =>
  line({ kind: 'service_read_entries', data: { service: 'desk-helper', service_name: 'Desk Helper', name: 'desk-helper', ...data } });

describe('a service\'s reads on the home page', () => {
  it.each(['en', 'fi', 'es'])('%s: each of the four sentences has its facts and no unfilled word', (tag) => {
    lang = tag;
    const one = say({ key: 'notes.$&salary', count: '1', times: '1' });
    const oneAgain = say({ key: 'notes.salary', count: '1', times: '39' });
    const many = say({ keys: 'a, b, c', count: '12', times: '1' });
    const manyAgain = say({ keys: 'a, b, c', count: '280', times: '77' });
    expect(one).toContain('notes.$&salary');
    expect(oneAgain).toContain('39');
    expect(many).toContain('12');
    expect(many).toContain('a, b, c');
    expect(manyAgain).toContain('280');
    expect(manyAgain).toContain('77');
    expect(new Set([one, oneAgain, many, manyAgain]).size).toBe(4);
    for (const s of [one, oneAgain, many, manyAgain]) {
      expect(s).toContain('Desk Helper');
      expect(s).toContain('desk-helper');
      expect(s).not.toMatch(/[{}]|serviceRead/);
    }
  });

  it('stands among the access events', () => {
    expect(kindCategory('service_read_entries')).toBe('access');
  });
});
