/**
 * @file test/unit/app-scope-needs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The reading of an app's code for the scope words 4.0.0 checks (services/app/scope-needs.ts):
 *   one fixture per call shape found in the 218 apps on aimeat.io on 2026-10-13, and the shapes that
 *   look alike and are not calls (a prompt sentence, a help-text placeholder, a lib being loaded, a GET
 *   that 4.0.0 does not gate, an app that never signs in).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-scope-needs.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-30 — A schedule edit or delete is met by workflow:write or memory:write, as its route is.
 *     The two rows that expected workflow:write from an app holding the default set asserted the needless
 *     warning; they moved to their own block and now say when the word is named.
 *   v1.2.0 — 2026-12-28 — modelApp() with a kind in a workspace needs the three organism words.
 *   v1.1.2 — 2026-12-14 — The time bounds read the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.1.1 — 2026-11-28 — The five bounded rules: the same needs as before up to the bounds, and a page
 *     in each quadratic shape read in under 1.5 s (secaudit2026nov26).
 *   v1.1.0 — 2026-10-23 — Marketplace calls: reads of a person's contracts and work need exchange:read, writes exchange:write, free access exchange:grant; the public market asks nothing.
 *   v1.0.2 — 2026-10-17 — A realtime room made by the library or by POST needs social:write; a room list does not.
 *   v1.0.1 — 2026-10-15 — cortexLibRefs: a subfolder path, and linear time on a repeated prefix.
 *   v1.0.0 — 2026-10-13 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { scanScopeNeeds, cortexLibRefs, undeclaredScopeNeeds, undeclaredScopeFindings, SCOPE_NEED_WORDS } from '../../src/services/app/scope-needs.js';
import { APP_GRANTABLE_SCOPES } from '../../src/services/app-record/grant-vocabulary.js';
import { cpuMs, threadCpuMs } from '../helpers/thread-cpu.js';

describe('the words a finding names', () => {
    it('are all words an app grant can hold, so the sign-in can ask for each', () => {
        for (const w of SCOPE_NEED_WORDS) expect([w, Object.prototype.hasOwnProperty.call(APP_GRANTABLE_SCOPES, w)]).toEqual([w, true]);
    });
});

/** An app page that signs in, declares `scopes` (none: the default set) and runs `code`. */
function page(code: string, scopes?: string): string {
    const meta = scopes === undefined ? '' : `<meta name="aimeat-scopes" content="${scopes}">`;
    return `<!DOCTYPE html><html><head>${meta}<script src="/v1/libs/aimeat-auth.js"></script></head><body><script>${code}</script></body></html>`;
}
const words = (code: string, scopes?: string) => undeclaredScopeNeeds(page(code, scopes)).missing;

describe('an app drawn from its data model', () => {
    const block = (store: string) => `<script type="application/json" id="aimeat-model">{"app":"shed","kinds":{"thing":{"store":"${store}"}}}</script>`;
    const app = (store: string) => page("AIMEAT.atelier.modelApp({ title: 'Shed' });", 'memory:read memory:write').replace('<body>', '<body>' + block(store));
    it('needs the organism words when a kind is in a workspace, and not when none is', () => {
        const asked = (store: string) => undeclaredScopeNeeds(app(store), [], { publish: true }).missing;
        expect(asked('team')).toEqual(expect.arrayContaining(['memory:delete', 'organism:read', 'organism:write', 'organism:invite']));
        expect(asked('mine')).toEqual([]);
    });
});

