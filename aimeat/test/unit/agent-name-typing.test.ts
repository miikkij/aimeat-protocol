/**
 * @file test/unit/agent-name-typing.test.ts
 * @description The agent name field's correction while a person types (public/js/agent-name.js):
 *   "Credential Manager" becomes "credential-manager", characters a name cannot hold are dropped and
 *   reported, and the name that is sent passes the server's own rule (validateAgentName).
 * @usage pnpm exec vitest run test/unit/agent-name-typing.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-21 — The browser module is imported under @ts-expect-error, as the other tests of
 *     public/ modules do, and the field stand-in is passed as is: the test tree has no DOM types
 *     (check:test-types).
 *   v1.0.0 — 2026-12-21 — Initial (wish-agentin-nimikentt-korjaa-nimen-kirjoittaessa).
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { typedAgentName, finishedAgentName, isAgentName, correctAgentNameField, AGENT_NAME_MAX } from '../../public/js/agent-name.js';
import { validateAgentName } from '../../src/utils/gaii.js';

/** A stand-in for an <input>: value and caret only. */
function field(value: string, caret = value.length) {
  return {
    value,
    selectionStart: caret,
    caret,
    setSelectionRange(a: number) { this.caret = a; },
  };
}

describe('typedAgentName', () => {
  it('turns spaces into hyphens and capitals into lowercase', () => {
    expect(typedAgentName('Credential Manager')).toBe('credential-manager');
    expect(typedAgentName('My  Work_AI.bot')).toBe('my-work-ai-bot');
  });
  it('drops accents and characters a name cannot hold', () => {
    expect(typedAgentName('Jönssonin äly!')).toBe('jonssonin-aly');
    expect(typedAgentName('a@b#c')).toBe('abc');
  });
  it('keeps a hyphen at the end while typing, never at the start, never two in a row', () => {
    expect(typedAgentName('my ')).toBe('my-');
    expect(typedAgentName(' -my')).toBe('my');
    expect(typedAgentName('a - b')).toBe('a-b');
  });
  it('stops at the longest name the server takes', () => {
    expect(typedAgentName('a'.repeat(80))).toHaveLength(AGENT_NAME_MAX);
  });
});

describe('finishedAgentName', () => {
  it('sends a name the server accepts', () => {
    for (const raw of ['Credential Manager', 'my work ', 'Jönssonin äly!', 'a'.repeat(80) + ' x']) {
      const name = finishedAgentName(raw);
      expect(isAgentName(name)).toBe(true);
      expect(validateAgentName(name)).toBeNull();
    }
  });
  it('refuses what the server refuses by form', () => {
    expect(isAgentName(finishedAgentName('ab'))).toBe(false);
    expect(isAgentName(finishedAgentName('!!!'))).toBe(false);
  });
});

describe('correctAgentNameField', () => {
  it('corrects the field in place and keeps the caret where the person typed', () => {
    const f = field('Credential Manager');
    const r = correctAgentNameField(f);
    expect(f.value).toBe('credential-manager');
    expect(r.dropped).toBe(false);
    expect(f.caret).toBe('credential-manager'.length);

    const mid = field('credentialX-work', 11); // a capital typed in the middle
    correctAgentNameField(mid);
    expect(mid.value).toBe('credentialx-work');
    expect(mid.caret).toBe(11);
  });
  it('reports a dropped character, and only a dropped one', () => {
    expect(correctAgentNameField(field('my@')).dropped).toBe(true);
    expect(correctAgentNameField(field('My Agent')).dropped).toBe(false);
    expect(correctAgentNameField(field('ääni')).dropped).toBe(false);
  });
});
