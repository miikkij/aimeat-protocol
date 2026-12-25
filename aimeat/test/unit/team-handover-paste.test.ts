/**
 * @file test/unit/team-handover-paste.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answer of an AI with no connection here, read into the form that sends work to another
 *   team: the form the prompt asks for, the same with a chat's bold and lists, and what is left out.
 * @structure plain form · bold and lists · text of several lines · what is dropped · nothing
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-handover-paste.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { parseWorkAnswer } from '../../public/views/profile/organisms/team-handover-paste.js';

const terms = [{ id: 'contact' }, { id: 'budget' }, { id: 'schedule' }];

describe('parseWorkAnswer', () => {
  it('reads the form the prompt asks for', () => {
    expect(parseWorkAnswer(['TITLE: Build the web shop', 'TEXT: Agreed on Monday.', 'REF: https://example.org/offer', 'REF: The meeting note',
      '1: met | the offer names Carol', '2: missing | Bob asks the customer by Friday', '3: not_needed | no fixed day'].join('\n'), terms)).toEqual({
      title: 'Build the web shop', text: 'Agreed on Monday.', refs: ['https://example.org/offer', 'The meeting note'],
      checks: { contact: { state: 'met', basis: 'the offer names Carol' }, budget: { state: 'missing', basis: 'Bob asks the customer by Friday' }, schedule: { state: 'not_needed', basis: 'no fixed day' } },
    });
  });

  it('reads the same when the chat made the tags bold or a list', () => {
    const got = parseWorkAnswer(['Here it is:', '', '**TITLE:** Build the web shop', '- **TEXT**: Agreed.', '- **1:** met | the offer', '* 2: Not needed | fixed price'].join('\r\n'), terms);
    expect(got).toEqual({ title: 'Build the web shop', text: 'Agreed.', refs: [], checks: { contact: { state: 'met', basis: 'the offer' }, budget: { state: 'not_needed', basis: 'fixed price' } } });
  });

  it('keeps a text of several lines, with its own lists and numbers', () => {
    const got = parseWorkAnswer('TEXT: Agreed:\n- two languages\n1: the shop\n2: the stock\n\nOpen: payment\nREF: note\n1: met | yes', terms);
    expect(got.text).toBe('Agreed:\n- two languages\n1: the shop\n2: the stock\n\nOpen: payment');
    expect(got.checks).toEqual({ contact: { state: 'met', basis: 'yes' } });
  });

  it('drops an answer to a point that is not on the list, and an unknown state', () => {
    const got = parseWorkAnswer('TEXT: Agreed\n9: met | from nowhere\n1: maybe | not sure', terms);
    expect(got.checks).toEqual({});
    expect(got.text).toBe('Agreed');
  });

  it('gives nothing for a text with no tags', () => {
    expect(parseWorkAnswer('I am sorry, I cannot help with that.', terms)).toEqual({ title: '', text: '', refs: [], checks: {} });
    expect(parseWorkAnswer(undefined as unknown as string, terms).title).toBe('');
  });
});
