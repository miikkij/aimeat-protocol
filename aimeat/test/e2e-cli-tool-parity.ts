/**
 * @file test/e2e-cli-tool-parity.ts
 * @description The CLI and connector tools (the handlers behind /local/call/<tool>) do what the node MCP
 *   tool of the same name does, each run to its result and read back. Found by the review of the
 *   unread-parameter rows of security/field-reach-exemptions.json on 2026-12-14
 *   (wish-field-reach-poikkeusten-248-rivi-l-pi-ja-testit-stub-skannau): each tool took a field and lost it.
 *
 *   The claims, each separate, each run as the handler itself against the test node:
 *     1. aimeat_catalogue_agents filters by search and category, as GET /v1/catalogue/agents now does.
 *     2. aimeat_datapackage_publish stores license, sources and legal_basis as the package's provenance.
 *     3. aimeat_offer_price_set refuses a money amount without its currency and stores one with it.
 *     4. aimeat_checkout_complete completes a session with a money total through the named handler.
 *     5. aimeat_package_sale uses repository_link on needs, offer and revoke.
 *     6. aimeat_operator_agent_configure proposes, then sets an agent's description; another owner's agent cannot.
 *     7. aimeat_schedule_report_internal stores the agent's report; a person is refused (AGENT_ONLY).
 *     8. aimeat_operator_ai_config proposes and applies a model choice; an agent without the word is refused.
 *     9. aimeat_app_publish without content gives the upload address; the PUT publishes the app.
 *    10. aimeat_skill_publish without skill_md gives the upload address; the ZIP publishes the skill;
 *        node scope is refused to another owner's agent.
 *   10b. With the publish gate on for apps, a skill an app grant uploads waits for the owner's
 *        approval, as its inline publish does; the owner's own upload is public.
 *    11. aimeat_board_read and GET /v1/boards/:id/posts answer NOT_FOUND for a missing board.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=cli-tool-parity
 * @version-history
 *   2026-12-15 — 3: a fraction of a micro-unit is refused INVALID_INPUT, as on the node MCP; the CLI rounded it
 *     down before (the developer's decision of 2026-12-15: the CLI checks values as MCP does).
 *   2026-12-15 — 6: operator_agent_configure proposes, then applies on the confirm token, as the node MCP tool
 *     (the developer's decision of 2026-12-15); its agent holds the tool's two words. It applied at once before.
 *   2026-12-14 — 12: the CLI handlers of aimeat_package_versions and aimeat_package_delete; the list names the
 *     version published, then archived, and the owner reads it archived on REST; another owner's agent is
 *     refused and the version is unchanged (Rule 2b, stub scan batch A).
 *   2026-12-14 — Claims 9 to 11, from the differences the CLI/MCP parity suite listed.
 *   2026-12-14 — Initial, with the fixes of the seven tools.
 */
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { ZipArchive } from 'archiver';
import { appGrantToken } from './helpers/purpose-kit.js';

const STAMP = Date.now().toString(36).slice(-6);
const auth = (token: string, opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { 'Content-Type': 'application/json', ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` } });

/** Run the CLI dispatch handler of `tool` as `token` against the test node. */
async function cli(tool: string, token: string, input: Record<string, unknown>): Promise<any> {
    const def = CONNECT_CLI_TOOLS.find(t => t.name === tool);
    assert(def, `${tool} is not in the CLI dispatch table`);
    return def.handler({ client: new AimeatClient(BASE, token), config: {} as never, agentPath: 'e2e' }, input);
}

console.log('\n=== CLI tool parity E2E ===\n');

// The first owner on the runner's emptied database is the operator: aimeat_package_sale is operator-only.
const op = await registerOwner(BASE, `clipo${STAMP}`);
const buyer = await registerOwner(BASE, `clipb${STAMP}`);
const nodeId = op.ghii.split('@')[1];
const worker = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `cliw${STAMP}`, scopes: ['memory:read', 'memory:write', 'agent:read', 'agent:write'] });
const target = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clit${STAMP}`, scopes: ['memory:read'] });
const stranger = await connectAgentByDevice(BASE, { owner: buyer.name, ownerToken: buyer.token, name: `clis${STAMP}`, scopes: ['memory:read', 'agent:read', 'agent:write'] });

