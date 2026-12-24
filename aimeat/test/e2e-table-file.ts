/**
 * @file e2e-table-file.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for a stored Excel or CSV file read as a table (services/table-file): the owner
 *   uploads the file, a data product is built from it, and the rows are read back from the published
 *   version. A sheet of 12 000 rows arrives whole (it ended at 2 000 before); a file over the row limit
 *   is refused with its own count and the version that stood stays; a semicolon file in a Windows
 *   encoding keeps its letters, its decimals and its postal codes. An agent builds the same over MCP,
 *   and another owner gets neither the file nor the rows.
 * @version-history
 *   2026-12-24 — A CSV longer than the row limit of a workbook is read whole.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=table-file

import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
import { inline, sheetXml, xlsxOf } from './helpers/xlsx-parts.js';

const stamp = Date.now() % 10_000_000;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = (path: string, token: string, method: string, body: unknown) => json(path, { method, headers: auth(token), body: JSON.stringify(body) });

async function mkOwner(label: string): Promise<{ name: string; token: string }> {
    const name = `tblf${label}${stamp}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: name, password: 'TableFile123!' }) });
    assert(reg.status === 201, `ghii ${name}: ${reg.status}`);
    return { name, token: (await ownerSignIn(BASE, name, 'TableFile123!')).body.data.token as string };
}

const upload = async (token: string, key: string, data: Buffer, mime: string, visibility = 'private'): Promise<void> => {
    const r = await send('/v1/storage', token, 'POST', { key, data: data.toString('base64'), mime_type: mime, visibility });
    assert(r.status === 201, `upload ${key}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
};

const workbook = (rows: number): Promise<Buffer> => xlsxOf(sheetXml(`<row r="1">${inline('A1', 'kunta')}${inline('B1', 'hinta')}</row>`
    + Array.from({ length: rows }, (_, i) => `<row r="${i + 2}">${inline(`A${i + 2}`, `Kunta ${i}`)}<c r="B${i + 2}"><v>${i / 4}</v></c></row>`).join('')));

const lastRow = async (token: string, owner: string, name: string, total: number) =>
    json(`/v1/datapackages/${owner}/${name}/rows/rows?limit=1&offset=${total - 1}`, { headers: auth(token) });

console.log('\n=== AIMEAT table files E2E ===\n');
let A = { name: '', token: '' }, B = { name: '', token: '' };
const P = `tblfp${stamp}`;

await test('a workbook of 12 000 rows becomes a data product with all of its rows', async () => {
    A = await mkOwner('a'); B = await mkOwner('b');
    await upload(A.token, 'tables/prices.xlsx', await workbook(12_000), XLSX);
    const d = await send(`/v1/dataproducts/${P}`, A.token, 'PUT', { sources: [{ kind: 'file', key: 'tables/prices.xlsx' }] });
    assert(d.status === 201, `define: ${d.status} ${JSON.stringify(d.body).slice(0, 300)}`);
    const r = await send(`/v1/dataproducts/${P}/run`, A.token, 'POST', {});
    assert(r.status === 201 && r.body.data.rows === 12_000, `run: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const last = await lastRow(A.token, A.name, P, 12_000);
    assert(last.body.data?.total === 12_000 && last.body.data.rows[0].kunta === 'Kunta 11999' && last.body.data.rows[0].hinta === 2999.75, `last row: ${JSON.stringify(last.body).slice(0, 300)}`);
});

await test('a file over the row limit is refused with its own row count, and the version that stood stays', async () => {
    await upload(A.token, 'tables/prices.xlsx', await workbook(50_001), XLSX);
    const r = await send(`/v1/dataproducts/${P}/run`, A.token, 'POST', {});
    expectRefusal(r, 413, 'TOO_MANY_ROWS');
    assert(String(r.body.error?.message).includes('50 001 rows'), `message: ${r.body.error?.message}`);
    const last = await lastRow(A.token, A.name, P, 12_000);
    assert(last.body.data?.total === 12_000, `the old version stands: ${JSON.stringify(last.body).slice(0, 200)}`);
});

await test('a CSV of 60 000 rows is read whole: the row limit is for a workbook', async () => {
    const name = `tblfl${stamp}`;
    await upload(A.token, 'tables/long.csv', Buffer.from(`kunta,hinta\n${Array.from({ length: 60_000 }, (_, i) => `Kunta ${i},${i / 4}`).join('\n')}\n`), 'text/csv');
    const d = await send(`/v1/dataproducts/${name}`, A.token, 'PUT', { sources: [{ kind: 'file', key: 'tables/long.csv' }] });
    assert(d.status === 201, `define: ${d.status} ${JSON.stringify(d.body).slice(0, 300)}`);
    const r = await send(`/v1/dataproducts/${name}/run`, A.token, 'POST', {});
    assert(r.status === 201 && r.body.data.rows === 60_000, `run: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const last = await lastRow(A.token, A.name, name, 60_000);
    assert(last.body.data?.total === 60_000 && last.body.data.rows[0].kunta === 'Kunta 59999', `last row: ${JSON.stringify(last.body).slice(0, 300)}`);
});

await test('a semicolon CSV in a Windows encoding keeps its letters, decimals and postal codes, built by an agent over MCP', async () => {
    await upload(A.token, 'tables/areas.csv', Buffer.from('postinumero;alue;hinta\r\n00100;Töölö;1,5\r\n33100;Hämeenkatu;2,25\r\n', 'latin1'), 'text/csv', 'owner');
    const agent = await makeAgent(BASE, A, ['storage:read', 'storage:write', 'memory:read', 'memory:write', 'storage:read-as-owner', 'memory:read-as-owner']);
    const s = await openSession(BASE, agent.token);
    const name = `tblfc${stamp}`;
    const def = await callTool(s, 'aimeat_dataproduct', { action: 'define', name, sources: [{ kind: 'file', key: `${A.name}@${process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev'}/tables/areas.csv` }] });
    assert(!def.isError, `define: ${def.text.slice(0, 300)}`);
    const run = await callTool(s, 'aimeat_dataproduct', { action: 'run', name });
    assert(!run.isError, `run: ${run.text.slice(0, 300)}`);
    const rows = await json(`/v1/datapackages/${A.name}/${name}/rows/rows?limit=10`, { headers: auth(A.token) });
    assert(sameJson(rows.body.data?.rows, [{ postinumero: '00100', alue: 'Töölö', hinta: 1.5 }, { postinumero: '33100', alue: 'Hämeenkatu', hinta: 2.25 }]),
        `rows: ${JSON.stringify(rows.body).slice(0, 400)}`);
});

await test('a file that is no workbook is refused as one, and another owner reaches neither the file nor the rows', async () => {
    await upload(A.token, 'tables/page.xlsx', Buffer.from('<html>Sign in</html>'), XLSX);
    // The sources are read when the product is defined, so the person hears it there.
    expectRefusal(await send(`/v1/dataproducts/${P}x`, A.token, 'PUT', { sources: [{ kind: 'file', key: 'tables/page.xlsx' }] }), 400, 'NOT_ROWS');
    const def = await send(`/v1/dataproducts/${P}b`, B.token, 'PUT', { sources: [{ kind: 'file', key: `${A.name}@${process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev'}/tables/areas.csv` }] });
    assert(def.status === 403 || def.status === 404, `B's definition: ${def.status} ${JSON.stringify(def.body).slice(0, 200)}`);
    const stored = await json('/v1/dataproducts', { headers: auth(B.token) });
    assert(stored.status === 200 && !JSON.stringify(stored.body.data).includes(P), `B's refused definition was stored: ${JSON.stringify(stored.body).slice(0, 200)}`);
    assert((await lastRow(B.token, A.name, P, 1)).status === 404, 'B reads no rows');
});

finish();
