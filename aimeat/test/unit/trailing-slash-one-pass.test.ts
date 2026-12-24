/**
 * @file test/unit/trailing-slash-one-pass.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The checks that take the trailing slashes off a text a caller sends read it in one pass. The
 *   pattern /\/+$/ tries again from every slash of a run that does not end the text, which is quadratic time
 *   (code scanning alert 1927 and the uses beside it). Beside each stands the answer a usual path gets.
 * @usage cd aimeat && pnpm exec vitest run test/unit/trailing-slash-one-pass.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { isMcpSurfacePath } from '../../src/auth/mcp-token-on-rest.js';
import { isOpenedOriginDocument } from '../../src/middleware/content-access-gate.js';
import { robotsTagFor } from '../../src/middleware/robots-header.js';
import { routePathKey } from '../../src/middleware/route-path-key.js';
import { licenceFacts } from '../../src/services/datapackage/licences.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const robots = (path: string): string | null => robotsTagFor({ path, ownOrigin: false, contentType: 'text/html' });

/** A run of slashes that does not end the text: the pattern took seconds of work on it, one pass takes under a millisecond. */
const RUN = `/v1/${'/'.repeat(80_000)}a`;

describe('a text with a long run of slashes is read in one pass', () => {
    it.each<[string, (text: string) => unknown]>([
        ['the MCP path check', isMcpSurfacePath],
        ['the route path key', routePathKey],
        ['the document check of an opened app origin', text => isOpenedOriginDocument('GET', text)],
        ['the search engine header', robots],
        ['the licence of a data package', licenceFacts],
    ])('%s', (_what, read) => {
        expect(cpuMs(() => read(RUN))).toBeLessThan(500);
    });
});

describe('designed use: a usual text gets the answer it had', () => {
    it('the MCP paths, with trailing slashes and without', () => {
        for (const path of ['/v1/mcp', '/v1/mcp//', '/mcp/', '/v1/mcp/oauth/token/', '/v2/mcp/builder/']) expect(isMcpSurfacePath(path), path).toBe(true);
        for (const path of ['/', '//', '/v1/memory/', '/v1/mcpx/']) expect(isMcpSurfacePath(path), path).toBe(false);
    });

    it('the route path key', () => {
        expect(['/V1/Memory/X//', '/v1/a', '/', '///', ''].map(routePathKey)).toEqual(['/v1/memory/x', '/v1/a', '/', '/', '/']);
    });

    it('a public page is one with a trailing slash too', () => {
        expect(robots('/v1/privacy/')).toBe(robots('/v1/privacy'));
        expect(robots('/v1/admin/')).toBe(robots('/v1/admin'));
        expect(robots('/v1/privacy/')).not.toBe(robots('/v1/admin/'));
    });

    it('a licence by its address, with a trailing slash and without', () => {
        for (const id of ['https://creativecommons.org/licenses/by/4.0/', 'http://creativecommons.org/licenses/by/4.0', 'cc-by-4.0']) expect(licenceFacts(id)?.id, id).toBe('CC-BY-4.0');
    });
});