await test('1. catalogue_agents: search and category filter over the CLI as on REST', async () => {
    const all = await cli('aimeat_catalogue_agents', op.token, {});
    assert(all.ok === true && all.data.agents.some((a: any) => a.gaii.startsWith(`${worker.name}#`)), `the unfiltered list: ${JSON.stringify(all).slice(0, 300)}`);
    const none = await cli('aimeat_catalogue_agents', op.token, { search: `zzz-no-such-${STAMP}` });
    assert(none.ok === true && none.data.agents.length === 0 && none.data.total === 0, `a search that matches nothing: ${JSON.stringify(none.data).slice(0, 300)}`);
    const one = await cli('aimeat_catalogue_agents', op.token, { search: worker.name });
    assert(one.ok === true && one.data.agents.length === 1 && one.data.agents[0].gaii.startsWith(`${worker.name}#`), `the search by name: ${JSON.stringify(one.data).slice(0, 300)}`);
    const cat = await cli('aimeat_catalogue_agents', op.token, { category: `zzz-no-such-${STAMP}` });
    assert(cat.ok === true && cat.data.agents.length === 0, `a category that matches nothing: ${JSON.stringify(cat.data).slice(0, 300)}`);
    const rest = await json(`/v1/catalogue/agents?search=${encodeURIComponent(worker.name)}`);
    assert(rest.status === 200 && rest.body.data.agents.length === 1, `REST search: ${JSON.stringify(rest.body.data).slice(0, 300)}`);
});

await test('2. datapackage_publish: license, sources and legal basis are the package\'s provenance', async () => {
    const name = `cliprov${STAMP}`;
    const r = await cli('aimeat_datapackage_publish', op.token, {
        name, changes: 'first', visibility: 'private',
        resources: [{ name: 'rows', rows: [{ a: 1 }, { a: 2 }] }],
        license: 'CC-BY-4.0', legal_basis: 'contract with the source', sources: [{ url: 'https://example.org/source' }],
    });
    assert(r.ok === true, `publish: ${JSON.stringify(r).slice(0, 300)}`);
    const back = await json(`/v1/datapackages/${encodeURIComponent(op.name)}/${name}`, auth(op.token));
    const text = JSON.stringify(back.body.data ?? {});
    assert(back.status === 200 && text.includes('CC-BY-4.0') && text.includes('contract with the source') && text.includes('https://example.org/source'),
        `the stored package names its provenance: ${back.status} ${text.slice(0, 400)}`);
});

const offersPath = `/v1/agents/${worker.name}/offers`;
const OFFER = { id: 'cli-two', title: 'Two-euro service', ask: 'A small paid service.', deliverable: { format: 'document', sample: 'untested' }, priceMoney: { amount: 2_000_000, currency: 'EUR' }, visibility: 'public' };
const priceOf = async () => (await json(offersPath, auth(op.token))).body.data.offers.find((o: any) => o.id === 'cli-two')?.priceMoney;

await test('3. offer_price_set: a money amount without its currency is refused and changes nothing; with one it is stored', async () => {
    const put = await json(offersPath, auth(op.token, { method: 'PUT', body: JSON.stringify({ offers: [OFFER] }) }));
    assert(put.status === 200, `offer ${put.status}: ${JSON.stringify(put.body.error)}`);
    const bare = await cli('aimeat_offer_price_set', op.token, { agent_name: worker.name, offer_id: 'cli-two', money_amount_micros: 3_000_000 });
    assert(bare.ok === false && bare.error?.code === 'CURRENCY_REQUIRED', `no currency: ${JSON.stringify(bare).slice(0, 300)}`);
    const kept = await priceOf();
    assert(kept?.amount === 2_000_000 && kept?.currency === 'EUR', `the refused call changed the price: ${JSON.stringify(kept)}`);
    // A fraction of a micro-unit is refused INVALID_INPUT by the CLI dispatch since 2026-12-15, as the node MCP
    // refuses it (the catalog asks an integer; the developer's decision of 2026-12-15); the CLI rounded it down before.
    const fraction = await cli('aimeat_offer_price_set', op.token, { agent_name: worker.name, offer_id: 'cli-two', money_amount_micros: 2_500_000.6, money_currency: 'USD' });
    assert(fraction.ok === false && fraction.error?.code === 'INVALID_INPUT', `a fraction of a micro-unit: ${JSON.stringify(fraction).slice(0, 300)}`);
    assert((await priceOf())?.amount === 2_000_000, 'the refused fraction changed the price');
    const usd = await cli('aimeat_offer_price_set', op.token, { agent_name: worker.name, offer_id: 'cli-two', money_amount_micros: 2_500_000, money_currency: 'USD' });
    assert(usd.ok === true, `with USD: ${JSON.stringify(usd).slice(0, 300)}`);
    const now = await priceOf();
    assert(now?.amount === 2_500_000 && now?.currency === 'USD', `stored in whole micro-units and USD: ${JSON.stringify(now)}`);
    const back = await cli('aimeat_offer_price_set', op.token, { agent_name: worker.name, offer_id: 'cli-two', money_amount_micros: 2_000_000, money_currency: 'EUR' });
    assert(back.ok === true, `back to EUR: ${JSON.stringify(back).slice(0, 200)}`);
});

