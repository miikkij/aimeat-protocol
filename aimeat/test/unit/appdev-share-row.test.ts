/**
 * @file test/unit/appdev-share-row.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The share action on a row of the AppDev page (public/views/profile/appdev/rows.js
 *   learnedRow). The node does not share an entry about one app, so the row of such an entry offers
 *   no share; one that is shared already keeps the action that makes it private. The words are read
 *   from the real locale file.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-share-row.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const EN = JSON.parse(readFileSync(fileURLToPath(new URL('../../locales/en.json', import.meta.url)), 'utf8')) as Record<string, string>;

vi.mock('/js/i18n.js', () => ({
  t: (k: string) => EN[k] ?? k, tOr: (_k: string, f: string) => f, tn: (k: string) => k, tEn: (k: string) => k,
  getLocale: () => 'en', onLocaleChange: () => () => {}, localText: (v: unknown) => v,
}));
vi.mock('/js/services/auth.js', () => ({ getSession: () => null, getNodeUrl: () => '' }));

// @ts-expect-error a browser module under public/ with no declaration file
const { learnedRow } = await import('../../public/views/profile/appdev/rows.js');

type VNode = { props?: Record<string, unknown> & { children?: unknown } };
const nodesOf = (v: unknown): VNode[] => Array.isArray(v) ? v.flatMap(nodesOf)
  : v && typeof v === 'object' ? [v as VNode, ...nodesOf((v as VNode).props?.children)] : [];
const wordsOf = (v: unknown): string => Array.isArray(v) ? v.map(wordsOf).join('')
  : v && typeof v === 'object' ? wordsOf((v as VNode).props?.children) : v == null || typeof v === 'boolean' ? '' : String(v);

const SHARE = EN['appdevpage.shareAll']!;
const PRIVATE = EN['appdevpage.makePrivate']!;

/** The actions of a row, by their words. */
function actions(over: Record<string, unknown>): string[] {
  const ctx = { expanded: null, busy: null, toggleRow() {}, toggleShare() {}, toggleOutdated() {}, removeLearned() {} };
  const entry = {
    key: 'packages/appdev-pitfalls/data/zebra', source: 'own', shared: false, title: 'A trap', symptom: 's', resolution: 'r', model: 'm',
    category: 'data', slug: 'zebra', applies_to: ['app'], severity: 'warn', status: 'active', updated: '2026-01-02T00:00:00.000Z', ...over,
  };
  return nodesOf(learnedRow(ctx, entry)).filter(n => typeof n.props?.onClick === 'function').map(n => wordsOf(n.props!.children));
}

describe('the share action of a filed pitfall', () => {
  it('is there for an entry about no app, and turns into the way back once shared', () => {
    expect(SHARE).toBeTruthy();
    expect(actions({})).toContain(SHARE);
    expect(actions({ shared: true })).toContain(PRIVATE);
    expect(actions({ shared: true })).not.toContain(SHARE);
  });

  it('is not there for an entry that names an app, and every other action stays', () => {
    const plain = actions({});
    expect(actions({ names_app: true })).toEqual(plain.filter(word => word !== SHARE));
    expect(actions({ names_app: true, status: 'outdated' })).toEqual(actions({ status: 'outdated' }).filter(word => word !== SHARE));
  });

  it('that is shared already can still be made private', () => {
    expect(actions({ names_app: true, shared: true })).toContain(PRIVATE);
  });

  it('is never there for another owner\'s entry', () => {
    const words = actions({ source: 'shared', shared: true, owner: 'bob@test-node' });
    expect(words).not.toContain(SHARE);
    expect(words).not.toContain(PRIVATE);
  });
});
