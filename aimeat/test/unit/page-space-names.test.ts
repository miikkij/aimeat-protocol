/**
 * @file test/unit/page-space-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A space's name is free text in the manifest (services/csm/manifest-schema.ts), so what names
 *   a page by its space takes any name: the page frame token (services/page/frame-token.ts) and a
 *   share's targets (services/workspace/internal/share-target.ts). The token was minted for every name and
 *   verified against letters, digits and `. _ : -`, so every HTML page of a space named with a space
 *   or an ä answered 404.
 * @usage cd aimeat && pnpm exec vitest run test/unit/page-space-names.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPair } from 'jose';
import {
    generatePageFrameToken, initPageFrameTokenKeys, verifyPageFrameToken, PageFrameTokenError, type PageFrameClaims,
} from '../../src/services/page/frame-token.js';
import { isShareTarget, pagesOfTarget } from '../../src/services/workspace/internal/share-target.js';

const NAMES = ['pages', 'Training materials', 'Käyttöohjeet', 'Ohjeet / mallit', '資料', 'Q&A?#%', '/alku'];

describe('the page frame token', () => {
    beforeAll(async () => {
        const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
        initPageFrameTokenKeys(privateKey as CryptoKey, publicKey as CryptoKey);
    });
    const claims = (over: Partial<PageFrameClaims>): PageFrameClaims =>
        ({ org: 'org-1', ws: 'ws-1', sp: 'pages', ns: 'shared.pages', id: 'doc-1', r: 'latest', k: 'mem', ...over });

    it.each(NAMES)('opens what it was minted for in a space named "%s"', async (sp) => {
        const c = claims({ sp });
        expect(await verifyPageFrameToken(await generatePageFrameToken(c))).toEqual(c);
    });
    it('still refuses a token that names no space, no page or a malformed organism', async () => {
        for (const over of [{ sp: '' }, { ns: '' }, { id: '' }, { org: 'a b' }, { ws: '../x' }]) {
            await expect(verifyPageFrameToken(await generatePageFrameToken(claims(over))), JSON.stringify(over)).rejects.toBeInstanceOf(PageFrameTokenError);
        }
    });
});

describe('a share target', () => {
    it.each(NAMES)('names the space "%s" and a page of it', (name) => {
        expect(isShareTarget(`space:${name}`)).toBe(true);
        expect(isShareTarget(`${name}/doc-1`)).toBe(true);
        expect(pagesOfTarget(`${name}/doc-1`, NAMES)).toEqual([{ space: name, id: 'doc-1' }]);
    });
    it('refuses what names nothing', () => {
        for (const t of ['', 'no target here', 'space:', '/doc-1', 'pages/']) expect(isShareTarget(t), t).toBe(false);
        expect(isShareTarget('*')).toBe(true);
    });
    it('names every page it fits, and none for a space the manifest does not declare', () => {
        expect(pagesOfTarget('a/b/doc-1', ['a', 'a/b'])).toEqual([{ space: 'a', id: 'b/doc-1' }, { space: 'a/b', id: 'doc-1' }]);
        expect(pagesOfTarget('other/doc-1', ['a'])).toEqual([]);
        expect(pagesOfTarget('a/', ['a'])).toEqual([]);
    });
});
