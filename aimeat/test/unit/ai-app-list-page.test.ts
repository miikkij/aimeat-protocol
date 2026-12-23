/**
 * @file test/unit/ai-app-list-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The form of the list of apps that may use the person's AI, on the AI models page
 *   (public/js/services/ai-app-usage.js): what it offers, what it saves, and what stays of the person's
 *   own changes when the list was saved elsewhere meanwhile.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-app-list-page.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 31, D3).
 */
import { describe, expect, it, vi } from 'vitest';
import { appAllowlistProblem } from '../../src/services/ai/app-limits.js';
import { appAllowlisted } from '../../src/services/ai/app-id.js';

vi.mock('/js/i18n.js', () => ({ t: (k: string) => k }));
vi.mock('/js/refusal-words.js', () => ({ refusalCode: () => '' }));

interface Draft { only: boolean; names: string[] }
// @ts-expect-error a browser module under public/ with no declaration file
const page = await import('../../public/js/services/ai-app-usage.js') as {
  appListDraftOf(s: unknown): Draft; appListValue(d: Draft): string[] | null; appNameOf(n: unknown): string;
  appListNames(d: Draft, stored: Draft, used: string[]): string[]; appListAfter(d: Draft, was: unknown, now: unknown): Draft;
};
const ALL: Draft = { only: false, names: [] };

describe('the form of the app list', () => {
  it('reads no list as every app, and an empty list as no app', () => {
    expect(page.appListDraftOf({ app_allowlist: null })).toEqual(ALL);
    expect(page.appListDraftOf({ app_allowlist: [] })).toEqual({ only: true, names: [] });
    expect(page.appListValue(ALL)).toBeNull();
    expect(page.appListValue({ only: true, names: [] })).toEqual([]);
  });

  it('offers what used the AI and what is on the list, one row per app, and always the chat', () => {
    const stored = { only: true, names: ['maps.html'] };
    expect(page.appListNames(stored, stored, ['notes', 'maps', '_other', '_unknown', 'inbox'])).toEqual(['inbox', 'llm-proxy', 'maps.html', 'notes']);
    // A row the person clears stays on the form.
    expect(page.appListNames({ only: true, names: [] }, stored, [])).toEqual(['llm-proxy', 'maps.html']);
  });

  it('a typed name is the one the node counts, and the node takes the list it saves', () => {
    expect(page.appNameOf('  notes.html ')).toBe('notes');
    const saved = page.appListValue({ only: true, names: ['maps', page.appNameOf('bob/notes.html')] });
    expect(appAllowlistProblem(saved)).toBeNull();
    expect(appAllowlisted(saved!, 'bob/notes.html', 'alice@node.test')).toBe(true);
    expect(appAllowlisted(saved!, 'mail', 'alice@node.test')).toBe(false);
  });

  it('keeps both sides\' changes when the list was saved elsewhere meanwhile', () => {
    const was = { app_allowlist: ['notes', 'maps'] };
    // The person removed maps and added mail; meanwhile their agent added drum.
    const typed = { only: true, names: ['notes', 'mail'] };
    expect(page.appListAfter(typed, was, { app_allowlist: ['notes', 'maps', 'drum'] })).toEqual({ only: true, names: ['notes', 'drum', 'mail'] });
    expect(page.appListAfter(typed, was, was)).toEqual({ only: true, names: ['notes', 'mail'] });
  });

  it('follows a list removed elsewhere, unless the person chose it here', () => {
    expect(page.appListAfter({ only: true, names: ['notes'] }, { app_allowlist: ['notes'] }, { app_allowlist: null }).only).toBe(false);
    expect(page.appListAfter({ only: true, names: ['notes'] }, { app_allowlist: null }, { app_allowlist: null })).toEqual({ only: true, names: ['notes'] });
  });
});