await test('4. checkout_complete: the named handler completes a session with a money total', async () => {
    const open = await json('/v1/commerce/checkout-sessions', auth(buyer.token, {
        method: 'POST', body: JSON.stringify({ items: [{ agent: `${worker.name}#${op.name}@${nodeId}`, offer_id: 'cli-two', quantity: 1 }], currency: 'EUR' }),
    }));
    assert(open.status === 201, `open ${open.status}: ${JSON.stringify(open.body.error)}`);
    const id = open.body.data.session.id as string;
    const unknown = await cli('aimeat_checkout_complete', buyer.token, { session_id: id, handler: 'no-such-handler' });
    assert(unknown.ok === false && unknown.error?.code === 'UNKNOWN_PAYMENT_HANDLER', `the handler reaches the route: ${JSON.stringify(unknown).slice(0, 300)}`);
    const done = await cli('aimeat_checkout_complete', buyer.token, { session_id: id, handler: 'io.aimeat.invoice' });
    assert(done.ok === true, `complete: ${JSON.stringify(done).slice(0, 300)}`);
    const s = await json(`/v1/commerce/checkout-sessions/${id}`, auth(buyer.token));
    assert(s.status === 200 && s.body.data.session.status === 'completed', `the buyer reads it completed: ${JSON.stringify(s.body.data?.session).slice(0, 300)}`);
});

await test('5. package_sale: repository_link reaches needs, offer and revoke', async () => {
    const base = { repository: `zz-unknown-${STAMP}`, group_id: 'g1', repository_link: { url: 'http://127.0.0.1:9', public_key: 'not-a-key' } };
    for (const action of ['needs', 'offer', 'revoke']) {
        const r = await cli('aimeat_package_sale', op.token, { ...base, action, ...(action === 'revoke' ? { node_id: 'some-node' } : {}) });
        // Without the link the node answers PEER_UNKNOWN; with it, it tries the key it was given.
        assert(r.ok === false && r.error?.code === 'INVALID_PEER_KEY', `${action}: the link was not used: ${JSON.stringify(r).slice(0, 300)}`);
    }
});

const descriptionOf = async () => (await json('/v1/agents', auth(op.token))).body.data.agents.find((a: any) => a.name === target.name)?.description ?? '';

await test('6. operator_agent_configure: an agent proposes its sibling\'s description, confirms it, and the owner reads it; another owner\'s agent cannot', async () => {
    // Since 2026-12-15 the CLI proposes then confirms, as the node MCP tool (the developer's decision),
    // with the tool's two words; it applied the description at once before.
    const configurer = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clicf${STAMP}`, scopes: ['agent:permissions', 'agent:write'] });
    const before = await descriptionOf();
    const input = { agent_name: target.name, description: `Set over the CLI ${STAMP}` };
    const proposal = await cli('aimeat_operator_agent_configure', configurer.token, input);
    assert(proposal.ok === true && proposal.data.mode === 'proposal' && typeof proposal.data.confirm_token === 'string', `propose: ${JSON.stringify(proposal).slice(0, 300)}`);
    assert((await descriptionOf()) === before, 'a proposal changed the description');
    const r = await cli('aimeat_operator_agent_configure', configurer.token, { ...input, confirm_token: proposal.data.confirm_token });
    assert(r.ok === true && r.data.mode === 'applied' && r.data.applied?.description !== undefined, `confirm: ${JSON.stringify(r).slice(0, 300)}`);
    assert((await descriptionOf()) === `Set over the CLI ${STAMP}`, 'the owner does not read the new description');
    const noWord = await json(`/v1/agents/${encodeURIComponent(target.name)}/configure`, auth(worker.token, { method: 'POST', body: JSON.stringify({ description: 'no word' }) }));
    assert(noWord.status === 403 && noWord.body.error?.code === 'SCOPE_DENIED', `an agent without agent:permissions: ${noWord.status} ${JSON.stringify(noWord.body.error)}`);
    const other = await cli('aimeat_operator_agent_configure', stranger.token, { agent_name: target.name, description: 'hijack' });
    assert(other.ok === false, `another owner's agent changed it: ${JSON.stringify(other).slice(0, 300)}`);
    assert((await descriptionOf()) === `Set over the CLI ${STAMP}`, 'the refused call changed the description');
});