describe('a call shape the 4.0.0 gates check', () => {
    const cases: Array<[string, string, string[]]> = [
        ['an extension action by literal', "session.fetch('/v1/ext/guestbook/sign', { method: 'POST' })", ['ext:invoke']],
        ['an extension action joined to a variable', "s.fetch('/v1/ext/' + EXT + '/' + action, opts)", ['ext:invoke']],
        ['an extension action in a template', 'fetch(`${NODE}/v1/ext/ec-business/check`, { headers })', ['ext:invoke']],
        ['the IAM library with an extension gate', "AIMEAT.iam.init({ app: APP_ID, ext: 'ec-business', roles: ['member'] })", ['ext:invoke']],
        ['the webhook library', 'AIMEAT.webhook.send({ to: url, body })', ['ext:invoke']],
        ['living hooks settings', "var HOOKS_KEY = 'living-hooks.settings';", ['ext:invoke']],
        ['the agent list by SDK', 'const list = await AIMEAT.agents.list({ fresh: true });', ['agent:read']],
        ['the agent list by route', "api('/v1/agents?include=stats')", ['agent:read']],
        ['a task for an agent by SDK', "AIMEAT.agents.createTask(name, { title: 'x' })", ['task:write']],
        ['a schedule made by POST wrapper', "post('/v1/schedules', { cron })", ['task:write']],
        ['a schedule made by method POST', "api('/v1/schedules', { method: 'POST', body })", ['task:write']],
        ['a schedule triggered', "post('/v1/schedules/' + id + '/trigger', {})", ['task:write']],
        ['a schedule made by the refinery', 'var R = AIMEAT.refinery; R.schedule(PREFIX, { cron: c });', ['task:write']],
        ['an organism\'s workspaces by route', "sf('/v1/organisms/' + id + '/workspaces')", ['organism:read']],
        ['an organism\'s workspaces by SDK', 'AIMEAT.organism.workspaces(org.id)', ['organism:read']],
        ['intake forms by SDK', 'AIMEAT.intake.listForms(orgId, wsId)', ['organism:read']],
        ['workspace access', "api('/v1/organisms/' + org + '/workspace-access?ws=' + ws)", ['organism:invite']],
        ['a realtime room made by the library', "const room = await rt.createRoom({ app_type: 'jam', name: 'x' });", ['social:write']],
        ['a realtime room made by method POST', 'session.fetch("/v1/realtime/rooms", { method: "POST", body })', ['social:write']],
    ];
    for (const [name, code, expected] of cases) {
        it(`${name} needs ${expected.join(', ')}`, () => {
            expect(words(code)).toEqual(expected);
        });
    }

    describe('a schedule edited or deleted: the route takes workflow:write or memory:write', () => {
        const edits: Array<[string, string, string]> = [
            ['edited by PATCH wrapper', "patchReq('/v1/schedules/' + id, { enabled: false })", 'workflow:write'],
            ['edited by method PATCH', 'api("/v1/schedules/" + o.scheduleId, { method: "PATCH", body })', 'workflow:write'],
            ['deleted by method DELETE', "api('/v1/schedules/' + id, { method: 'DELETE' })", 'memory:write'],
        ];
        for (const [name, code, word] of edits) {
            it(`${name}: the default set and either word are enough, neither word names ${word}`, () => {
                expect(words(code)).toEqual([]);
                expect(words(code, 'memory:read memory:write')).toEqual([]);
                expect(words(code, 'memory:read workflow:write')).toEqual([]);
                expect(words(code, 'memory:read')).toEqual([word]);
            });
        }
        it('the publish answer is silent for an edit under the default set, and still names task:write for a new schedule', async () => {
            const edit = "patchReq('/v1/schedules/' + id, { enabled: false });";
            expect(await undeclaredScopeFindings(page(edit), async () => null)).toEqual([]);
            const [f] = await undeclaredScopeFindings(page(edit + " post('/v1/schedules', { cron });"), async () => null);
            expect(f.message).toContain('`task:write`');
            expect(f.message).not.toContain('workflow:write');
        });
    });

    describe('a marketplace call', () => {
        const market: Array<[string, string, string[]]> = [
            ['the person\'s contracts', "sf('/v1/exchange/entitlements')", ['exchange:read']],
            ['their contract history', "sf('/v1/exchange/entitlements/history?limit=50')", ['exchange:read']],
            ['the provider\'s history', "api('/v1/exchange/provider/history')", ['exchange:read']],
            ['an offering\'s consumers, joined to its id', "sf('/v1/exchange/offerings/' + id + '/consumers')", ['exchange:read']],
            ['a contract accepted by method POST', "sf('/v1/exchange/entitlements', { method: 'POST', body })", ['exchange:write']],
            ['a bid by a POST wrapper', "post('/v1/exchange/needs/' + id + '/bids', bid)", ['exchange:write']],
            ['an offering withdrawn by method DELETE', "api('/v1/exchange/offerings/' + id, { method: 'DELETE' })", ['exchange:write']],
            ['work delivered, the options on the next line', "s.fetch('/v1/exchange/work/' + id + '/deliver', {\n  method: 'POST', body })", ['exchange:write']],
            ['free access handed out', "s.fetch('/v1/exchange/grants', { method: 'POST', body })", ['exchange:grant']],
            ['work read and then started', "sf('/v1/exchange/work'); sf('/v1/exchange/work', { method: 'POST', body: b })", ['exchange:read', 'exchange:write']],
        ];
        for (const [name, code, expected] of market) {
            it(`${name} needs ${expected.join(', ')}`, () => {
                expect(words(code)).toEqual(expected);
            });
        }
        it('the public market asks nothing: offerings, their ODPS, open needs, their bids, the info document', () => {
            expect(words("sf('/v1/exchange/offerings?q=' + q); sf('/v1/exchange/offerings/' + id + '/odps'); sf('/v1/exchange/needs');"
                + " sf('/v1/exchange/needs/' + id + '/bids'); fetch('/v1/exchange/info')")).toEqual([]);
        });
        it('a write further down is not the method of the public reads before it', () => {
            expect(words("var r = await Promise.all([sf('/v1/exchange/offerings'), sf('/v1/exchange/needs')]);\nlog('x', { method: 'POST' });")).toEqual([]);
        });
        it('an app that declares the two words needs nothing more', () => {
            expect(words("sf('/v1/exchange/entitlements'); sf('/v1/exchange/needs', { method: 'POST', body })", 'memory:read exchange:read exchange:write')).toEqual([]);
        });
    });

    it('a checkout completed by an app needs the app twin contract:spend, which a grant can hold', () => {
        expect(words('AIMEAT.commerce.completeCheckout(id)')).toEqual(['contract:spend']);
    });

    it('a cortex lib the app loads counts as its code, and the evidence names the lib', () => {
        const html = page("AIMEAT.foo.run();") .replace('</head>', '<script src="/v1/cortex/foo-cortex/libs/foo.js"></script></head>');
        expect(cortexLibRefs(html)).toEqual([{ name: 'foo-cortex', file: 'foo.js', path: '/v1/cortex/foo-cortex/libs/foo.js' }]);
        const lib = { source: '/v1/cortex/foo-cortex/libs/foo.js', text: "AIMEAT.foo = { run: () => session.fetch('/v1/ext/foo/run') };" };
        const out = undeclaredScopeNeeds(html, [lib]);
        expect(out.missing).toEqual(['ext:invoke']);
        expect(out.evidence[0].source).toBe('/v1/cortex/foo-cortex/libs/foo.js');
    });

    it('a lib in a subfolder and a name with a dot keep their whole path', () => {
        const html = `<script src="/v1/cortex/foo/libs/sub/a.json.js"></script>`;
        expect(cortexLibRefs(html)).toEqual([{ name: 'foo', file: 'sub/a.json.js', path: '/v1/cortex/foo/libs/sub/a.json.js' }]);
    });

    it('stays linear on a page that repeats the cortex prefix without a .js (CodeQL alert 1736)', () => {
        const html = '/v1/cortex/!/libs/' + '/v1/cortex/!/libs/!'.repeat(20_000);
        const started = threadCpuMs();
        expect(cortexLibRefs(html)).toEqual([]);
        expect(threadCpuMs() - started).toBeLessThan(1000);
    });
});

