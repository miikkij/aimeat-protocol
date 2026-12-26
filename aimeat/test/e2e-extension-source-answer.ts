/**
 * @file test/e2e-extension-source-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The source of an installed extension longer than one tool answer, read whole and
 *   installed again by the agent that owns it (services/extension/source-answer.ts).
 *
 *   The extension has two scripts of 255 000 characters and one small script that two actions share.
 *   Asserted on the node MCP, on the CLI handler and on REST:
 *     1. the answer is inside the node's limit, holds the small script once, and names the two others;
 *     2. each named script is read in parts that join back to the code as installed;
 *     3. what was read installs again with update:true, and every action runs the code it had;
 *     4. an unknown script and a wrong offset are refused with the reason;
 *     5. another owner's agent holding ext:write is refused the source and one script, with no code in
 *        the refusal, and the extension is as it was.
 *   FIRST FAIL: on the source before the change, step 1 failed: the answer had 1 200 000 characters.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-extension-source-answer
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { callTool, openSession, type McpSession, type ToolAnswer } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';
import { registerOwner } from './helpers/owner-login.js';
import { TOOL_ANSWER_CHARS_DEFAULT } from '../src/models/answer-budget.js';

const STAMP = Date.now().toString(36).slice(-6);
const NAME = `source-answer-${STAMP}`;
const LONG = 255_000;

/** A script that answers its own id, padded with comment lines to the length asked. */
const script = (id: string, chars = 0) => {
    const run = `export default async function (ctx, input) { return { ran: "${id}" }; }\n`;
    return `// "${id}" padding\n`.repeat(Math.ceil(Math.max(0, chars - run.length) / (`// "${id}" padding\n`.length))) + run;
};
const CODE: Record<string, string> = { alpha: script('alpha', LONG), beta: script('beta', LONG), small: script('small') };
const ACTIONS: Array<[string, string]> = [['one', 'alpha'], ['two', 'beta'], ['three', 'small'], ['four', 'small']];
const manifest = ['metadata:', `  name: ${NAME}`, '  version: 1.0.0', '  description: A long source', '  author: e2e-test', 'actions:',
    ...ACTIONS.flatMap(([id, file]) => [`  - id: ${id}`, '    method: POST', `    path: /${id}`, `    script: ${file}`]),
    'limits:', '  memory_mb: 16', '  timeout_ms: 5000', '  max_api_calls: 10'].join('\n');

let token = '';
let strangerToken = '';
let mine: McpSession;
let stranger: McpSession;
let whole: { manifest: string; scripts: Record<string, string> };
const bearer = (t: string) => ({ headers: { Authorization: `Bearer ${t}` } });

type Surface = { name: string; get: (session: McpSession, args: Record<string, unknown>) => Promise<{ refused: string | null; data: any; text: string }> };
const answer = (a: ToolAnswer | null) => ({ refused: a!.isError ? a!.text : null, data: a!.data?.extension ?? a!.data, text: a!.text });
const SURFACES: Surface[] = [
    { name: 'node MCP', get: async (s, args) => answer(await callTool(s, 'aimeat_extension_get', args)) },
    { name: 'CLI', get: async (s, args) => answer(await callToolOnCli(s, 'aimeat_extension_get', args)) },
];

/** The manifest and every script, read the way the answer says: the rest one by one, in parts. */
async function readWhole(surface: Surface): Promise<{ manifest: string; scripts: Record<string, string>; parts: number }> {
    const first = await surface.get(mine, { name: NAME, include_source: true });
    assert(first.refused === null, `${surface.name} source: ${first.refused}`);
    assert(first.text.length <= TOOL_ANSWER_CHARS_DEFAULT, `${surface.name} answered ${first.text.length} characters`);
    assert(first.data.source_complete === false, `${surface.name} does not say the source is cut: ${Object.keys(first.data)}`);
    assert(first.text.split('ran: \\"small\\"').length === 2, `${surface.name}: the shared script is not in the answer exactly once`);
    const files = Object.fromEntries(first.data.actions.map((a: any) => [a.id, a.script]));
    assert(files.three === files.four && files.one !== files.two, `${surface.name} action files: ${JSON.stringify(files)}`);
    assert(first.data.scripts_left_out.map((l: any) => l.script).join() === [files.one, files.two].join(), `left out: ${JSON.stringify(first.data.scripts_left_out)}`);
    const scripts = { ...first.data.scripts };
    let parts = 0;
    for (const left of first.data.scripts_left_out) {
        let offset: number | undefined = 0;
        let code = '';
        while (offset !== undefined) {
            const part = await surface.get(mine, { name: NAME, script: left.script, offset });
            assert(part.refused === null && part.text.length <= TOOL_ANSWER_CHARS_DEFAULT, `${surface.name} part: ${part.refused ?? part.text.length}`);
            code += part.data.content;
            offset = part.data.next_offset;
            parts++;
        }
        assert(code.length === left.chars, `${surface.name} ${left.script}: ${code.length} of ${left.chars} characters`);
        scripts[left.script] = code;
    }
    assert(scripts[files.one] === CODE.alpha && scripts[files.two] === CODE.beta && scripts[files.three] === CODE.small, `${surface.name}: a script is not as installed`);
    return { manifest: first.data.manifest, scripts, parts };
}