await test('7. schedule_report_internal: the agent\'s report is stored for its owner; a person is refused', async () => {
    const r = await cli('aimeat_schedule_report_internal', worker.token, { entries: [{ name: 'nightly-sync', cron: '0 3 * * *', description: 'Copies the day' }] });
    assert(r.ok === true && r.data.reported === true && r.data.count === 1, `report: ${JSON.stringify(r).slice(0, 300)}`);
    const key = `agents.${worker.name}.scheduler`;
    const gaii = `${worker.name}#${op.name}@${nodeId}`;
    const back = await json(`/v1/memory/${encodeURIComponent(gaii)}/${encodeURIComponent(key)}`, auth(op.token));
    const entries = back.body.data?.value?.entries ?? [];
    assert(back.status === 200 && entries.length === 1 && entries[0].name === 'nightly-sync' && typeof entries[0].id === 'string',
        `the owner reads the report: ${back.status} ${JSON.stringify(back.body.data ?? back.body.error).slice(0, 300)}`);
    const person = await json('/v1/schedules/self-report', auth(buyer.token, { method: 'PUT', body: JSON.stringify({ entries: [{ name: 'x' }] }) }));
    assert(person.status === 403 && person.body?.error?.code === 'AGENT_ONLY', `a person: ${person.status} ${JSON.stringify(person.body?.error)}`);
    const anon = await json('/v1/schedules/self-report', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entries: [] }) });
    assert(anon.status === 401, `no session: ${anon.status}`);
    const still = await json(`/v1/memory/${encodeURIComponent(gaii)}/${encodeURIComponent(key)}`, auth(op.token));
    assert((still.body.data?.value?.entries ?? []).length === 1, 'a refused report changed the stored one');
});

const modelOf = async () => (await json('/v1/memory/openrouter.settings', auth(op.token))).body.data?.value?.model ?? null;

await test('8. operator_ai_config: a model choice is proposed, confirmed with its token and read by the owner; an agent without the word is refused', async () => {
    // As the node MCP tool does (decision of 2026-12-14): the CLI answered model choices as unsupported.
    const ai = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clia${STAMP}`, scopes: ['memory:read', 'memory:write', 'memory:write-reserved', 'memory:write-as-owner'] });
    const before = await modelOf();
    const proposal = await cli('aimeat_operator_ai_config', ai.token, { model: `probe/model-${STAMP}` });
    assert(proposal.ok === true && proposal.data.mode === 'proposal' && typeof proposal.data.confirm_token === 'string', `proposal: ${JSON.stringify(proposal).slice(0, 300)}`);
    assert((await modelOf()) === before, 'a proposal changed the setting');
    const applied = await cli('aimeat_operator_ai_config', ai.token, { model: `probe/model-${STAMP}`, confirm_token: proposal.data.confirm_token });
    assert(applied.ok === true && applied.data.mode === 'applied', `apply: ${JSON.stringify(applied).slice(0, 300)}`);
    assert((await modelOf()) === `probe/model-${STAMP}`, 'the owner does not read the new model');
    const lesser = await cli('aimeat_operator_ai_config', worker.token, { model: 'probe/hijack' });
    assert(lesser.ok === false && lesser.error?.code === 'SCOPE_DENIED', `an agent without memory:write-reserved: ${JSON.stringify(lesser).slice(0, 300)}`);
    const rest = await json('/v1/ai/config', auth(worker.token, { method: 'POST', body: JSON.stringify({ model: 'probe/hijack' }) }));
    assert(rest.status === 403, `POST /v1/ai/config without the word: ${rest.status}`);
    assert((await modelOf()) === `probe/model-${STAMP}`, 'a refused call changed the model');
    // The owner in person proposes and confirms on the route as well (the contract names the owner).
    const mine = await json('/v1/ai/config', auth(op.token, { method: 'POST', body: JSON.stringify({ model: `probe/owner-${STAMP}` }) }));
    assert(mine.status === 200 && mine.body.data.mode === 'proposal', `the owner's proposal: ${mine.status} ${JSON.stringify(mine.body.error ?? mine.body.data).slice(0, 300)}`);
    const done = await json('/v1/ai/config', auth(op.token, { method: 'POST', body: JSON.stringify({ model: `probe/owner-${STAMP}`, confirm_token: mine.body.data.confirm_token }) }));
    assert(done.status === 200 && done.body.data.mode === 'applied' && (await modelOf()) === `probe/owner-${STAMP}`, `the owner's apply: ${done.status} ${JSON.stringify(done.body.error ?? done.body.data).slice(0, 300)}`);
});