describe('what is not a call, or is already asked for', () => {
    it('a sentence in a prompt that names a route is not a call', () => {
        expect(words("const prompt = 'Call POST /v1/ext/name/action with the body, and GET /v1/agents for the list.';")).toEqual([]);
    });

    it('a help-text placeholder with bare braces is not a call', () => {
        expect(words("const help = '/v1/ext/{ext}/{action}';")).toEqual([]);
    });

    it('loading a cortex lib is not a catalogue read', () => {
        expect(scanScopeNeeds([{ source: 'app', text: '<script src="/v1/cortex/x/libs/y.js"></script>' }])).toEqual([]);
    });

    it('a GET of an agent\'s own task queue is not gated', () => {
        expect(words("api('/v1/agents/' + name + '/tasks')")).toEqual([]);
    });

    it('the IAM library on the node\'s own roster (app, no ext) reaches no extension', () => {
        expect(words("AIMEAT.iam.init({ app: APP_ID, roles: ['member'] })")).toEqual([]);
    });

    it('a realtime room list (GET) needs nothing', () => {
        expect(words("rt.listRooms({ app_type: 'jam' }); session.fetch('/v1/realtime/rooms?app_type=jam')")).toEqual([]);
    });
    it('a schedule read (GET) needs nothing', () => {
        expect(words("api('/v1/schedules')")).toEqual([]);
    });

    it('an app that declares the word needs nothing more', () => {
        expect(words("session.fetch('/v1/ext/x/y')", 'memory:read ext:invoke')).toEqual([]);
        expect(words("session.fetch('/v1/ext/x/y')", 'ext:*')).toEqual([]);
    });

    it('the default set covers a memory read for an app that declares nothing', () => {
        expect(words('AIMEAT.data.discover({ q })')).toEqual([]);
    });

    it('an app that never signs in holds no grant, so nothing is missing', () => {
        const html = '<html><body><script>fetch("/v1/ext/chilikaveri/oletus/embedquery", { credentials: "include" })</script></body></html>';
        expect(undeclaredScopeNeeds(html).missing).toEqual([]);
    });
});

