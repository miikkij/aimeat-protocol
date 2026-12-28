/**
 * @file src/services/extension/internal/person-data.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.person`: an extension's own space in the memory of the person it runs for, and the
 *   reads of that person's data the extension declared and the person allowed.
 *
 *   WHO THE PERSON IS. The caller's account on a direct call, whichever credential called. The BUYING
 *   account in a run a purchase started (ctx.buy), and there ctx.files and ctx.datapackage stay refused
 *   for what is not public: this is the one way such a run reaches the buyer's data. The owner in a run
 *   on a schedule, which only ever runs the owner's own extension. A visitor, a person registered to an
 *   app and an account of another node have no ctx.person.
 *
 *   THE ORDER OF ONE CALL. 1 the declaration covers it · 2 the key is one an extension may name · 3 the
 *   person's permission holds, read from storage on every call, so a withdrawal counts at once · 4 for a
 *   read on a direct call, the word the direct route asks of the same credential · 5 the limits, for a
 *   write · 6 the storage and the classification answer · 7 the trail row of a read.
 *   Before step 3 nothing of the person's is read or stored, except the record of the ask.
 *
 *   NO CREDENTIAL GETS MORE THROUGH AN EXTENSION. An app, an agent, an ecosystem app or a token that may
 *   not read a record on its own does not read it here (step 4). The space is the extension's own work,
 *   so once the person allowed it every credential of theirs that may call the action works with it.
 *   A purchased run has no credential of the person, so the person's permission alone decides; its
 *   classification reader is an unattended one, the stricter reading.
 *
 *   A REFUSAL THROWS with a code: PERSON_DATA_UNDECLARED, PERSON_PERMISSION (with the address where the
 *   person allows it), SCOPE_DENIED, INVALID_KEY, QUOTA_EXCEEDED. status() is the one call that answers
 *   without the permission, so a script can say what it needs before it asks.
 * @structure PersonCaller · AttachPersonArgs · attachExtensionPerson (ExtensionPersonApi is in ./person-bridge.ts)
 * @usage person: attachExtensionPerson({ config, storage, ext, actionId, caller, purchased, trail }),
 * @version-history
 *   2026-12-28 — read() and readFile() take a key that can exist (INVALID_KEY); what the extension deletes from
 *     its space stays restorable up to the space's own limits; a refused call stores its question only while
 *     the person's account stands (security review portion 86).
 *   v1.0.1 — 2026-12-26 — The question a purchased run leaves names the buying extension by its stored name.
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import type { AimeatConfig } from '../../../config.js';
import type { ExtensionRecord, MemoryRecord, Storage } from '../../../storage/interface.js';
import { localAccountOf, parseGEAI } from '../../../utils/gaii.js';
import { AccountGoneError, accountsNow } from '../../account/late-write.js';
import { callerFromAuth } from '../../caller-context.js';
import { auditDataAccess } from '../../consent-audit/audit.js';
import { memoryTarget } from '../../classification/label-rows.js';
import { presentMemory } from '../../classification/present-memory.js';
import { readerForCaller } from '../../classification/reader.js';
import type { LabelTrail } from '../../datapackage/label-trail.js';
import { parseFileRef } from '../../file-refs/file-refs.js';
import { deleteMemoryRecord } from '../../memory-bin/bin.js';
import { writeMemoryRecord } from '../../memory/write.js';
import { getOwnerScopeMemory } from '../../owner-scope/memory.js';
import { hiddenOwnerRecordRefusal, ownerScopeViewAdmitting, readsAsOwner } from '../../owner-scope/scope-read.js';
import { afterBinnedDropped, keepBinnedWithin } from '../../quota/bin-room.js';
import { withKeyLock } from '../../signals/signal-service.js';
import { missingWordText } from './caller-scope-ask.js';
import { makeExtensionFiles } from './files.js';
import type { ExtensionPersonApi } from '../../extension-record/person-bridge.js';
import { READ_KEY_MAX, areaCovers, areaId, areasOf, isReadKey, mayReadKey, personDataOf } from '../person-data-declaration.js';
import { extensionAllowUrl, installOf, permissionFor, personAccessor, recordPersonAsk, type ExtensionInstall, type PersonAsk } from '../person-permission.js';
import { SPACE_KEY_RE, spaceRoot } from '../../extension-record/person-space-key.js';
import type { ReadTrail } from '../../datapackage/read-trail.js';

/** The credential behind the run. In a purchased run it is the buying extension, on its owner's account. */
export interface PersonCaller { gaii: string; owner: string; roles: readonly string[]; scopes: readonly string[] }

export interface AttachPersonArgs {
    config: AimeatConfig;
    storage: Storage;
    ext: ExtensionRecord;
    actionId: string;
    caller: PersonCaller;
    /** The run was started by a purchase (ctx.buy). */
    purchased: boolean;
    trail?: LabelTrail;
    reads?: ReadTrail;
}