await test('9. app_publish without content: the CLI gets the upload address, the PUT publishes, and the app is read back', async () => {
    // As the node MCP tool answers (CLI/MCP parity suite, 2026-12-14): the CLI refused a call with no content.
    const filename = `cliup${STAMP}.html`;
    const marker = `uploaded-by-cli-${STAMP}`;
    const r = await cli('aimeat_app_publish', op.token, { filename, name: `CLI upload ${STAMP}`, description: 'A page published through the CLI upload address.' });
    assert(r.ok === true && typeof r.data?.upload_url === 'string', `the upload address: ${JSON.stringify(r).slice(0, 300)}`);
    const html = `<!DOCTYPE html><html><head><title>${marker}</title></head><body><p>${marker}</p></body></html>`;
    const put = await fetch(r.data.upload_url, { method: 'PUT', headers: { 'Content-Type': 'text/html' }, body: html });
    assert(put.status === 200 || put.status === 201, `the PUT publishes: ${put.status} ${(await put.text()).slice(0, 300)}`);
    const back = await fetch(`${BASE}/v1/apps/${encodeURIComponent(op.name)}/${filename}`, { headers: { Authorization: `Bearer ${op.token}` } });
    assert(back.status === 200 && (await back.text()).includes(marker), `the app is live with the uploaded file: ${back.status}`);
});

await test('10. skill_publish without skill_md: the CLI gets the upload address, the ZIP publishes, and the skill is read back; node scope is refused to another owner', async () => {
    const name = `cli-zip-${STAMP}`;
    const r = await cli('aimeat_skill_publish', worker.token, {});
    assert(r.ok === true && typeof r.data?.upload_url === 'string' && r.data.content_type === 'application/zip', `the upload address: ${JSON.stringify(r).slice(0, 300)}`);
    const skillMd = `---\nname: ${name}\ndescription: A skill uploaded as a ZIP through the CLI. Use when testing the upload.\n---\n\n# Uploaded ${STAMP}\n`;
    const zip = await new Promise<Buffer>((resolve, reject) => {
        const a = new ZipArchive({ zlib: { level: 9 } });
        const chunks: Buffer[] = [];
        a.on('data', (c: Buffer) => chunks.push(c));
        a.on('end', () => resolve(Buffer.concat(chunks)));
        a.on('error', reject);
        a.append(skillMd, { name: `${name}/SKILL.md` });
        a.append('# Notes', { name: `${name}/references/notes.md` });
        void a.finalize();
    });
    const up = await fetch(r.data.upload_url, { method: 'PUT', body: new Uint8Array(zip) });
    const upBody = await up.json() as any;
    assert(up.status === 200 && upBody.skill?.name === name, `the upload publishes: ${up.status} ${JSON.stringify(upBody).slice(0, 300)}`);
    const back = await json(`/v1/skills/${name}`, auth(op.token));
    assert(back.status === 200 && back.body.data.skill.files.length === 2, `the owner reads both files: ${back.status} ${JSON.stringify(back.body.data?.skill?.files ?? back.body.error).slice(0, 300)}`);
    // Node scope is the operator's: another owner's agent gets no address, and nothing is published.
    const refused = await cli('aimeat_skill_publish', stranger.token, { scope: 'node' });
    assert(refused.ok === false && !JSON.stringify(refused).includes('upload_url'), `node scope for another owner's agent: ${JSON.stringify(refused).slice(0, 300)}`);
    const rest = await json('/v1/skills', auth(stranger.token, { method: 'POST', body: JSON.stringify({ mode: 'presigned', scope: 'node' }) }));
    assert(rest.status === 403, `POST /v1/skills presigned, node scope, not the operator: ${rest.status}`);
});

