/**
 * @file test/unit/home-feed-agent-acts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home page's sentence for an agent_acted_for_you row (public/views/home/feed.js), in
 *   every shipped language: every act the service can write (services/agent-record/act-feed.ts AgentActName)
 *   has its own sentence with the agent that did it and no unfilled word (security review, items E1.1
 *   to E1.7).
 * @usage pnpm exec vitest run test/unit/home-feed-agent-acts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, items E1.1 to E1.7).
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
type Tree = Record<string, unknown>;
const LOCALES = Object.fromEntries(['en', 'fi', 'es'].map(tag => [tag, JSON.parse(read(`locales/${tag}.json`)) as Tree]));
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

/** The acts the type names, read from its source, so an act added there without a sentence fails here. */
const ACTS = (/export type AgentActName =([\s\S]*?);/.exec(read('src/services/agent-record/act-feed.ts'))?.[1] ?? '')
  .match(/'[a-z_]+'/g)!.map(s => s.slice(1, -1));

const say = (act: string): string =>
  line({ kind: 'agent_acted_for_you', data: { act, by: 'desk-helper', name: 'report-writer', what: 'Week $& report' } });

describe('what an agent did in its owner\'s place, on the home page', () => {
  it.each(['en', 'fi', 'es'])('%s: every act has its own sentence, naming the agent, with no unfilled word', (tag) => {
    lang = tag;
    const sentences = ACTS.map(act => [act, say(act)] as const);
    expect(sentences.length).toBeGreaterThanOrEqual(14);
    for (const [act, s] of sentences) {
      expect(s, act).toContain('desk-helper');
      expect(s, act).not.toMatch(/[{}]|agentAct/);
    }
    expect(new Set(sentences.map(([, s]) => s)).size).toBe(ACTS.length);
  });

  it('fills a title as it is, and says nothing for an act the page does not know', () => {
    lang = 'en';
    expect(say('goal_approved')).toBe('desk-helper approved a proposed goal: Week $& report.');
    expect(say('toString')).toBe('');
  });

  it('stands among the access events', () => {
    expect(kindCategory('agent_acted_for_you')).toBe('access');
  });
});
