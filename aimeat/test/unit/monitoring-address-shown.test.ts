/**
 * @file test/unit/monitoring-address-shown.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of a monitoring receiver set in the settings (security.siem_otlp_url,
 *   security.siem_webhook_url) can hold a credential in its path or query (security review portion 50).
 *   Where the node writes it down or reports a state, it names the receiver by scheme, host and port and
 *   says that a path follows: the operator trail, which also goes to every other receiver, the export's
 *   status and the list of event targets. The usage cases: the operator still reads and edits the whole
 *   address on the Config page, still sees that the export is set and where it goes, events still go to
 *   the whole address, and another setting's address is on the trail as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/monitoring-address-shown.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminConfigRouter } from '../../src/routes/admin/config.js';
import { ConfigProvenance, bindConfigProvenance } from '../../src/services/config/provenance.js';
import { resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import { configureSiem, eventTargetsStatus, sendTestEvent, settingsTarget, siemStatus } from '../../src/services/node-admin/siem-export.js';

const TOKEN = 'zq-path-token-zq';
let node: AdminNode;
let receiver: http.Server;
let hook: string;
const asked: string[] = [];

beforeAll(async () => {
  receiver = http.createServer((req, res) => { asked.push(req.url ?? ''); req.resume(); res.end('ok'); });
  await new Promise<void>(r => receiver.listen(0, '127.0.0.1', () => r()));
  hook = `http://localhost:${(receiver.address() as AddressInfo).port}`;
  node = await startAdminNode('monitoring-address', (config, storage) => {
    const provenance = new ConfigProvenance();
    bindConfigProvenance(config, provenance);
    return [adminConfigRouter(config, storage, provenance, null)];
  });
}, 60_000);
afterAll(async () => { configureSiem({ nodeId: 'x', siemSyslog: '', siemOtlpUrl: '', siemEvents: '' }); await node.stop(); await new Promise(r => receiver.close(r)); });
beforeEach(() => { node.config.siemOtlpUrl = ''; node.config.siemWebhookUrl = ''; resetUsageBuffer(); });

const save = (path: string, value: string) => node.call('PUT', '/v1/admin/config', node.opToken, { changes: [{ path, value }] });
const lastChange = async () => (JSON.parse(String((await node.nodeActs('config.set')).at(-1)!.meta!.changes)) as unknown[])[0];

describe('a monitoring address with a credential in it', () => {
  it('is on the operator trail by its receiver only', async () => {
    expect((await save('security.siem_otlp_url', `https://logs.example.com:4318/in/${TOKEN}?key=${TOKEN}`)).status).toBe(200);
    expect(await lastChange()).toEqual({ path: 'security.siem_otlp_url', old: '', new: 'https://logs.example.com:4318/…' });
    expect((await save('security.siem_otlp_url', '')).status).toBe(200);
    expect(await lastChange()).toEqual({ path: 'security.siem_otlp_url', old: 'https://logs.example.com:4318/…', new: '' });
    expect((await save('security.siem_webhook_url', `https://soc.example.com/${TOKEN}`)).status).toBe(200);
    expect(JSON.stringify(await node.nodeActs('config.set'))).not.toContain(TOKEN);
  });

  it('is in the export status and the target list by its receiver only', () => {
    configureSiem({ nodeId: 'node-x', siemSyslog: 'udp://soc.example.com:514', siemOtlpUrl: `https://logs.example.com/v1/${TOKEN}`, siemWebhookUrl: `https://soc.example.com/?t=${TOKEN}`, siemEvents: '' });
    expect(siemStatus()).toMatchObject({ syslog: 'udp://soc.example.com:514', otlp_url: 'https://logs.example.com/…', webhook_url: 'https://soc.example.com/…' });
    expect(eventTargetsStatus().map(t => t.address)).toEqual(['udp://soc.example.com:514', 'https://logs.example.com/…', 'https://soc.example.com/…']);
  });
});

describe('what stays', () => {
  it('the operator reads the whole address on the Config page, to correct it', async () => {
    const whole = `https://logs.example.com/v1/${TOKEN}`;
    await save('security.siem_otlp_url', whole);
    const view = await node.call('GET', '/v1/admin/config?q=siem_otlp_url', node.opToken);
    expect(view.body.data.schema['security.siem_otlp_url'].value).toBe(whole);
  });

  it('an event goes to the whole address', async () => {
    configureSiem({ nodeId: 'node-x', siemSyslog: '', siemOtlpUrl: '', siemWebhookUrl: `${hook}/in/${TOKEN}`, siemEvents: '' });
    expect(await sendTestEvent(settingsTarget('webhook')!, 'opal@node-x')).toMatchObject({ ok: true });
    expect(asked).toContain(`/in/${TOKEN}`);
  });

  it('an address without a path is shown as it is, and another setting is on the trail as before', async () => {
    configureSiem({ nodeId: 'node-x', siemSyslog: '', siemOtlpUrl: 'https://logs.example.com:4318', siemEvents: '' });
    expect(siemStatus()).toMatchObject({ otlp_url: 'https://logs.example.com:4318', webhook_url: null });
    expect((await save('cookies.consent_policy_url', 'https://node.example.com/privacy')).status).toBe(200);
    expect(await lastChange()).toMatchObject({ path: 'cookies.consent_policy_url', new: 'https://node.example.com/privacy' });
  });
});