await test('10b. a skill uploaded through an app grant\'s address waits for the owner\'s approval, as inline; the owner in person publishes it public', async () => {
    // The change-prover's case of 2026-12-14: the address named the owner, and the PUT read it as the
    // owner in person, so an app made a skill public that the inline publish holds for approval.
    const gateOn = await json('/v1/admin/config', auth(op.token, { method: 'PUT', body: JSON.stringify({ changes: [{ path: 'visibility.publish_gate', value: 'agents-and-apps' }] }) }));
    assert(gateOn.status === 200, `the operator turns the gate on for apps: ${gateOn.status} ${JSON.stringify(gateOn.body.error ?? {})}`);
    try {
        const appTok = await appGrantToken({ name: buyer.name, token: buyer.token }, `skillapp${STAMP}.html`, 'skills:write', '<!DOCTYPE html><html><body>skill app</body></html>');
        const zipOf = (name: string) => new Promise<Buffer>((resolve, reject) => {
            const a = new ZipArchive({ zlib: { level: 9 } });
            const chunks: Buffer[] = [];
            a.on('data', (c: Buffer) => chunks.push(c));
            a.on('end', () => resolve(Buffer.concat(chunks)));
            a.on('error', reject);
            a.append(`---\nname: ${name}\ndescription: A skill an app uploads. Use when testing the publish gate.\n---\n\n# ${name}\n`, { name: `${name}/SKILL.md` });
            void a.finalize();
        });
        const byApp = `app-zip-${STAMP}`;
        const mint = await json('/v1/skills', auth(appTok, { method: 'POST', body: JSON.stringify({ mode: 'presigned', visibility: 'public' }) }));
        assert(mint.status === 200 && typeof mint.body.data?.upload_url === 'string', `the app's upload address: ${mint.status} ${JSON.stringify(mint.body.error ?? {})}`);
        const up = await fetch(mint.body.data.upload_url, { method: 'PUT', body: new Uint8Array(await zipOf(byApp)) });
        const upBody = await up.json() as any;
        assert(up.status === 202 && upBody.publish_request && upBody.skill?.visibility !== 'public', `the upload files a request and keeps the skill from public: ${up.status} ${JSON.stringify(upBody).slice(0, 300)}`);
        const anon = await json(`/v1/skills/${byApp}?scope=user&owner=${encodeURIComponent(buyer.name)}`);
        assert(anon.status === 403 || anon.status === 404, `nobody else reads it before the owner approves: ${anon.status}`);
        // The owner in person is not asked, by upload as inline.
        const mine = `owner-zip-${STAMP}`;
        const own = await json('/v1/skills', auth(buyer.token, { method: 'POST', body: JSON.stringify({ mode: 'presigned', visibility: 'public' }) }));
        const ownUp = await fetch(own.body.data.upload_url, { method: 'PUT', body: new Uint8Array(await zipOf(mine)) });
        const ownBody = await ownUp.json() as any;
        assert(ownUp.status === 200 && ownBody.skill?.visibility === 'public', `the owner's upload is public: ${ownUp.status} ${JSON.stringify(ownBody).slice(0, 300)}`);
    } finally {
        await json('/v1/admin/config', auth(op.token, { method: 'PUT', body: JSON.stringify({ changes: [{ path: 'visibility.publish_gate', value: 'off' }] }) }));
    }
});

