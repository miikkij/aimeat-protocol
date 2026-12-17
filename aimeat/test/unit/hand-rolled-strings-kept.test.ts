/**
 * @file test/unit/hand-rolled-strings-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the hand-rolled hint says about ordinary pages, before and after its string
 *   reader became one pass (secaudit 2026-12, portion 24, F-943ecf5717). A word inside a string is
 *   not a use, a call in code is, and an address rule still sees its string. Passes on the old code
 *   and the new.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hand-rolled-strings-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 24, F-943ecf5717).
 */
import { describe, expect, it } from 'vitest';
import { handRolledFindings } from '../../src/services/app/hand-rolled.js';

const page = (script: string, head = ''): string => `<!DOCTYPE html><html><head>${head}</head><body><script>${script}</script></body></html>`;
const message = (html: string): string => handRolledFindings(html).map(f => f.message).join('\n');

describe('the hand-rolled hint on ordinary pages (F-943ecf5717, use kept)', () => {
  it('a word in a string is not a use', () => {
    expect(handRolledFindings(page('el.textContent = "Uses AudioContext and speechSynthesis";'))).toEqual([]);
    expect(handRolledFindings(page("el.title = 'new MediaRecorder(stream)';"))).toEqual([]);
    expect(handRolledFindings(page('el.innerHTML = `<b>new Notification(</b>`;'))).toEqual([]);
  });

  it('a call in code is named, also after a closed string on the same line', () => {
    expect(message(page('const label = "audio"; const ctx = new AudioContext();'))).toContain('an audio graph through `AudioContext`');
    expect(message(page("s.replace(/'/g, ''); new AudioContext()"))).toContain('an audio graph through `AudioContext`');
    expect(message(page('const r = new MediaRecorder(stream);'))).toContain('recording through `MediaRecorder`');
  });

  it('an address rule sees the string it needs', () => {
    expect(message(page('fetch("/v1/memory/notes").then(r => r.json());'))).toContain('memory read or written with `fetch` to `/v1/memory`');
    expect(message(page("fetch('/v1/ai/complete', { method: 'POST' });"))).toContain('a model called with `fetch` to `/v1/ai/`');
  });

  it('loading the library silences the rule', () => {
    expect(handRolledFindings(page('new AudioContext();', '<script src="/v1/libs/aimeat-audio.js"></script>'))).toEqual([]);
  });

  it('an escaped quote inside a string keeps the string whole', () => {
    expect(handRolledFindings(page('const s = "say \\"new AudioContext()\\" here";'))).toEqual([]);
    expect(handRolledFindings(page("const s = 'it\\'s speechSynthesis';"))).toEqual([]);
  });

  it('three localStorage keys are named', () => {
    expect(message(page("localStorage.setItem('a', 1); localStorage.setItem('b', 2); localStorage.setItem('c', 3);")))
      .toContain('3 different keys kept in `localStorage`');
  });
});
