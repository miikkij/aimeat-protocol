/**
 * @file test/e2e-serve-marks-placed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Marker text an app writes does not turn the node's marks off, and a malformed cortex
 *   library address does not fail a publish (secaudit 2026-12, portion 25, F-4d087be644 and
 *   F-c50329bd2e).
 *
 *   1. An app published with an AI declaration whose script names `id="aimeat-ai-provenance"` and
 *      `id="aimeat-app-badge"` in a comment is served with the node's AI-disclosure meta, its record
 *      link, its visible label and its badge: the serve pass decides by the node's own placed element,
 *      not by the marker text anywhere. A served copy of an app published again is still marked once.
 *   2. An app whose script holds `/v1/cortex/%/libs/a.js` is published (the publish lint threw URIError
 *      and the publish answered 500) and reads back as stored.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=serve-marks-placed
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-4d087be644, F-c50329bd2e).
 */
import { randomBytes } from 'node:crypto';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';

const stamp = randomBytes(4).toString('hex');
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64');
const count = (s: string, needle: string) => s.split(needle).length - 1;
const DECLARATION = { level: 'ai-generated', human_involvement: 'none', model: 'anthropic/claude-opus-5', provider: 'anthropic' };

const MARKER_FILE = `marker-${stamp}.html`;
const MARKER_HTML = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Marker text</title></head>'
  + '<body><h1>Marker text</h1><script>// the node writes <script type="application/ld+json" id="aimeat-ai-provenance"> and <div id="aimeat-app-badge">\n'
  + 'console.log("marker text");</script></body></html>';
const PLAIN_FILE = `plain-${stamp}.html`;
const PLAIN_HTML = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Plain</title></head><body><h1>Plain</h1></body></html>';
const CORTEX_FILE = `cortexref-${stamp}.html`;
const CORTEX_HTML = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Cortex ref</title></head>'
  + '<body><h1>Cortex ref</h1><script src="/v1/libs/aimeat-auth.js"></script><script>const lib = "/v1/cortex/%/libs/a.js"; console.log(lib);</script></body></html>';

const owners: RegisteredOwner[] = [];
console.log(`Serve marks placed at ${BASE}`);
try {
  const alice = await registerOwner(BASE, `smp${stamp}`); owners.push(alice);
  const publish = (filename: string, html: string, extra: Record<string, unknown> = {}) => json('/v1/apps', { method: 'POST', headers: auth(alice.token),
    body: JSON.stringify({ filename, mime_type: 'text/html', content: b64(html), name: filename, description: 'Serve marks fixture.', ...extra }) });
  const served = async (filename: string) => {
    const res = await fetch(`${BASE}/v1/apps/${alice.name}/${filename}?mode=inline`);
    assert(res.status === 200, `inline serve ${filename}: ${res.status}`);
    return res.text();
  };

  await test('an AI-made app whose script names the node\'s markers is served with the AI disclosure, its label and the badge', async () => {
    const r = await publish(MARKER_FILE, MARKER_HTML, { ai_provenance: DECLARATION });
    assert(r.status === 201, `publish ${r.status} ${JSON.stringify(r.body?.error)}`);
    const html = await served(MARKER_FILE);
    assert(html.includes('<meta name="ai-disclosure"'), 'the AI-disclosure meta is written');
    assert(html.includes('<link rel="ai-provenance"'), 'the record link is written');
    assert(html.includes('id="aimeat-ai-label"'), 'the visible AI label is written');
    assert(count(html, 'id="aimeat-ai-provenance"') === 2 && count(html, 'id="aimeat-app-badge"') === 2,
      `the app's own text and the node's marks: ${count(html, 'id="aimeat-ai-provenance"')}, ${count(html, 'id="aimeat-app-badge"')}`);
    assert(html.includes('// the node writes <script type="application/ld+json" id="aimeat-ai-provenance">'), 'the app\'s own text is served as written');
  });

  await test('a served copy published again is stripped and still marked once', async () => {
    const ok = await publish(PLAIN_FILE, PLAIN_HTML, { ai_provenance: DECLARATION });
    assert(ok.status === 201, `publish ${ok.status}`);
    const copy = await served(PLAIN_FILE);
    const again = await publish(PLAIN_FILE, copy, { ai_provenance: DECLARATION });
    assert(again.status === 201, `republish ${again.status} ${JSON.stringify(again.body?.error)}`);
    const html = await served(PLAIN_FILE);
    for (const m of ['id="aimeat-ai-provenance"', 'id="aimeat-app-badge"', 'id="aimeat-ai-label"', 'id="aimeat-chrome-reserve"']) {
      assert(count(html, m) === 1, `${m} once: ${count(html, m)}`);
    }
    const raw = await fetch(`${BASE}/v1/apps/${alice.name}/${PLAIN_FILE}?download=1`);
    const stored = await raw.text();
    assert(raw.status === 200 && !stored.includes('id="aimeat-app-badge"'), `the stored source has no node marks (${raw.status})`);
  });

  await test('bob, another account, may not publish over alice\'s app; her served page stays as it was', async () => {
    const bob = await registerOwner(BASE, `smpb${stamp}`); owners.push(bob);
    const before = await served(MARKER_FILE);
    const r = await json('/v1/apps', { method: 'POST', headers: auth(bob.token),
      body: JSON.stringify({ owner: alice.name, filename: MARKER_FILE, mime_type: 'text/html', content: b64(PLAIN_HTML), name: MARKER_FILE, description: 'Not bob\'s.' }) });
    assert(r.status === 403, `bob publishes over alice's app: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(await served(MARKER_FILE) === before, 'alice\'s served page did not change');
  });

  await test('an app whose script holds a malformed cortex library address is published, and reads back', async () => {
    const r = await publish(CORTEX_FILE, CORTEX_HTML);
    assert(r.status === 201, `publish ${r.status} ${JSON.stringify(r.body?.error)}`);
    const res = await fetch(`${BASE}/v1/apps/${alice.name}/${CORTEX_FILE}?download=1`);
    const text = await res.text();
    assert(res.status === 200 && text.includes('/v1/cortex/%/libs/a.js'), `read back ${res.status}`);
  });
} catch (err) {
  await test('fixture', () => { throw err; });
} finally {
  for (const o of owners.reverse()) await json(`/v1/owners/${o.name}`, { method: 'DELETE', headers: auth(o.token) });
}
finish();
