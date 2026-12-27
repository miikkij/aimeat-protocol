/**
 * @file test/unit/site-tags-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The front page's tags are found in one pass over the template, whatever the template holds.
 *
 *   WHY. A tag's key ran to the next `}`, over any later `{{`. A template of unclosed tags was read
 *   to its end once per tag, so the time grew with the square of its length, and the template
 *   arrives in a request body (POST /v1/site/template).
 * @usage cd aimeat && pnpm exec vitest run test/unit/site-tags-linear.test.ts
 * @version-history
 *   2026-12-27 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { extractTags } from '../../src/services/site/site-tags.js';

describe('the tags of a front page template', () => {
  it('are found in every kind the grammar has', () => {
    expect(extractTags('<p>{{config:nodeName}} {{memory:portal/intro}} {{kv:a b}} {{board:news}} {{storage:x.png}} {{kv:a b}}</p>'))
      .toEqual(['config:nodeName', 'memory:portal/intro', 'kv:a b', 'board:news', 'storage:x.png']);
  });

  it('are found after an unclosed tag', () => {
    expect(extractTags('{{kv:never closed {{config:nodeName}}')).toEqual(['config:nodeName']);
  });

  it('end at the next brace, so no unclosed tag reads the text of the ones after it', () => {
    // Each of the 1000 openings used to read on to the closing braces: one key held all the text.
    expect(extractTags(`${'{{kv:|'.repeat(1_000)}}}`)).toEqual(['kv:|']);
    expect(extractTags('{{kv:|'.repeat(1_000))).toEqual([]);
  });
});