console.log('\n=== An extension\'s source longer than one tool answer ===\n');

await test('Setup: two owners with an agent each holding ext:write, and one installs the extension', async () => {
    const [a, b] = [`srcowner${STAMP}`, `srcother${STAMP}`];
    const [ownerToken, otherToken] = [(await registerOwner(BASE, a)).token, (await registerOwner(BASE, b)).token];
    token = (await connectAgentByDevice(BASE, { owner: a, ownerToken, name: 'srcagent', scopes: ['ext:write', 'ext:invoke'] })).token;
    strangerToken = (await connectAgentByDevice(BASE, { owner: b, ownerToken: otherToken, name: 'srcstranger', scopes: ['ext:write'] })).token;
    mine = await openSession(BASE, token, 'e2e-ext-source');
    stranger = await openSession(BASE, strangerToken, 'e2e-ext-source-stranger');
    const inst = await callTool(mine, 'aimeat_extension_install', { manifest, scripts: CODE });
    assert(!inst.isError, `install: ${inst.text.slice(0, 300)}`);
});

for (const surface of SURFACES) {
    await test(`1-2. ${surface.name}: the source is inside one answer, and the scripts it left out are read in parts`, async () => {
        const got = await readWhole(surface);
        assert(got.parts >= 4, `each long script takes two parts or more: ${got.parts}`);
        whole = got;
    });
}

await test('3. What was read installs the extension again, and every action runs the code it had', async () => {
    const up = await callTool(mine, 'aimeat_extension_install', { manifest: whole.manifest.replace('1.0.0', '1.0.1'), scripts: whole.scripts, update: true });
    assert(!up.isError && (up.data.extension ?? up.data).version === '1.0.1', `update: ${up.text.slice(0, 300)}`);
    const on = await callTool(mine, 'aimeat_extension_activate', { name: NAME });
    assert(!on.isError, `activate: ${on.text.slice(0, 300)}`);
    for (const [id, file] of ACTIONS) {
        const run = await json(`/v1/ext/${NAME}/${id}`, { method: 'POST', ...bearer(token), body: '{}' });
        assert(run.status === 200 && JSON.stringify(run.body).includes(`"ran":"${file}"`), `${id}: ${run.status} ${JSON.stringify(run.body.error ?? run.body).slice(0, 400)}`);
    }
});

await test('4. REFUSED: an unknown script names the real ones, and a wrong offset is refused', async () => {
    for (const surface of SURFACES) {
        const none = await surface.get(mine, { name: NAME, script: 'nothing.js' });
        assert(none.refused?.startsWith('NOT_FOUND') && none.refused.includes('one.js'), `${surface.name}: ${none.refused}`);
    }
    expectRefusal(await json(`/v1/extensions/${NAME}?script=one.js&offset=-1`, bearer(token)), 400, 'INVALID_INPUT');
});

await test('5. REFUSED: another owner\'s agent holding ext:write reads no source and no script', async () => {
    for (const surface of SURFACES) for (const ask of [{ include_source: true }, { script: 'one.js' }]) {
        const no = await surface.get(stranger, { name: NAME, ...ask });
        assert(no.refused !== null && !no.text.includes('padding') && !no.text.includes('ran:'), `${surface.name} ${JSON.stringify(ask)}: ${no.text.slice(0, 200)}`);
    }
    for (const ask of ['source=true', 'script=one.js', 'full=true']) {
        const no = await json(`/v1/extensions/${NAME}?${ask}`, bearer(strangerToken));
        expectRefusal(no, 403, 'FORBIDDEN');
        assert(!no.text.includes('padding'), `REST ?${ask} carries code`);
    }
    const plain = await json(`/v1/extensions/${NAME}`, bearer(strangerToken));
    assert(plain.status === 200 && plain.body.data.extension.version === '1.0.1' && !plain.text.includes('padding'), `the record itself: ${plain.status}`);
});

await test('Cleanup: the extension is removed', async () => {
    const del = await callTool(mine, 'aimeat_extension_delete', { name: NAME });
    assert(!del.isError, `delete: ${del.text}`);
    assert((await json(`/v1/extensions/${NAME}`, bearer(token))).status === 404, 'the extension is gone');
});

finish();
