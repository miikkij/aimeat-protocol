/**
 * @file test/unit/atelier-2-visits-key-clash.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The overview of an Atelier 2 app writes the time of the person's last visit to a memory key
 *   that no kind can have (sdk-libs/atelier-2/activity.js), so the records of a kind named `visits` keep the store
 *   the model gave them. Two projects opened at once keep both times.
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const window: any;

let restore: () => void;
/** The person's memory as the node keeps it: a write replaces the value and the visibility it names. */
let memory: Record<string, { value: any; visibility: string }>;
const pause = () => new Promise((r) => setTimeout(r, 5));

beforeAll(() => { restore = installGlobals({ motion: 'less' }); });
afterAll(() => restore());
beforeEach(() => {
  vi.resetModules();
  memory = {};
  window.AIMEAT = { auth: { getSession: () => ({ owner: 'bob', ghii: 'bob@n' }), getLang: () => 'en' }, data: {
    get: async (key: string) => { await pause(); return structuredClone(memory[key]?.value ?? null); },
    set: async (key: string, value: any, o: any) => { await pause(); memory[key] = { value: structuredClone(value), visibility: o?.visibility ?? 'private' }; },
    // The node merges into what is stored at that moment (PATCH /v1/memory/:key).
    patch: async (key: string, value: any, o: any) => { await pause(); memory[key] = { value: { ...memory[key]?.value, ...structuredClone(value) }, visibility: o?.visibility ?? 'private' }; },
  } };
});
const load = (): Promise<any> => import('../../src/static/sdk-libs/atelier-2/' + 'activity.js');

describe('the record of the last visit', () => {
  it('does not take the records of a public kind named visits from everybody else', async () => {
    memory['bird-log.visits'] = { value: { items: { v1: { what: 'A crane' } } }, visibility: 'public' };
    await (await load()).lastVisit('bird-log', 'app');
    expect(memory['bird-log.visits']).toEqual({ value: { items: { v1: { what: 'A crane' } } }, visibility: 'public' });
  });

  it('keeps the visits of two projects that are opened one right after the other', async () => {
    const { lastVisit } = await load();
    await Promise.all([lastVisit('team-desk', 'ws-1'), lastVisit('team-desk', 'ws-2')]);
    expect(Object.keys(memory['team-desk.__visits']!.value).sort()).toEqual(['ws-1', 'ws-2']);
  });
});
