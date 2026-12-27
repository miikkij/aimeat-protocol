/**
 * @file test/unit/event-targets-concurrent.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three defects the change-prover proved in the first version of the event targets
 *   (services/node-admin/event-targets/service.ts, utils/url-validator.ts), each a test that failed
 *   before its fix: two changes to one target at the same moment both hold; of two adds of one name
 *   at the same moment one is refused; and 169.254.169.254 written as an IPv4-mapped IPv6 address is
 *   refused as a target and as an origin an operator named.
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial, written by the change-prover run of this change.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../src/services/usage-watch/watch.js', () => ({ watchSignal: () => {} }));
vi.mock('../../src/services/operator-record/access-audit.js', () => ({ recordOperatorNodeAct: () => {} }));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { configureSiem, setListedTargets } = await import('../../src/services/siem/siem-export.js');
const { setEventTarget } = await import('../../src/services/node-admin/event-targets/service.js');
const { readTargets, stopEventTargetsSync } = await import('../../src/services/node-admin/event-targets/store.js');
const { isLinkLocalHost, validateOutboundUrl } = await import('../../src/utils/url-validator.js');

const NODE = 'aimeat-test-prove';
const cfg = () => ({ nodeId: NODE, encryptionKey: randomBytes(32).toString('hex'), siemSyslog: '', siemOtlpUrl: '', siemEvents: '', siemWebhookUrl: '' }) as unknown as AimeatConfig;
const A = { operatorGhii: `alice@${NODE}`, principal: `alice@${NODE}` };
const B = { operatorGhii: `bob@${NODE}`, principal: `bob@${NODE}` };

let storage: Storage;
afterAll(() => { setListedTargets([]); stopEventTargetsSync(); });
beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage;
    setListedTargets([]);
    configureSiem(cfg());
});

describe('event targets: concurrent writes', () => {
    it('two PUTs of different fields of one target at the same moment both hold', async () => {
        const ctx = { storage, config: cfg() };
        const added = await setEventTarget(ctx, A, { name: 'soc', type: 'otlp', address: 'https://old.example/v1/logs' });
        if (!added.ok) throw new Error(added.message);
        const id = added.data.target.id;
        const [r1, r2] = await Promise.all([
            setEventTarget(ctx, A, { id, enabled: false }),
            setEventTarget(ctx, B, { id, address: 'https://new.example/v1/logs' }),
        ]);
        expect([r1.ok, r2.ok]).toEqual([true, true]);
        const [t] = await readTargets(ctx);
        expect({ enabled: t.enabled, address: t.address }).toEqual({ enabled: false, address: 'https://new.example/v1/logs' });
    });

    it('two POSTs of one name at the same moment: one is refused', async () => {
        const ctx = { storage, config: cfg() };
        const rs = await Promise.all([
            setEventTarget(ctx, A, { name: 'soc', type: 'otlp', address: 'https://a.example/v1/logs' }),
            setEventTarget(ctx, B, { name: 'soc', type: 'otlp', address: 'https://b.example/v1/logs' }),
        ]);
        const names = (await readTargets(ctx)).map(t => t.name);
        expect(names).toEqual(['soc']);
        expect(rs.filter(r => r.ok).length).toBe(1);
    });
});

describe('event targets: the link-local refusal', () => {
    it('169.254.169.254 written as an IPv4-mapped IPv6 address is refused, on syslog and on otlp', async () => {
        const ctx = { storage, config: cfg() };
        // A literal IPv6 address: a connect goes to it without DNS, and ::ffff:a9fe:a9fe is 169.254.169.254.
        expect(isIP('::ffff:a9fe:a9fe')).toBe(6);
        const syslog = await setEventTarget(ctx, A, { name: 'meta-syslog', type: 'syslog', address: 'tcp://[::ffff:a9fe:a9fe]:80' });
        const otlp = await setEventTarget(ctx, A, { name: 'meta-otlp', type: 'otlp', address: 'https://[::ffff:169.254.169.254]:80/latest/meta-data' });
        // The sender posts an otlp target through safeFetch with the target's own origin allowed.
        const url = 'https://[::ffff:169.254.169.254]:80/latest/meta-data';
        const send = await validateOutboundUrl(url, { allowOrigins: [new URL(url).origin] });
        expect({ syslog: syslog.ok, otlp: otlp.ok, sendAllowed: send.valid }).toEqual({ syslog: false, otlp: false, sendAllowed: false });
        // Nothing was written by the refused adds.
        expect(await readTargets(ctx)).toEqual([]);
        // Every spelling of an address that carries a link-local one is read, and an ordinary address is not.
        for (const h of ['169.254.169.254', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '[::ffff:a9fe:a9fe]', 'fe80::1', '64:ff9b::a9fe:a9fe']) expect(isLinkLocalHost(h), h).toBe(true);
        for (const h of ['10.0.0.5', '::ffff:0a00:0005', '2001:db8::5', 'soc.example', '127.0.0.1']) expect(isLinkLocalHost(h), h).toBe(false);
    });
});