const refuse = (code: string, message: string): Error => new Error(`${code}: ${message}`);
const KEY_TEXT = `1 to ${READ_KEY_MAX} characters, without a NUL and without half a surrogate pair`;

/** ctx.person for this run, or undefined when the extension declared nothing or nobody's account is behind the run. */
export function attachExtensionPerson(args: AttachPersonArgs): ExtensionPersonApi | undefined {
    const { config, storage, ext, actionId, caller, purchased } = args;
    const declared = areasOf(personDataOf(ext.config));
    const ownerName = localAccountOf(caller.owner);
    // Both are asked: an account of another node, and an identity of one that carries a local-looking owner.
    if (!declared.length || !ownerName || localAccountOf(caller.gaii) !== ownerName) return undefined;
    const ghii = `${ownerName}@${config.nodeId}`;
    const callerCtx = callerFromAuth({ sub: caller.gaii, owner: ownerName, roles: caller.roles, scopes: caller.scopes }, config.nodeId, storage);
    if (callerCtx.anonymous) return undefined;

    const accessor = personAccessor(ext.name, actionId);
    const allowUrl = extensionAllowUrl(config.baseUrl, ext.name);
    const reader = readerForCaller({ storage, config }, purchased
        ? { gaii: ghii, owner: ownerName, roles: ['operator'], scopes: [] }
        : { gaii: caller.gaii, owner: ownerName, roles: [...caller.roles], scopes: [...caller.scopes] });

    // The person's account as the run starts, for the one record a refused call stores. A read that
    // failed is thrown there (notAllowed), not here, where nothing awaits it.
    const accounts = accountsNow(storage, ghii).then(held => () => held, (err: unknown) => () => { throw err; });

    let installOnce: Promise<ExtensionInstall> | undefined;
    const install = (): Promise<ExtensionInstall> => (installOnce ??= installOf(storage, ext));
    const allowedNow = async () => permissionFor(storage, ghii, ext.name, await install());

    /** The extension that bought this run, by its stored name: its identity carries a slug of the name alone. */
    const buyerName = async (): Promise<string> => {
        const slug = parseGEAI(caller.gaii)?.app;
        if (!slug) return caller.gaii;
        const short = slug.startsWith(`${ownerName}-`) ? slug.slice(ownerName.length + 1) : slug;
        for (const name of [slug, `${ownerName}/${slug}`, `${ownerName}/${short}`]) {
            if ((await storage.getExtension(name))?.installedBy === ownerName) return name;
        }
        return slug;
    };

    /** Refuse for a missing permission: keep what asked, so the page says it, and name the address. */
    const notAllowed = async (what: string): Promise<Error> => {
        const { installer, installedAt } = await install();
        const ask: PersonAsk = {
            extension: ext.name, installer, installedAt, action: actionId, via: purchased ? 'purchase' : 'call',
            ...(purchased ? { buyer: await buyerName() } : {}),
            at: new Date().toISOString(),
        };
        // An account that is gone by now has nobody to ask: the call is refused and nothing is kept.
        await (await accounts)().write(() => recordPersonAsk(storage, ghii, ask)).catch((err: unknown) => {
            if (!(err instanceof AccountGoneError)) throw err;
        });
        return refuse('PERSON_PERMISSION', `${ownerName} has not allowed the extension ${ext.name} ${what}. ${ownerName} sees what it asks for and why, and allows it, at ${allowUrl} . Nothing was read or stored.`);
    };

    /** The own space, once declared and allowed: the key prefix the host puts before every key. */
    const space = async (): Promise<string> => {
        if (!declared.some(a => a.kind === 'space')) throw refuse('PERSON_DATA_UNDECLARED', `The extension ${ext.name} declares no space of its own. Its manifest names one as person_data.space with a purpose.`);
        const held = await allowedNow();
        if (!held?.areas.some(a => a.kind === 'space')) throw await notAllowed('to keep data of its own in their memory');
        return spaceRoot(ext.name, (await install()).part);
    };
    const spaceKey = (key: unknown): string => {
        if (typeof key !== 'string' || !SPACE_KEY_RE.test(key)) throw refuse('INVALID_KEY', 'A key of ctx.person is 1 to 120 characters: letters, digits, _ . : and -, and starts with a letter, a digit or _.');
        return key;
    };

    /** A record of the space as this run may see it. A label that hides it from the caller is said, never answered as absent. */
    const spaceRecord = async (key: string): Promise<MemoryRecord | null> => {
        const inner = spaceKey(key);
        const full = `${await space()}${inner}`;
        const record = await storage.getMemory(ghii, full);
        if (!record) return null;
        const shown = await presentMemory(reader, record);
        if (!shown) throw refuse('CLASSIFIED', `The person labelled the record "${inner}" of this extension, and the principal this action runs for may not read it.`);
        args.reads?.stored(record.visibility, `${ghii}/${full}`);
        if (args.trail) await args.trail.add([memoryTarget(ghii, full)]);
        return shown;
    };

    /** Refused before the write when it would take the space over the node's limit for one extension and one person. */
    const withinLimits = async (root: string, full: string, value: unknown): Promise<void> => {
        const maxKeys = config.extensionPersonMaxKeys;
        const maxBytes = config.extensionPersonMaxKb * 1024;
        if (maxKeys <= 0 && maxBytes <= 0) return;
        const metas = await storage.listMemoryMeta(ghii, { prefix: root });
        const others = metas.filter(m => m.key !== full);
        if (maxKeys > 0 && others.length + 1 > maxKeys && others.length === metas.length) {
            throw refuse('QUOTA_EXCEEDED', `This extension already keeps ${metas.length} records about this person, and this server allows ${maxKeys}. Keep several things in one key, or delete one first.`);
        }
        const before = metas.find(m => m.key === full)?.byteSize ?? 0;
        const size = Buffer.byteLength(JSON.stringify(value) ?? 'null', 'utf8');
        const total = others.reduce((sum, m) => sum + (m.byteSize || 0), 0) + size;
        // A write that makes the space smaller always lands, so a lowered limit never locks it.
        if (maxBytes > 0 && total > maxBytes && size > before) {
            throw refuse('QUOTA_EXCEEDED', `This write would take what this extension keeps about this person to ${Math.ceil(total / 1024)} kB, and this server allows ${config.extensionPersonMaxKb} kB.`);
        }
    };

    /** A read of the person's own data, up to step 4. Answers the permission the trail row names. */
    const mayRead = async (kind: 'memory' | 'file', key: string): Promise<string> => {
        const areas = declared.filter(a => areaCovers(a, kind, key));
        if (!areas.length || (kind === 'memory' && !mayReadKey(key))) {
            throw refuse('PERSON_DATA_UNDECLARED', `The extension ${ext.name} does not declare that it reads the ${kind === 'memory' ? 'memory key' : 'file'} "${key}". Its manifest names what it reads under person_data.reads.`);
        }
        const held = await allowedNow();
        if (!held?.areas.some(a => areaCovers(a, kind, key))) {
            if (held) await trailRow(held.consent.id, kind, key, false);
            throw await notAllowed(`to read ${areas.map(a => `${kind === 'memory' ? '' : 'the files '}${a.pattern}`).join(', ')}`);
        }
        return held.consent.id;
    };
    const trailRow = (consentId: string, kind: 'memory' | 'file', key: string, allowed: boolean): Promise<void> =>
        auditDataAccess(storage, consentId, ghii, accessor, kind === 'file' ? `storage:${key}` : key, 'read', allowed);
    const missingWord = (word: string, what: string, after: string): string | undefined =>
        purchased || callerCtx.has(word) ? undefined : missingWordText(config.baseUrl, ext, actionId, { kind: callerCtx.kind, gaii: caller.gaii }, [word], what, after);

    /** Step 4 for a memory record: what GET /v1/memory/:key answers this credential for the same record. */
    const credentialReads = async (record: MemoryRecord): Promise<boolean> => {
        if (purchased || record.visibility === 'public') return true;
        const ask = missingWord('memory:read', 'read this record', 'The record was not read.');
        if (ask) throw refuse('SCOPE_DENIED', ask);
        // An ecosystem app is given no record of the owner's by that route, whatever words it holds.
        if (callerCtx.kind === 'ecosystem') {
            if (record.ownerGaii === caller.gaii) return true;
            throw refuse('SCOPE_DENIED', 'An ecosystem app reads its own records only, so this extension does not read the person\'s for it.');
        }
        if ((await ownerScopeViewAdmitting(storage, [record], callerCtx.principal, readsAsOwner(callerCtx))).length) return true;
        const hidden = hiddenOwnerRecordRefusal(record, callerCtx.principal, config.baseUrl);
        if (hidden) throw refuse('SCOPE_DENIED', `${hidden.message} ${hidden.how_to_fix}`);
        return false;
    };

    const files = makeExtensionFiles({
        config, storage, extName: ext.name, trail: args.trail, reads: args.reads,
        ...(purchased
            // The person's permission decided; the bytes are read as theirs and shown as to an unattended run.
            ? { callerGaii: ghii, callerOwner: ownerName }
            : { callerGaii: caller.gaii, callerOwner: ownerName, callerRoles: [...caller.roles], callerScopes: [...caller.scopes] }),
        readScopeAsk: missingWord('storage:read', 'read a file that is not public', 'The file was not read.'),
    });

    return {
        get: async (key) => (await spaceRecord(key))?.value ?? null,
        getVersioned: async (key) => {
            const record = await spaceRecord(key);
            return record ? { value: record.value, version: record.version } : null;
        },
        set: async (key, value, opts) => {
            const inner = spaceKey(key);
            const ifVersion = opts?.ifVersion;
            if (ifVersion !== undefined && !(Number.isInteger(ifVersion) && ifVersion >= 0)) throw refuse('INVALID_INPUT', 'ifVersion is a whole number: the version getVersioned gave, or 0 for a key that must not exist yet.');
            const root = await space();
            const full = `${root}${inner}`;
            // One write at a time in one space, so writes started together are counted against the limits one by one.
            return withKeyLock(`ext-person:${ghii}:${root}`, async () => {
                await withinLimits(root, full, value);
                const out = await writeMemoryRecord({ storage, config },
                    { principal: `ext:${ext.name}`, targetGaii: ghii, scopes: ['memory:write'], roles: [] },
                    { key: full, value, visibility: 'private', ownerScoped: true, pipeline: accessor, ...(ifVersion !== undefined ? { expectedVersion: ifVersion } : {}) });
                if (out.ok) return { ok: true, version: out.record.version };
                if (out.code === 'VERSION_CONFLICT' && ifVersion !== undefined) {
                    const current = (out.details as { currentVersion?: unknown } | undefined)?.currentVersion;
                    return { ok: false, version: typeof current === 'number' && current > 0 ? current : null };
                }
                throw refuse(out.code, out.message);
            });
        },
        list: async (prefix) => {
            const root = await space();
            const start = typeof prefix === 'string' ? prefix : '';
            return (await storage.listMemoryMeta(ghii, { prefix: `${root}${start}` }))
                .map(m => ({ key: m.key.slice(root.length), version: m.version, updatedAt: m.updatedAt }));
        },
        delete: async (key) => {
            const root = await space();
            const full = `${root}${spaceKey(key)}`;
            const deleter = `ext:${ext.name}`;
            return withKeyLock(`ext-person:${ghii}:${root}`, async () => {
                const out = await deleteMemoryRecord({ storage, config }, { caller: deleter, ownerName, key: full, onlyIn: ghii, roles: [], scopes: [] });
                if (!out.ok && out.code !== 'NOT_FOUND') throw refuse(out.code, out.message);
                // The person can restore what the extension deleted, up to the size the space itself may have.
                if (out.ok) await afterBinnedDropped({ storage, config }, ghii, await keepBinnedWithin(storage, ghii, root, deleter, { maxKeys: config.extensionPersonMaxKeys, maxBytes: config.extensionPersonMaxKb * 1024 }));
                return out.ok;
            });
        },
        read: async (key) => {
            if (typeof key !== 'string' || !isReadKey(key)) throw refuse('INVALID_KEY', `read() takes the exact key of one record of the person's memory: ${KEY_TEXT}.`);
            const consentId = await mayRead('memory', key);
            const found = await getOwnerScopeMemory(storage, config.nodeId, ownerName, key);
            const live = found && !(found.ttlHours && found.ttlHours > 0 && Date.now() > Date.parse(found.createdAt) + found.ttlHours * 3_600_000) ? found : null;
            const record = live && await credentialReads(live) ? await presentMemory(reader, live) : null;
            if (record) {
                args.reads?.stored(record.visibility, `${record.ownerGaii}/${key}`);
                if (args.trail) await args.trail.add([memoryTarget(record.ownerGaii, key)]);
            }
            await trailRow(consentId, 'memory', key, true);
            return record ? record.value : null;
        },
        readFile: async (ref) => {
            const { gaii, key } = parseFileRef(String(ref || ''), ghii);
            if (!isReadKey(key)) throw refuse('INVALID_KEY', `readFile() takes the key of one file of the person's own: ${KEY_TEXT}.`);
            if (gaii !== ghii) throw refuse('PERSON_DATA_UNDECLARED', `readFile() reads the files of ${ghii}, the person this action runs for. Give the key without an account.`);
            const consentId = await mayRead('file', key);
            const file = await files.read(`${ghii}/${key}`);
            await trailRow(consentId, 'file', key, true);
            return file;
        },
        status: async () => {
            const held = await allowedNow();
            const areas = declared.map(a => ({
                id: areaId(a), kind: a.kind, pattern: a.pattern ?? null, purpose: a.purpose, allowed: !!held?.areas.some(x => areaId(x) === areaId(a)),
            }));
            return { allowed: areas.every(a => a.allowed), allow_url: allowUrl, areas };
        },
    };
}
