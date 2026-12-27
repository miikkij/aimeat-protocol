/**
 * @file test/unit/incident-kept-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refused uploads the Security page keeps (security review portion 45, F-be8aec3479,
 *   F-e48f789b31), with the real SQLite store: a body that is no ZIP archive is not kept, one account's
 *   refused uploads are kept a few times a day and the node's within a total, the incident is recorded
 *   every time with the size and the SHA-256, a file goes when its incident was not written, an
 *   incident stays while the store does not delete its file, and the daily clean-up takes the files no
 *   incident names. The usage cases: a refused archive is kept and downloaded, and it goes with its
 *   incident.
 * @usage cd aimeat && pnpm exec vitest run test/unit/incident-kept-files.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import * as incidents from '../../src/services/security-incident.js';

const { recordSecurityIncident, findSecurityIncident, deleteSecurityIncident, listSecurityIncidents, securityOwner, SECURITY_QUARANTINE_PREFIX } = incidents;
const NODE = 'aimeat-incidents';
const config = { nodeId: NODE } as AimeatConfig;
const OWNER = securityOwner(NODE);
const LOCAL_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
let storage: Storage;
let alice: string;

/** Bytes that start as an archive does, of `size` in all. */
const archive = (size = 200): Buffer => Buffer.concat([LOCAL_HEADER, randomBytes(size - 4)]);
const refused = (blob: Buffer, actorGhii = alice) =>
    recordSecurityIncident(storage, config, { type: 'zip_import', code: 'ZIP_SLIP', actorGhii, detail: 'refused', source: 'organism_import', blob });
const kept = () => storage.listStorageFiles(OWNER);
const valueOf = async (id: string) => (await findSecurityIncident(storage, config, id))!.value as incidents.SecurityIncidentValue;

beforeEach(() => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    // The daily count is held per account in the process, so each test has an account of its own.
    alice = `alice${randomUUID().slice(0, 8)}@${NODE}`;
});

describe('what is kept of a refused upload', () => {
    it('usage: a refused archive is kept, read back whole, and goes with its incident', async () => {
        const data = archive();
        const r = await refused(data);
        expect(r).toMatchObject({ quarantined: true, recorded: true });
        const value = await valueOf(r.id);
        expect((await storage.getStorageFile(OWNER, value.quarantine_key!))?.data.equals(data)).toBe(true);
        expect(await deleteSecurityIncident(storage, config, r.id)).toEqual({ ok: true });
        expect(await kept()).toHaveLength(0);
        expect(await findSecurityIncident(storage, config, r.id)).toBeNull();
    });

    it('a body that is no archive is recorded with its size and SHA-256, and not kept', async () => {
        const body = Buffer.from('this is a text and no archive at all');
        const r = await refused(body);
        expect(r).toMatchObject({ quarantined: false, recorded: true });
        expect(await kept()).toHaveLength(0);
        expect(await valueOf(r.id)).toMatchObject({
            quarantine_key: null, size_bytes: body.length, file_not_kept: 'not_zip', sha256: createHash('sha256').update(body).digest('hex'),
        });
    });

    it('usage: an archive with something in front of it is still evidence', async () => {
        const end = Buffer.concat([Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]);
        expect(await refused(Buffer.concat([randomBytes(300), end]))).toMatchObject({ quarantined: true });
    });

    it('one account keeps a few files a day, its agents counted with it; every incident is recorded', async () => {
        const who = [alice, `helper#${alice}`];
        const all = [];
        for (let i = 0; i < 8; i++) all.push(await refused(archive(), who[i % 2]));
        expect(all.filter(r => r.quarantined)).toHaveLength(3);
        // Three have a notice each, and one notice counts the other five (Jouni, 2026-12-27).
        expect((await listSecurityIncidents(storage, config)).total).toBe(4);
        expect((await valueOf(all[7]!.id)).file_not_kept).toBe('person_limit');
        // Usage: another account's refused upload is kept.
        expect(await refused(archive(), `bob${alice}`)).toMatchObject({ quarantined: true });
    });

    it('uploads refused at the same moment do not all fit', async () => {
        const all = await Promise.all(Array.from({ length: 8 }, () => refused(archive())));
        expect(all.filter(r => r.quarantined)).toHaveLength(3);
        expect(all.every(r => r.recorded)).toBe(true);
    });

    it('the node keeps a total, whoever sends them', async () => {
        const big = archive(9 * 1024 * 1024);
        const all = [];
        for (let i = 0; i < 13; i++) all.push(await refused(big, `user${i}${alice}`));
        const bytes = (await storage.sumStorageBytesForOwners([OWNER])).bytes;
        expect(bytes).toBeLessThanOrEqual(100 * 1024 * 1024);
        expect(all.every(r => r.recorded)).toBe(true);
        expect((await valueOf(all[12]!.id)).file_not_kept).toBe('node_limit');
    }, 60_000);
});

describe('no file without its incident, no incident gone before its file', () => {
    it('a file whose incident could not be written is removed again', async () => {
        // The incident's own write fails; the claim of the file's bytes is another record.
        const real = storage.setMemory;
        let failed = 0;
        storage.setMemory = async function (this: Storage, ...args: Parameters<Storage['setMemory']>) {
            if (args[0].key.startsWith('security.incident.')) { failed++; throw new Error('disk full'); }
            return real.apply(this, args);
        };
        expect(await refused(archive())).toMatchObject({ quarantined: false, recorded: false });
        expect(failed).toBe(1);
        expect(await kept()).toHaveLength(0);
    });

    it('an incident stays while the store does not delete its file, and the second delete takes both', async () => {
        const r = await refused(archive());
        vi.spyOn(storage, 'deleteStorageFile').mockRejectedValueOnce(new Error('the store did not answer'));
        expect(await deleteSecurityIncident(storage, config, r.id)).toMatchObject({ ok: false, code: 'FILE_NOT_DELETED' });
        expect((await valueOf(r.id)).quarantine_key).toBe(`${SECURITY_QUARANTINE_PREFIX}${r.id}`);
        expect(await deleteSecurityIncident(storage, config, r.id)).toEqual({ ok: true });
        expect(await kept()).toHaveLength(0);
    });

    it('the daily clean-up removes a file no incident names, and leaves a named one and a new one', async () => {
        const named = await refused(archive());
        const put = (id: string, createdAt: string) => storage.createStorageFile({
            key: `${SECURITY_QUARANTINE_PREFIX}${id}`, ownerGaii: OWNER, visibility: 'private', mimeType: 'application/zip', size: 4, data: LOCAL_HEADER, createdAt,
        });
        const later = Date.now() + 25 * 60 * 60 * 1000;
        await put('left-behind', new Date().toISOString());
        await put('being-written', new Date(later).toISOString());
        const sweep = (incidents as unknown as { sweepIncidentFiles?: (s: Storage, c: AimeatConfig, now: number) => Promise<number> }).sweepIncidentFiles;
        expect(await sweep?.(storage, config, later)).toBe(1);
        expect((await kept()).map(f => f.key).sort()).toEqual([`${SECURITY_QUARANTINE_PREFIX}${named.id}`, `${SECURITY_QUARANTINE_PREFIX}being-written`].sort());
    });
});