await test('11. board_read: a board that does not exist is NOT_FOUND on REST and over the CLI; a real board is read', async () => {
    const made = await json('/v1/boards', auth(op.token, { method: 'POST', body: JSON.stringify({ name: `CLI board ${STAMP}`, visibility: 'public' }) }));
    assert(made.status === 201, `board: ${made.status} ${JSON.stringify(made.body.error ?? {})}`);
    const boardId = made.body.data.id as string;
    const posted = await json(`/v1/boards/${boardId}/posts`, auth(op.token, { method: 'POST', body: JSON.stringify({ title: `Notice ${STAMP}`, body: 'Read me back.' }) }));
    assert(posted.status === 201, `post: ${posted.status} ${JSON.stringify(posted.body.error ?? {})}`);
    const read = await cli('aimeat_board_read', worker.token, { board_id: boardId });
    assert(read.ok === true && read.data.posts.some((p: any) => p.title === `Notice ${STAMP}`), `the real board: ${JSON.stringify(read).slice(0, 300)}`);
    const missing = await cli('aimeat_board_read', worker.token, { board_id: `board-none-${STAMP}` });
    assert(missing.ok === false && missing.error?.code === 'NOT_FOUND', `the missing board over the CLI: ${JSON.stringify(missing).slice(0, 300)}`);
    const rest = await json(`/v1/boards/board-none-${STAMP}/posts`, auth(op.token));
    assert(rest.status === 404 && rest.body.error?.code === 'NOT_FOUND', `the missing board on REST: ${rest.status}`);
});

// Rule 2b, stub scan 2026-12-14: aimeat_package_versions and aimeat_package_delete are connector and CLI only
// (V2_EXCLUDED), so their success path is the CLI dispatch handler run against the test node.
await test('12. package_versions lists the author\'s version as published; package_delete archives it, read back on REST and in the list; another owner\'s agent is refused first', async () => {
    const app = `cli-pkgcov-${STAMP}.html`;
    const up = await json('/v1/apps', auth(op.token, { method: 'POST', body: JSON.stringify({ filename: app, content: Buffer.from(`<!DOCTYPE html><title>pkg</title><h1>pkg ${STAMP}</h1>`).toString('base64'), name: 'Package fixture', description: 'CLI package fixture', category: 'utility' }) }));
    assert(up.status === 201, `publish: ${up.status} ${JSON.stringify(up.body.error ?? {})}`);
    const pkg = await json('/v1/packages/compose', auth(op.token, { method: 'POST', body: JSON.stringify({ name: `cli-pkgcov-${STAMP}`, apps: [app] }) }));
    assert(pkg.status === 201, `compose: ${pkg.status} ${JSON.stringify(pkg.body.error ?? {})}`);
    const groupId = pkg.body.data.packageGroupId as string;
    const version = pkg.body.data.version as string;
    const author = await connectAgentByDevice(BASE, { owner: op.name, ownerToken: op.token, name: `clipk${STAMP}`, scopes: ['packages:read', 'packages:write', 'app:manage'] });
    // The same words as the author's agent, so its refusal is about whose package it is.
    const other = await connectAgentByDevice(BASE, { owner: buyer.name, ownerToken: buyer.token, name: `clipo${STAMP}`, scopes: ['packages:read', 'packages:write', 'app:manage'] });
    const statusInList = async () => {
        const l = await cli('aimeat_package_versions', author.token, { group_id: groupId });
        assert(l.ok === true, `versions: ${JSON.stringify(l).slice(0, 300)}`);
        return (l.data.versions as any[]).find(v => v.version === version)?.status;
    };
    assert(await statusInList() === 'published', 'the list names the composed version as published');

    const refused = await cli('aimeat_package_delete', other.token, { group_id: groupId, version });
    assert(refused.ok === false, `another owner's agent archived it: ${JSON.stringify(refused).slice(0, 300)}`);
    assert(await statusInList() === 'published', 'the refused delete changed the version');

    const del = await cli('aimeat_package_delete', author.token, { group_id: groupId, version });
    assert(del.ok === true, `delete: ${JSON.stringify(del).slice(0, 300)}`);
    const rest = await json(`/v1/packages/${encodeURIComponent(groupId)}/versions/${version}`, auth(op.token));
    assert(rest.status === 200 && rest.body.data.status === 'archived', `the owner reads it archived on REST: ${rest.status} ${JSON.stringify(rest.body.data?.status)}`);
    assert(await statusInList() === 'archived', 'the list reads it archived');
    await json(`/v1/apps/${app}`, auth(op.token, { method: 'DELETE' }));
});

finish();
