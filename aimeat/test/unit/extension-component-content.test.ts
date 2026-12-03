/**
 * @file test/unit/extension-component-content.test.ts
 * @description A package's extension component may carry its common code once as `shared`
 *   (services/extension/component-content.ts, app catalogue plan B10): every reader gets each script
 *   with the shared code before it, a `shared` that is not a text or is too large is named, and the
 *   two older shapes (JSON without `shared`, the manifest text itself) read as before.
 * @usage pnpm exec vitest run test/unit/extension-component-content.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { extensionPartsOf, MAX_SHARED_BYTES } from '../../src/services/extension/component-content.js';

describe('extensionPartsOf', () => {
    it('puts the shared code before every script', () => {
        const p = extensionPartsOf(JSON.stringify({ manifest: 'm', shared: 'const engine = 1;', scripts: { 'a.js': 'run(a)', 'b.js': 'run(b)' } }));
        expect(p.scripts).toEqual({ 'a.js': 'const engine = 1;\nrun(a)', 'b.js': 'const engine = 1;\nrun(b)' });
        expect(p.manifest).toBe('m');
        expect(p).not.toHaveProperty('shared');
    });

    it('reads the older shapes as before', () => {
        expect(extensionPartsOf(JSON.stringify({ manifest: 'm', scripts: { 'a.js': 'x' } }))).toEqual({ manifest: 'm', scripts: { 'a.js': 'x' } });
        expect(extensionPartsOf('metadata:\n  name: plain')).toEqual({ manifest: 'metadata:\n  name: plain' });
    });

    it('names a shared value that is not a text, or too large, and leaves the scripts alone', () => {
        const notText = extensionPartsOf(JSON.stringify({ manifest: 'm', shared: 42, scripts: { 'a.js': 'x' } }));
        expect(notText.sharedProblem).toMatch(/one text/);
        expect(notText.scripts).toEqual({ 'a.js': 'x' });
        const big = extensionPartsOf(JSON.stringify({ manifest: 'm', shared: 'x'.repeat(MAX_SHARED_BYTES + 1), scripts: { 'a.js': 'x' } }));
        expect(big.sharedProblem).toMatch(/over 512 kB/);
    });
});