describe('the calls only the publish answer names (PUBLISH_RULES)', () => {
    const publishWords = (code: string, scopes?: string) => undeclaredScopeNeeds(page(code, scopes), [], { publish: true }).missing;
    const cases: Array<[string, string, string[]]> = [
        ['a delete by SDK', "await AIMEAT.data.delete('notes.' + id)", ['memory:delete']],
        ['an AI completion by SDK', "const r = await AIMEAT.ai.complete({ prompt })", ['ai:use']],
        ['an AI job started by SDK', "AIMEAT.ai.job.start({ prompt: 'x', result_key: 'k' })", ['ai:use']],
        ['an AI completion by route', "session.fetch('/v1/ai/complete', { method: 'POST', body })", ['ai:use']],
        ['a checkout opened by SDK', 'const s = await AIMEAT.commerce.openCheckout(items)', ['contract:spend']],
        ['a card payment by SDK', 'AIMEAT.commerce.payByCard(session.id)', ['contract:spend']],
        // An app sells its own plans without the spend permission (commerce/app-checkout-reach.ts).
        ['a subscription bought by SDK', "AIMEAT.commerce.subscribe('ext', 'monthly'); AIMEAT.commerce.cancelSubscription('ext', 'monthly')", []],
    ];
    for (const [name, code, expected] of cases) {
        it(`${name} needs ${expected.join(', ') || 'no word'}`, () => {
            expect(publishWords(code)).toEqual(expected);
        });
    }
    it('the keep-working reading does not name them: no app held these words before 4.0', () => {
        expect(words("AIMEAT.data.delete('k'); AIMEAT.ai.complete({ prompt }); AIMEAT.commerce.openCheckout(items)")).toEqual([]);
    });
    it('an app that declares the word, or the app twin of commerce:buy, needs nothing more', () => {
        expect(publishWords("AIMEAT.data.delete('k'); AIMEAT.ai.complete({ prompt })", 'memory:read memory:write memory:delete ai:use')).toEqual([]);
        expect(publishWords('AIMEAT.commerce.buyOffer(agent, id)', 'memory:read contract:spend')).toEqual([]);
    });
    it('a look-alike that is not the call stays quiet: another method, a status read, a sentence without the call', () => {
        expect(publishWords("AIMEAT.data.deleteMany(keys); AIMEAT.ai.isAvailable(); AIMEAT.ai.usage(); const t = 'use /v1/ai for AI';")).toEqual([]);
    });
    it('the publish warning says the word was never kept', async () => {
        const findings = await undeclaredScopeFindings(page("AIMEAT.data.delete('k')"), async () => null);
        expect(findings).toHaveLength(1);
        expect(findings[0].message).toContain('`memory:delete`');
        expect(findings[0].message).toContain('no app kept it');
    });
});

describe('the publish warning', () => {
    it('names each word, the line that needs it, and the pitfall that explains it', async () => {
        const findings = await undeclaredScopeFindings(page("session.fetch('/v1/ext/guestbook/sign')"), async () => null);
        expect(findings).toHaveLength(1);
        expect(findings[0].pitfall).toBe('undeclared-scope-words');
        expect(findings[0].message).toContain('`ext:invoke`');
        expect(findings[0].message).toContain('/v1/ext/guestbook/sign');
    });

    it('says nothing for an app that declares what it calls', async () => {
        expect(await undeclaredScopeFindings(page("session.fetch('/v1/ext/x/y')", 'ext:invoke'), async () => null)).toEqual([]);
    });
});

/** Pages of about `size` bytes in the shapes that made five rules quadratic before secaudit2026nov26. */
const repeat = (unit: string, size: number) => unit.repeat(Math.max(1, Math.floor(size / unit.length)));
const SIGN_IN = '<script src="/v1/libs/aimeat-auth.js"></script><script>AIMEAT.x;</script>';
const SLOW_SHAPES: Record<string, (size: number) => string> = {
    'the agent list route (}/v1/agents?)': size => `<html>${SIGN_IN}<p>${repeat('}/v1/agents?', size)}</p></html>`,
    'workspace access (/v1/organisms/)': size => `<html>${SIGN_IN}<p>${repeat('/v1/organisms/', size)}</p></html>`,
    'the instances route (}/v1/instances/)': size => `<html>${SIGN_IN}<p>${repeat('}/v1/instances/', size)}</p></html>`,
    'the name before .createRoom( (a$a$)': size => `<html>${SIGN_IN}<p>${repeat('a$', size)}</p></html>`,
    'the name before .schedule( (a$a$ and AIMEAT.refinery)': size => `<html>${SIGN_IN}<script>AIMEAT.refinery;</script><p>${repeat('a$', size)}</p></html>`,
};
const needsOf = (html: string) => undeclaredScopeNeeds(html, [], { publish: true }).needs.map(n => `${n.word} ${n.evidence}`);

