/**
 * @file test/unit/intake-form-held.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A public form that the organism holds. The list says who may define it again, also for a
 *   form whose id the node made, and two managers define it again at the same moment. An id of the node's
 *   form that names no form here is refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/intake-form-held.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-30 — A form of one account, defined again by its person and its agent at once.
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 97).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';
import { defineIntakeForm, intakeFormKey, readIntakeForm, type IntakeGate } from '../../src/services/intake/form-define.js';
import { listIntakeForms } from '../../src/services/intake/form-list.js';

const SQLITE_PATH = `./test/.intake-form-held-${process.pid}.db`;
const NODE = 'intake-form-held';
const ORG = 'org-f97';
const WS = 'ws-f97';
const NS = organismNamespace(ORG);

let storage: Storage;
let config: AimeatConfig;
const gate: IntakeGate = {
    findWsEntry: async () => ({ createdBy: 'alice', ownerGaii: `alice@${NODE}` }),
    bareOwner: (g) => g.split('@')[0]!.split('#').at(-1)!,
};

async function put(ownerGaii: string, key: string, value: unknown): Promise<void> {
    const at = new Date().toISOString();
    await storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
}
const held = (formId: string) => put(NS, intakeFormKey(ORG, WS, formId), {
    formId, orgId: ORG, ws: WS, namespace: 'wish', ownerGhii: `claude#alice@${NODE}`, allowedFields: ['a'], requiredFields: [], defaults: {},
    mode: 'draft', honeypotField: null, enabled: true, discoverable: !formId.startsWith('frm_'), maxPerDay: null, title: '', fields: [{ key: 'a' }],
    successMessage: '', redirectUrl: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});
const person = (name: string) => callerFromAuth({ sub: `${name}@${NODE}`, owner: name, roles: ['owner'], scopes: [] }, NODE, storage);
const place = { organism_id: ORG, ws: WS };

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob']) {
        await storage.createOwner({ name, publicKey: '', createdAt: now, roles: ['owner'], displayName: name } as never);
        await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
    }
    await storage.createOrganism({
        id: ORG, name: 'Forms', description: '', type: 'project', interests: [], creatorGhii: 'alice', admins: ['bob'], members: ['alice', 'bob'], agentGaiis: [], boardId: 'b-f97', joinPolicy: 'approval_required',
        maxMembers: 50, visibility: 'private', moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
    } as unknown as OrganismRecord);
    for (const [ghii, role] of [['alice', 'creator'], ['bob', 'admin']]) {
        await storage.createMembership({ id: randomUUID(), organismId: ORG, ghii, role, status: 'active', joinedAt: now } as never);
    }
    await put(`alice@${NODE}`, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Forms', createdBy: 'alice', createdAt: now }] });
    await put(`alice@${NODE}`, `organism.${ORG}.w.${WS}.meta.manifest`, { name: 'Forms', objectTypes: [{ name: 'wish', namespace: 'wish' }] });
}, 60_000);

afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + suffix)) rmSync(SQLITE_PATH + suffix);
});

const define = (name: string, formId: string, title: string) => defineIntakeForm({ storage, config }, gate, person(name),
    { ...place, namespace: 'wish', form_id: formId, allowed_fields: ['a'], mode: 'draft', title });

describe('a form the organism holds', () => {
    it('whose list entry says that it may be defined again is defined again, also with an id the node made', async () => {
        await held('frm_0123456789abcdef');
        const list = await listIntakeForms({ storage, config }, gate, person('bob'), place);
        const entry = list.ok ? list.data.forms.find(f => f.form_id === 'frm_0123456789abcdef') : undefined;
        const again = await define('bob', 'frm_0123456789abcdef', 'New');
        expect({ listed: entry?.may_define_again, defined: again.ok, answer: again.ok ? 200 : `${again.status} ${again.message}` })
            .toMatchObject({ listed: true, defined: true });
        expect((await readIntakeForm({ storage, config }, ORG, WS, 'frm_0123456789abcdef'))?.title).toBe('New');
    });

    it('a form the node named is defined again by its definer, and such an id names no new form', async () => {
        const first = await defineIntakeForm({ storage, config }, gate, person('alice'), { ...place, namespace: 'wish', allowed_fields: ['a'], mode: 'draft' });
        const id = first.ok ? first.data.form_id : '';
        expect(id).toMatch(/^frm_/);
        expect(await define('alice', id, 'Second')).toMatchObject({ ok: true, data: { form_id: id, discoverable: false } });
        expect(await define('bob', id, 'Not his')).toMatchObject({ ok: false, status: 409 });
        expect((await readIntakeForm({ storage, config }, ORG, WS, id))?.title).toBe('Second');
        expect(await define('alice', 'frm_aaaaaaaaaaaaaaaa', 'Guess')).toMatchObject({ ok: false, status: 400 });
        expect(await readIntakeForm({ storage, config }, ORG, WS, 'frm_aaaaaaaaaaaaaaaa')).toBeNull();
    });

    it('is one manager\'s after two define it again at the same moment: the other hears CONFLICT', async () => {
        await held('contact');
        const [a, b] = await Promise.all([define('alice', 'contact', 'by alice'), define('bob', 'contact', 'by bob')]);
        const { items } = await storage.listAllMemory({ prefix: intakeFormKey(ORG, WS, 'contact'), limit: 10 });
        const counts = await readIntakeForm({ storage, config }, ORG, WS, 'contact');
        const winner = a.ok ? 'alice' : 'bob';
        expect({ said: [a, b].map(r => (r.ok ? 200 : r.status)).sort(), copies: items.map(i => i.ownerGaii), answers: counts?.title })
            .toEqual({ said: [200, 409], copies: [`${winner}@${NODE}`], answers: `by ${winner}` });
    });

    it('a form of one account that its person and its agent define again at the same moment is stored once, and the visitor gets a definition that was answered', async () => {
        const agent = callerFromAuth({ sub: `claude#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['organism:read', 'organism:write'] }, NODE, storage);
        const again = (who: typeof agent, title: string) => defineIntakeForm({ storage, config }, gate, who,
            { ...place, namespace: 'wish', form_id: 'shared', allowed_fields: ['a'], mode: 'draft', title });
        expect((await again(agent, 'first')).ok).toBe(true);
        const [byPerson, byAgent] = await Promise.all([again(person('alice'), 'by alice'), again(agent, 'by the agent')]);
        const answered = [...(byPerson.ok ? ['by alice'] : []), ...(byAgent.ok ? ['by the agent'] : [])];
        const { items } = await storage.listAllMemory({ prefix: intakeFormKey(ORG, WS, 'shared'), limit: 10 });
        const counts = await readIntakeForm({ storage, config }, ORG, WS, 'shared');
        expect(answered).toContain(counts?.title);
        expect(items).toHaveLength(1);
        for (const r of [byPerson, byAgent]) if (!r.ok) expect(r).toMatchObject({ status: 409, code: 'CONFLICT' });
        // One after the other, each is stored.
        expect((await again(person('alice'), 'alice again')).ok).toBe(true);
        expect((await again(agent, 'the agent again')).ok).toBe(true);
        expect((await readIntakeForm({ storage, config }, ORG, WS, 'shared'))?.title).toBe('the agent again');
    });

    it('is the same manager\'s when that manager\'s call arrives twice', async () => {
        await held('twice');
        const answers = await Promise.all([define('bob', 'twice', 'once'), define('bob', 'twice', 'once')]);
        expect(answers.map(r => r.ok)).toEqual([true, true]);
        expect(await readIntakeForm({ storage, config }, ORG, WS, 'twice')).toMatchObject({ title: 'once', ownerGhii: `bob@${NODE}` });
    });
});
