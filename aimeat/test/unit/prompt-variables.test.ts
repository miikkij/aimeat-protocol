/**
 * @file test/unit/prompt-variables.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description services/prompts/variables.ts: the language of a managed prompt is picked from the
 *   record's own languages only, and a placeholder from the given variables only (security review
 *   portion 37).
 * @usage cd aimeat && pnpm exec vitest run test/unit/prompt-variables.test.ts
 * @version-history
 *   2026-12-22 — Initial. Red on the old source: "constructor" answered a function in place of the text.
 */
import { describe, it, expect } from 'vitest';
import { resolvePromptContent, substituteVariables } from '../../src/services/prompts/variables.js';
import type { SystemPromptRecord } from '../../src/storage/interface.js';

const record = { content: 'Hello', locales: { fi: 'Hei', es: '' } } as unknown as SystemPromptRecord;

describe('the language of a managed prompt', () => {
  it.each(['constructor', 'toString', 'valueOf-x', '__proto__'])('a header that names no language (%s) gets the default text', (header) => {
    expect(resolvePromptContent(record, header)).toBe('Hello');
  });

  it.each([['fi', 'Hei'], ['fi-FI,fi;q=0.9,en;q=0.8', 'Hei'], ['es', 'Hello'], ['sv', 'Hello'], [undefined, 'Hello']])('%s answers %s (use kept)', (header, text) => {
    expect(resolvePromptContent(record, header)).toBe(text);
  });
});

describe('the placeholders of a managed prompt', () => {
  it('fills the given variables and leaves every other placeholder as it is', () => {
    expect(substituteVariables('{{name}} {{constructor}} {{other}}', { name: 'bob' })).toBe('bob {{constructor}} {{other}}');
  });
});
