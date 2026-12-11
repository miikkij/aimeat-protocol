/**
 * @file test/unit/locale-parts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two parts of a locale file (src/server-bootstrap/locale-parts.ts): together they
 *   are the whole file, no key is in both, the signed-in surfaces' strings are in the later part, and
 *   the first part of the real English file is small enough to be worth waiting for alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/locale-parts.test.ts
 * @version-history
 *   2026-12-11 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import type { Request, Response } from 'express';
import { splitLocale, localePartsHandler, LATER_SEGMENTS } from '../../src/server-bootstrap/locale-parts.js';

const LOCALE_DIR = dirname(fileURLToPath(new URL('../../locales/en.json', import.meta.url)));
const EN_TEXT = readFileSync(`${LOCALE_DIR}/en.json`, 'utf8');

function call(path: string, part?: string) {
  const out: { status: number; headers: Record<string, string>; body?: string; next: boolean } = { status: 200, headers: {}, next: false };
  const req = { path, query: part ? { part } : {} } as unknown as Request;
  const res = {
    set(k: string, v: string) { out.headers[k.toLowerCase()] = v; return this; },
    type(v: string) { out.headers['content-type'] = v; return this; },
    send(b: string) { out.body = b; return this; },
  } as unknown as Response;
  localePartsHandler(LOCALE_DIR)(req, res, () => { out.next = true; });
  return out;
}

function flatten(o: Record<string, unknown>, p = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, v] of Object.entries(o)) {
    const key = p ? `${p}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v as Record<string, unknown>, key, out); else out[key] = v;
  }
  return out;
}

describe('splitLocale', () => {
  it('puts each key in one part by its first segment, nested or dotted, and keeps place names first', () => {
    const { first, rest } = splitLocale({
      nav: { home: 'Home' },
      'landing.title': 'Hello',
      admin: { tab: 'Admin', security: { title: 'Security', intro: 'Long text' } },
      'explain.scope.title': 'Scope',
      profile: { tabs: { fleet: 'Fleet' }, fleet: { empty: 'No agents' } },
    });
    expect(JSON.parse(first)).toEqual({ 'nav.home': 'Home', 'landing.title': 'Hello', 'admin.security.title': 'Security', 'profile.tabs.fleet': 'Fleet' });
    expect(JSON.parse(rest)).toEqual({ 'admin.tab': 'Admin', 'admin.security.intro': 'Long text', 'explain.scope.title': 'Scope', 'profile.fleet.empty': 'No agents' });
  });

  it('splits the real English file into two parts that are the whole file, with no key in both', () => {
    const file = JSON.parse(EN_TEXT) as Record<string, unknown>;
    const first = JSON.parse(splitLocale(file).first) as Record<string, unknown>;
    const rest = JSON.parse(splitLocale(file).rest) as Record<string, unknown>;
    expect(Object.keys(first).filter((k) => k in rest)).toEqual([]);
    expect({ ...first, ...rest }).toEqual(flatten(file));
    for (const k of Object.keys(rest)) expect(LATER_SEGMENTS.has(k.split('.')[0])).toBe(true);
  });

  it('leaves the public pages a first part of under a fifth of the file', () => {
    const { first } = splitLocale(JSON.parse(EN_TEXT) as Record<string, unknown>);
    expect(first.length).toBeLessThan(EN_TEXT.length / 5);
  });
});

describe('localePartsHandler', () => {
  it('answers ?part=first and ?part=rest with JSON, no-cache and an ETag per part', () => {
    const a = call('/en.json', 'first');
    const b = call('/en.json', 'rest');
    expect(a.next).toBe(false);
    expect(a.headers['cache-control']).toBe('no-cache');
    expect(a.headers['content-type']).toMatch(/json/);
    expect(a.headers.etag).not.toBe(b.headers.etag);
    expect(() => JSON.parse(a.body!)).not.toThrow();
    expect(() => JSON.parse(b.body!)).not.toThrow();
  });

  it('passes every other request to the static files: no part, another part, a name that is no locale', () => {
    expect(call('/en.json').next).toBe(true);
    expect(call('/en.json', 'all').next).toBe(true);
    expect(call('/../package.json', 'first').next).toBe(true);
    expect(call('/xx.json', 'first').next).toBe(true);
  });
});
