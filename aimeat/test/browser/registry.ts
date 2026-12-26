/**
 * @file test/browser/registry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tabs of Settings & Controls and of the admin pages, read from the registries the two
 *   views draw them from: TABS in public/views/profile.js and NAV_GROUPS in public/views/admin.js. A new
 *   tab is in the browser sweep without an edit here, and a removed one is out of it.
 *
 *   The registries are module constants that no view exports, so they are read from the source text. Every
 *   entry carries one component (`load:` or `component:`); when the number of entries read is not the
 *   number of components, the shape of the registry has changed and the reading throws, so no tab is left
 *   out in silence.
 * @structure Tab · registeredTabs() · sectionOwners()
 * @usage
 *   const tabs = registeredTabs('admin');          // [{ id: 'overview', name: 'Overview', ... }]
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type View = 'profile' | 'admin';
/** `operatorOnly`: a Settings page whose menu item only an operator has. Every admin page is one. */
export interface Tab { id: string; name: string; operatorOnly: boolean }

const read = (path: string): string => readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8');

/** The source text from `start` to the first `end` after it, without its line comments. */
function between(file: string, start: string, end: string): string {
    const source = read(file);
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`${file} has no "${start.trim()}": the browser paths read their tabs from it.`);
    return source.slice(from + start.length, to).replace(/^\s*\/\/.*$/gm, '');
}

const EN: unknown = JSON.parse(read('locales/en.json'));

/** The English words of a locale key, which is stored whole or as nested objects. */
function english(key: string): string {
    const whole = (EN as Record<string, unknown>)[key];
    const words = whole ?? key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], EN);
    if (typeof words !== 'string') throw new Error(`locales/en.json has no text for ${key}.`);
    return words;
}

/** Every tab a view registers, in the registry's order. */
export function registeredTabs(view: View): Tab[] {
    const [file, start, component] = view === 'profile'
        ? ['public/views/profile.js', 'const TABS = [', /\bload:/g] as const
        : ['public/views/admin.js', 'const NAV_GROUPS = [', /\bcomponent:/g] as const;
    const list = between(file, start, '\n];');
    const entries = [...list.matchAll(/\{ id: '([^']+)',\s*key: '([^']+)'/g)];
    const components = list.match(component)?.length ?? 0;
    if (entries.length === 0 || entries.length !== components) {
        throw new Error(`${file}: ${entries.length} tabs read, ${components} registered. The registry changed its shape; correct registeredTabs().`);
    }
    const infra = between('public/views/profile/landing-page.cards.js', 'export const INFRA_TAB_IDS = new Set([', '])');
    return entries.map(([, id, key]) => ({ id, name: english(key), operatorOnly: view === 'admin' || infra.includes(`'${id}'`) }));
}

interface Place { id: string; sections?: { id: string }[] }

/** Which tab each section belongs to, from the index the menu search reads: section id → tab id. */
export function sectionOwners(view: View): Record<string, string> {
    const index = JSON.parse(read('public/data/places.json')) as Record<string, { groups: { items: Place[] }[] }>;
    const places = index[view === 'profile' ? 'settings' : 'admin'].groups.flatMap(g => g.items);
    return Object.fromEntries(places.flatMap(p => (p.sections ?? []).map(s => [s.id, p.id])));
}
