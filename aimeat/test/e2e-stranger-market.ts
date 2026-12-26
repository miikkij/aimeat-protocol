/**
 * @file test/e2e-stranger-market.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stranger is told of the closed things of area "market": exactly what they are told of
 *   things that do not exist, over REST and MCP. The kinds are test/helpers/stranger/kinds-market.ts, the
 *   method is test/helpers/stranger/kind.ts and test/e2e-stranger-answers.ts. The lists of the area name no
 *   one thing, so they are read whole: each closed thing holds a word that stands nowhere else, and no list
 *   a stranger reads may hold it.
 * @structure one test per kind · the lists · alice's own writes
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-stranger-market
 *   STRANGER_KINDS=<name>,<name> keeps to those kinds while developing.
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { assert, finish, test } from './helpers/harness.js';
import { callTool } from './helpers/mcp-session.js';
import { contract, operationsUnder } from './helpers/stranger-pairs.js';
import { askKinds, askWritesAsOwner } from './helpers/stranger/kind.js';
import { marketKinds } from './helpers/stranger/kinds-market.js';
import { openWorld } from './helpers/stranger/world.js';

console.log('\n=== What a stranger is told of a closed thing and of a made-up one: market ===\n');

const w = await openWorld('sk');
await askKinds(w, marketKinds);

const LISTS = /^\/v1\/(capabilities|designbook|cultivar|csm|msm|calibrator|appdev|app-templates|extensions|packages?|package-[a-z-]+|templates|instances|publications|app-store|catalogue|library-packs|apps|skills|dependencies)(\/[a-z-]+)*$/;
const LIST_TOOLS = ['aimeat_app_list', 'aimeat_appdev_overview', 'aimeat_appdev_pitfall_list', 'aimeat_app_template_list', 'aimeat_capabilities_list', 'aimeat_catalogue_search',
    'aimeat_catalogue_agents', 'aimeat_catalogue_directory', 'aimeat_cultivar_search', 'aimeat_designbook_search', 'aimeat_extension_list', 'aimeat_instance_list', 'aimeat_package_list', 'aimeat_skill_list'];
await test('No list of the area shows a stranger what alice closed, and hers show it to her', async () => {
    const paths = operationsUnder(contract(), (p, method) => method === 'get' && LISTS.test(p)).map((o) => o.path);
    const holding = async (token?: string) => {
        const out: string[] = [];
        for (const p of paths) if ((await w.get(p, token)).text.includes(w.word)) out.push(p);
        return out;
    };
    const told = [...(await holding(w.bob.token)).map((p) => `person: ${p}`), ...(await holding(w.carolAgent.token)).map((p) => `agent: ${p}`), ...(await holding()).map((p) => `signed out: ${p}`)];
    for (const tool of LIST_TOOLS) {
        const answer = await callTool(w.carolMcp, tool, { ...(tool === 'aimeat_appdev_overview' ? { model: 'claude-opus-5-6' } : {}) });
        assert(!/^Unknown tool|Input validation/i.test(JSON.stringify(answer).slice(0, 200)), `${tool} was not asked: ${JSON.stringify(answer).slice(0, 200)}`);
        if (JSON.stringify(answer).includes(w.word)) told.push(`agent over MCP: ${tool}`);
    }
    assert(told.length === 0, `a list holds a closed thing:\n      ${told.join('\n      ')}`);
    const hers = await holding(w.alice.token);
    console.log(`    ${paths.length} lists by three strangers and ${LIST_TOOLS.length} list tools; ${hers.length} of the lists show alice her own`);
    // With STRANGER_KINDS most of her things are not made, so the lists that hold one are fewer.
    const least = process.env.STRANGER_KINDS ? 0 : 8;
    assert(hers.length >= least, `alice's own lists show her closed things: ${hers.join(', ')}`);
});

await askWritesAsOwner(w, marketKinds);

finish();