describe('the five bounded rules: the same needs in linear time (secaudit2026nov26)', () => {
    const tail = 'x'.repeat(500);
    const name = 'r'.repeat(64);
    // Each page's needs as the rules found them before the bounds (cc9d588f4), as the word and the
    // text the rule matched: a path tail of up to 512 characters and a name of up to 65 still match.
    const SAME: Array<[string, string, Array<[string, string]>]> = [
        ['an agent list with a long query', `api('/v1/agents?include=${tail}')`, [['agent:read', `'/v1/agents?include=${tail}'`]]],
        ['workspace access with a long id', `api('/v1/organisms/${tail}/workspace-access?ws=' + ws)`, [['organism:invite', `/v1/organisms/${tail}/workspace-access`]]],
        ['an instance status with a long id', `api(\`\${base}/v1/instances/${tail}/status\`)`, [['packages:read', `}/v1/instances/${tail}/status\``]]],
        ['an instance list', "api('/v1/instances?mine=1'); api(`${NODE}/v1/instances/${id}`)", [['packages:read', "'/v1/instances?"]]],
        ['a room made through a long name', `const room = await ${name}.createRoom({ app_type: 'jam' });`, [['social:write', `${name}.createRoom(`]]],
        ['a schedule made through a long name', `var ${name} = AIMEAT.refinery; ${name}.schedule(PREFIX, { cron: c });`, [['task:write', `${name}.schedule(`]]],
        ['the five calls on one page',
            "AIMEAT.agents.list(); api('/v1/agents'); api('/v1/organisms/' + o + '/workspace-access'); api('/v1/instances'); rt.createRoom({}); const R = AIMEAT.refinery; R.schedule(P, {});",
            [['agent:read', 'AIMEAT.agents.list('], ['organism:invite', "'/workspace-access"], ['packages:read', "'/v1/instances'"],
                ['social:write', 'rt.createRoom('], ['task:write', 'R.schedule(']]],
    ];
    /** The evidence a need carries for the matched text: 30 characters before it and 50 after (excerpt in scope-needs.ts). */
    const evidenceOf = (html: string, matched: string) => {
        const at = html.indexOf(matched);
        expect(at).not.toBe(-1);
        return html.slice(Math.max(0, at - 30), at + matched.length + 50).replace(/\s+/g, ' ').trim();
    };
    for (const [what, code, expected] of SAME) {
        it(`${what}: the same needs`, () => {
            const html = page(code);
            expect(needsOf(html)).toEqual(expected.map(([word, matched]) => `${word} ${evidenceOf(html, matched)}`));
        });
    }
    for (const [shape, build] of Object.entries(SLOW_SHAPES)) {
        it(`a small page in the slow shape ${shape} needs nothing, as before`, () => {
            expect([needsOf(build(2_000)), needsOf(build(20_000))]).toEqual([[], []]);
        });
    }

    // Measured on 2026-11-28 with the old rules: the size named took the time named. The bounded rules
    // read each page in about a tenth of a second, so 1.5 s leaves room for a loaded runner.
    const BOUNDED: Array<[string, number, string]> = [
        ['the agent list route (}/v1/agents?)', 512, '26.9 s'],
        ['workspace access (/v1/organisms/)', 512, '17.3 s'],
        ['the instances route (}/v1/instances/)', 512, '15.9 s'],
        ['the name before .createRoom( (a$a$)', 128, '14.9 s'],
        ['the name before .schedule( (a$a$ and AIMEAT.refinery)', 128, '30.3 s'],
    ];
    for (const [shape, kb, before] of BOUNDED) {
        it(`a ${kb} kB page in the shape ${shape} is read in under 1.5 s (before: ${before})`, { timeout: 30_000 }, () => {
            const html = SLOW_SHAPES[shape](kb * 1024);
            expect(cpuMs(() => needsOf(html))).toBeLessThan(1500);
        });
    }
});
