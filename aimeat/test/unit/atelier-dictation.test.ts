/**
 * @file test/unit/atelier-dictation.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Speaking into a form's text field: the words land after what the field holds, typing
 *   meanwhile stays, one field listens at a time, the microphone closes with the field, a refusal of
 *   the browser is told, and a page without speech input has no button.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
let restore: () => void;
let form: any;
let speech: any;
const NativeEvent = (globalThis as any).Event;

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const part = (root: any, name: string) => all(root).filter((n) => n.attrs && n.attrs['data-ak-part'] === name);
const press = (n: any) => n.dispatchEvent({ type: 'click', bubbles: true, preventDefault() {} });
const fakeSpeech = (stt = true) => {
  const on: Record<string, ((e: any) => void)[]> = {};
  return {
    supported: { stt, tts: true }, listening: false,
    on: (e: string, fn: any) => { (on[e] ||= []).push(fn); },
    say: (e: string, v: any) => (on[e] || []).forEach((fn) => fn(v)),
    listen: vi.fn(() => new Promise(() => {})), stopListening: vi.fn(),
  };
};
const draw = (fields: any[]) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return form({ target: host, fields, onSubmit: async () => {} });
};
const NOTES = { name: 'notes', label: 'Notes', type: 'textarea', dictate: true };

beforeEach(async () => {
  restore = installGlobals();
  vi.resetModules();
  vi.useFakeTimers();
  speech = fakeSpeech();
  (globalThis as any).Event = class { type: string; bubbles: boolean; constructor(t: string, init?: any) { this.type = t; this.bubbles = !!(init && init.bubbles); } };
  (globalThis as any).AIMEAT = { speech };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ form } = await import('../../src/static/sdk-libs/atelier/form.js'));
});
afterEach(() => { vi.useRealTimers(); (globalThis as any).Event = NativeEvent; delete (globalThis as any).AIMEAT; restore(); });

describe('dictation in a form', () => {
  it('writes what is said after what the field holds, and keeps what is typed meanwhile', () => {
    const f = draw([{ ...NOTES, value: 'Called.' }]);
    const [button] = part(f.el, 'dictate');
    press(button);
    expect(speech.listen).toHaveBeenCalledWith(expect.objectContaining({ continuous: true }));
    expect(button.attrs['aria-pressed']).toBe('true');
    speech.say('result', { text: 'they want', final: false });
    speech.say('result', { text: 'they want a quote', final: true });
    expect(f.values().notes).toBe('Called. they want a quote');
    const [input] = part(f.el, 'input');
    input.value += ', soon.';
    speech.say('result', { text: 'Bye', final: true });
    expect(f.values().notes).toBe('Called. they want a quote, soon. Bye');
    press(button);
    expect(speech.stopListening).toHaveBeenCalledTimes(1);
    expect(button.attrs['aria-pressed']).toBe('false');
  });
  it('takes the last words that arrive after the stop, and none of somebody else\'s listening', () => {
    const f = draw([NOTES]);
    const [button] = part(f.el, 'dictate');
    press(button); press(button);
    speech.say('result', { text: 'last words', final: true });
    expect(f.values().notes).toBe('last words');
    speech.say('result', { text: 'open the menu', final: true });
    expect(f.values().notes).toBe('last words');
    press(button); press(button);
    speech.say('listening', {});
    speech.say('result', { text: 'open the menu', final: true });
    expect(f.values().notes).toBe('last words');
  });
  it('lets one field listen at a time', () => {
    const f = draw([NOTES, { ...NOTES, name: 'more', label: 'More' }]);
    const [a, b] = part(f.el, 'dictate');
    press(a); press(b);
    expect([a.attrs['aria-pressed'], b.attrs['aria-pressed']]).toEqual(['false', 'true']);
    speech.say('result', { text: 'here', final: true });
    expect(f.values()).toEqual({ notes: '', more: 'here' });
  });
  it('closes the microphone when the form goes', () => {
    const f = draw([NOTES]);
    press(part(f.el, 'dictate')[0]);
    f.destroy();
    expect(speech.stopListening).toHaveBeenCalledTimes(1);
  });
  it('says that the browser refused the microphone, and goes on after silence', () => {
    const f = draw([NOTES]);
    const [button] = part(f.el, 'dictate');
    press(button);
    speech.say('error', { error: 'no-speech' });
    expect(button.attrs['aria-pressed']).toBe('true');
    speech.say('error', { error: 'not-allowed' });
    expect(button.attrs['aria-pressed']).toBe('false');
    expect(part(f.el, 'dictation-note')[0].textContent).toMatch(/microphone/);
  });
  it('keeps to the field\'s longest length', () => {
    const f = draw([{ ...NOTES, maxLength: 8 }]);
    press(part(f.el, 'dictate')[0]);
    speech.say('result', { text: 'a very long sentence', final: true });
    expect(f.values().notes).toBe('a very l');
  });
  it('has no button without speech input or when the field does not ask for it', () => {
    speech.supported.stt = false;
    expect(part(draw([NOTES]).el, 'dictate')).toEqual([]);
    delete (globalThis as any).AIMEAT;
    expect(part(draw([NOTES]).el, 'dictate')).toEqual([]);
    (globalThis as any).AIMEAT = { speech: fakeSpeech() };
    expect(part(draw([{ ...NOTES, dictate: undefined }]).el, 'dictate')).toEqual([]);
  });
});
