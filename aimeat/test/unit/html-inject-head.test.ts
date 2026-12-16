/**
 * @file test/unit/html-inject-head.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The head end of a served page gets the scan the body end has had since 2026-11-21:
 *   a snippet goes before the first `</head>` outside a script, a style, a textarea, a title and a
 *   comment. The three head injectors (the app subdomain's sign-in shim, the standalone portfolio's
 *   bridge, the head metadata) each matched the first `</head>` anywhere, so a head script holding
 *   the string '</head>' got the snippet inside that string. The metadata also used String.replace
 *   with a string built from the app's own name, so a `$'` in it pasted the rest of the page.
 *   A well-formed page gets exactly the bytes it got before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/html-inject-head.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial (pitfall review 2026-12-16, group A item 8).
 */
import { describe, it, expect } from 'vitest';
import { injectBeforeHeadClose, injectIntoHead } from '../../src/utils/html-inject.js';
import { injectAppScript } from '../../src/routes/subdomain-app-html.js';
import { applyAppHeadMeta } from '../../src/utils/app-head-meta.js';

const SNIP = '<i id="mark"></i>';
const TRICKY = '<html><head><script>const tpl = "<html><head></head>";</script><title>t</title></head><body><p>x</p></body></html>';

describe('injectBeforeHeadClose', () => {
    it('a head script holding "</head>" is left whole; the snippet goes before the real tag', () => {
        const out = injectBeforeHeadClose(TRICKY, SNIP);
        expect(out).toBe(TRICKY.replace('</title></head>', '</title>' + SNIP + '</head>'));
    });

    it('a "</head>" in a comment, a style or the title is not the tag', () => {
        const doc = '<html><head><!-- </head> --><style>/* </head> */</style><title>a </head></title></head><body></body></html>';
        const out = injectBeforeHeadClose(doc, SNIP)!;
        expect(out.indexOf(SNIP)).toBe(doc.lastIndexOf('</head>'));
        expect(out.replace(SNIP, '')).toBe(doc);
    });

    it('null when the document has no head end outside raw text', () => {
        expect(injectBeforeHeadClose('<body><script>let s = "</head>"</script></body>', SNIP)).toBeNull();
        expect(injectBeforeHeadClose('<p>x</p>', SNIP)).toBeNull();
    });

    it('a "$" in the snippet is written as it is', () => {
        expect(injectBeforeHeadClose('<head></head>', "<b>$' $& $1</b>")).toBe("<head><b>$' $& $1</b></head>");
    });
});

describe('injectIntoHead keeps the old fallbacks', () => {
    it('a well-formed page gets the bytes the first-match replace gave it', () => {
        const doc = '<!DOCTYPE html><html><head><title>x</title></head><body><h1>hi</h1></body></html>';
        expect(injectIntoHead(doc, SNIP)).toBe(doc.replace(/<\/head>/i, SNIP + '</head>'));
    });

    it('no head: after the <body …> tag, else at the start', () => {
        expect(injectIntoHead('<body class="a"><p>x</p></body>', SNIP)).toBe('<body class="a">' + SNIP + '<p>x</p></body>');
        expect(injectIntoHead('<p>x</p>', SNIP)).toBe(SNIP + '<p>x</p>');
    });
});

describe('the three injectors use it', () => {
    it('the app subdomain sign-in shim lands outside the head script', () => {
        const out = injectAppScript(TRICKY, 'https://n/app-login.js').toString('utf-8');
        expect(out).toContain('const tpl = "<html><head></head>";</script>');
        expect(out).toContain('</title><script src="https://n/app-login.js"></script></head>');
    });

    it('the head metadata lands outside the head script, and a "$\'" in the app name stays text', () => {
        const out = applyAppHeadMeta(TRICKY, {
            owner: 'alice', filename: 'price.html', appName: "Hinnat $' tänään", description: 'Kuvaus',
            origin: 'https://price.apps.n', baseUrl: 'https://n', indexable: true,
        });
        expect(out).toContain('const tpl = "<html><head></head>";</script>');
        expect(out).toContain("Hinnat $' tänään");
        // The page's own body appears once: `$'` read as a pattern would have pasted it into the head.
        expect(out.split('<p>x</p>').length - 1).toBe(1);
    });
});
