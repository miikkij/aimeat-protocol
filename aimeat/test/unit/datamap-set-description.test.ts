/**
 * @file test/unit/datamap-set-description.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What aimeat_datamap_set's `data_map` parameter says about the map's lists: machinery,
 *   leaves, held and elsewhere are lists (arrays), a leaves row is { what, to, recallable }, and every
 *   allowed value of a held row and of an elsewhere status is named, read from the service's own
 *   constants. On 15.12.2026 a chat on a test node had to guess that `leaves` is a list and which
 *   words a row takes, because the parameter named the fields without their shape (Tuki T-0014).
 * @usage cd aimeat && pnpm exec vitest run test/unit/datamap-set-description.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { dataMapTools } from '../../src/tool-catalog/definitions/data-map.js';
import { zodShapeFor } from '../../src/tool-catalog/zod-shape.js';
import { HELD_ROW_VOCABULARY, ELSEWHERE_STATUSES, MACHINERY_WORDS } from '../../src/services/data-map-record/data-map-types.js';

const set = dataMapTools.find(t => t.name === 'aimeat_datamap_set')!;
const param = set.input.data_map.description;

describe('aimeat_datamap_set names the shape of the map', () => {
    it('says each of the four lists is a list, and what an empty one is', () => {
        for (const field of ['machinery', 'leaves', 'held', 'elsewhere']) {
            expect(param).toMatch(new RegExp(`\`${field}\` is a list \\(an array\\)`));
        }
        expect(param).toMatch(/\[\] for none/);
    });

    it('gives the shape of a leaves row', () => {
        expect(param).toContain('{ "what": "', );
        expect(param).toMatch(/`leaves` is a list \(an array\)[^.]*"what"[^.]*"to"[^.]*"recallable": false/);
    });

    it('names every allowed value of a held row, field by field, and every elsewhere status', () => {
        for (const [field, values] of Object.entries(HELD_ROW_VOCABULARY)) {
            expect(param, field).toContain(`${field}: ${values.join(', ')}`);
        }
        expect(param).toContain(`status: ${ELSEWHERE_STATUSES.join(', ')}`);
        for (const word of MACHINERY_WORDS) expect(param, word).toContain(word);
    });

    it('the MCP surfaces register the same text', () => {
        const shape = zodShapeFor('aimeat_datamap_set') as Record<string, { description?: string }>;
        expect(shape.data_map.description).toBe(param);
    });
});
