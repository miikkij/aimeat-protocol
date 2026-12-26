/**
 * @file test/unit/semantic-annotation-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The check of a semantic annotation takes time in proportion to its size, and its
 *   messages stay short and few (utils/onto-context.ts annotationErrors, models/schemas.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/semantic-annotation-bounds.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U8, F-978dbd9602 and F-b4cb5fa49d).
 */
import { describe, expect, it } from 'vitest';
import { annotationErrors, semanticContextErrors } from '../../src/utils/onto-context.js';
import { SemanticAnnotationSchema } from '../../src/models/schemas.js';

const ms = (f: () => unknown): number => { const t = performance.now(); f(); return performance.now() - t; };

describe('the check of a semantic annotation is bounded', () => {
  it('many nested objects under a large context take time in proportion to the size', () => {
    const context: Record<string, string> = {};
    for (let i = 0; i < 4000; i++) context[`p${i}`] = 'https://example.org/';
    const annotation = { '@context': context, items: Array.from({ length: 4000 }, () => ({})) };
    expect(ms(() => expect(annotationErrors(annotation)).toEqual([]))).toBeLessThan(400);
  });

  it('thousands of undeclared prefixes under a long name give few, short messages', () => {
    const inner: Record<string, number> = {};
    for (let i = 0; i < 3000; i++) inner[`a:${i}`] = 1;
    const messages = annotationErrors({ ['k'.repeat(20_000)]: inner });
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.length).toBeLessThanOrEqual(25);
    expect(messages.join('').length).toBeLessThan(25_000);
    expect(messages.at(-1)).toMatch(/more/);
    const parsed = SemanticAnnotationSchema.safeParse({ ['k'.repeat(20_000)]: inner });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error!.issues).length).toBeLessThan(30_000);
  });

  it('a list of many wrong items, and a schema mapping of many wrong fields, too', () => {
    const list = Array.from({ length: 200_000 }, () => ({ 'a:b': 1 }));
    expect(annotationErrors({ list }).length).toBeLessThanOrEqual(25);
    const properties = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`${'f'.repeat(500)}${i}`, {}]));
    const out = semanticContextErrors({ properties }, { properties: { name: {} } });
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.join('').length).toBeLessThan(50_000);
  });
});

describe('what keeps working', () => {
  it('a prefix declared at the top holds below, and one declared below holds only there', () => {
    expect(annotationErrors({ '@context': { ex: 'https://example.org/' }, a: [{ b: { 'ex:c': 1 } }] })).toEqual([]);
    const out = annotationErrors({ a: { '@context': { ex: 'https://example.org/' }, 'ex:c': 1 }, 'ex:d': 2 });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('"ex:d"');
    // Every wrong prefix of an ordinary annotation is named, each with its place.
    expect(annotationErrors({ x: { 'a:1': 1, 'b:2': 1, '@type': 'c:T' } })).toHaveLength(3);
  });

  it('a name every object has is not a declared prefix', () => {
    expect(annotationErrors({ 'constructor:x': 1 })).toHaveLength(1);
    expect(annotationErrors({ '@context': { ex: 'https://example.org/' }, a: { 'toString:x': 1 } })).toHaveLength(1);
  });
});
