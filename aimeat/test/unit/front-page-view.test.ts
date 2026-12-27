/**
 * @file test/unit/front-page-view.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which front page a reader sees: the decision (public/views/landing-focus-choice.js),
 *   the operator's setting that feeds it (config/home-view.ts, the config schema row) and that the
 *   page's boot values carry it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/front-page-view.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, afterEach } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { frontPageView } from '../../public/views/landing-focus-choice.js';
import { homeViewDefaults } from '../../src/config/home-view.js';
import { FEATURE_CONFIG_FIELDS } from '../../src/services/config/internal/schema-features.js';

describe('the front page a visitor sees', () => {
  const visitor = { signedIn: false, ownView: 'classic' };
  it('is the operator\'s choice, and needs no layout answer', () => {
    expect(frontPageView({ ...visitor, setting: 'classic' })).toBe('classic');
    expect(frontPageView({ ...visitor, setting: 'focus' })).toBe('focus');
  });
  it('stays the operator\'s own layout until they choose the new one', () => {
    expect(frontPageView({ ...visitor, setting: 'classic', source: 'stored' })).toBe('classic');
    expect(frontPageView({ ...visitor, setting: 'focus', source: 'stored' })).toBe('focus');
  });
  it('does not follow a view remembered in the browser', () => {
    expect(frontPageView({ signedIn: false, ownView: 'focus', setting: 'classic', source: 'default' })).toBe('classic');
  });
});

describe('the front page a signed-in person sees', () => {
  it('is their own view, whatever visitors see', () => {
    expect(frontPageView({ signedIn: true, ownView: 'classic', setting: 'focus' })).toBe('classic');
    expect(frontPageView({ signedIn: true, ownView: 'focus', setting: 'focus' })).toBe('focus');
    expect(frontPageView({ signedIn: true, ownView: 'focus', setting: 'classic', source: 'default' })).toBe('focus');
  });
  it('waits for the layout only when a saved one would win', () => {
    expect(frontPageView({ signedIn: true, ownView: 'focus', setting: 'classic' })).toBe('wait');
    expect(frontPageView({ signedIn: true, ownView: 'focus', setting: 'classic', source: 'stored' })).toBe('classic');
  });
  it('is the new page when the layout could not be read', () => {
    expect(frontPageView({ signedIn: true, ownView: 'focus', setting: 'classic', source: null })).toBe('focus');
  });
});

describe('a node the store sold', () => {
  it('keeps its owner\'s page for everybody', () => {
    expect(frontPageView({ signedIn: false, setting: 'focus', customerNode: true })).toBe('classic');
    expect(frontPageView({ signedIn: true, ownView: 'focus', setting: 'focus', customerNode: true })).toBe('classic');
  });
});

describe('site.front_page_view', () => {
  const before = process.env.AIMEAT_FRONT_PAGE_VIEW;
  afterEach(() => {
    if (before === undefined) delete process.env.AIMEAT_FRONT_PAGE_VIEW;
    else process.env.AIMEAT_FRONT_PAGE_VIEW = before;
  });
  it('is the first front page unless the environment names the new one', () => {
    delete process.env.AIMEAT_FRONT_PAGE_VIEW;
    expect(homeViewDefaults().frontPageView).toBe('classic');
    process.env.AIMEAT_FRONT_PAGE_VIEW = 'focus';
    expect(homeViewDefaults().frontPageView).toBe('focus');
    process.env.AIMEAT_FRONT_PAGE_VIEW = 'wide';
    expect(homeViewDefaults().frontPageView).toBe('classic');
  });
  it('changes while the node runs and takes the two values only', () => {
    const row = FEATURE_CONFIG_FIELDS.find((f) => f.dotPath === 'site.front_page_view');
    expect(row?.envVar).toBe('AIMEAT_FRONT_PAGE_VIEW');
    expect(row?.immutable).toBe(false);
    expect(row?.applies).toBeUndefined();
    expect(row?.validate?.('focus')).toBe(true);
    expect(row?.validate?.('classic')).toBe(true);
    expect(row?.validate?.('wide')).toBe(false);
  });
});
