/**
 * @file test/unit/pulled-tags.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description pulledTags (routes/memory/federation.ts): the tags a record pulled from another node
 *   is stored with, on both pulls (POST /v1/memory/pull and /v1/memory/pull-remote). Only text tags,
 *   at most 20 with the source tag, each at most 64 characters (unit review 2026-12-10, F-db80c9f30b).
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { pulledTags } from '../../src/routes/memory/federation.js';

describe('pulledTags', () => {
    it('keeps ordinary tags in their order and adds the source tag once', () => {
        expect(pulledTags(['a', 'b', 'pulled-from:peer-1', 'a'], 'peer-1')).toEqual(['a', 'b', 'pulled-from:peer-1']);
    });

    it('drops what is not text and shortens a long tag to 64 characters', () => {
        const tags = pulledTags([42, { x: 1 }, null, 'x'.repeat(200), '  ', 'ok'], 'peer-1');
        expect(tags).toEqual(['x'.repeat(64), 'ok', 'pulled-from:peer-1']);
    });

    it('keeps at most 19 of the peer\'s tags, so the source tag makes 20', () => {
        const tags = pulledTags(Array.from({ length: 300 }, (_, i) => `t${i}`), 'peer-1');
        expect(tags).toHaveLength(20);
        expect(tags[19]).toBe('pulled-from:peer-1');
    });

    it('takes an answer with no list as no tags', () => {
        expect(pulledTags('a,b', 'peer-1')).toEqual(['pulled-from:peer-1']);
        expect(pulledTags(undefined, 'peer-1')).toEqual(['pulled-from:peer-1']);
    });
});
