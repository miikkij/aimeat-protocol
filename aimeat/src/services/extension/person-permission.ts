/**
 * @file src/services/extension/person-permission.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's permission for what an extension declares about their data
 *   (./person-data-declaration.ts): given, read, withdrawn, and shown with what was used.
 *
 *   ONE CONSENT RECORD. The permission is an ordinary consent (services/consent/), filed under the
 *   person's GHII with the purpose `extension_person_data`. `metadata.areas` holds exactly the areas the
 *   person allowed, with the purpose text they read, so an area a later version declares is not allowed
 *   by it, and a changed text can be shown beside the old one. Its recipient and data pattern
 *   (`extension:<name>`, `extension-data:<name>`) match no access check, so the record opens nothing by
 *   itself: only ctx.person (./person-data.ts) reads it.
 *
 *   BOUND TO ONE INSTALL. It counts while the installed extension has the installer and the installation
 *   time the person was shown. A redeploy keeps both; a new install does not, so an extension that takes
 *   the name of another one starts with no permission (as services/consent/consent.ts decides for mail and
 *   notifications).
 *
 *   THE PERSON GIVES AND WITHDRAWS IT, signed in themselves (Jouni, 2026-12-25). Not an app, an agent or
 *   the extension. An agent with consent:read-as-owner reads the list.
 *
 *   THE ASK. A call refused for a missing permission leaves one record per extension in the person's
 *   service namespace: which action asked, when, and for a purchase which extension bought it. The page
 *   takes its text from there and from the installed extension, never from the address.
 * @structure installOf · permissionFor · extensionAllowUrl · recordPersonAsk · personExtensionsOf ·
 *   personExtensionView · allowPersonAreas · withdrawPersonPermission · deletePersonSpace
 * @usage
 *   const install = await installOf(storage, ext);
 *   const held = await permissionFor(storage, ghii, ext.name, install);   // { consent, areas } | null
 * @version-history
 *   2026-12-28 — The list and the detail show an extension of a closed account the same way, and one that is
 *     not installed with the permission that stands; the latest reads are asked from the storage by number
 *     (security review portion 86).
 *   2026-12-27 — personExtensionView shows nothing of a closed account's extension (consumer accounts phase 5).
 *   v1.1.0 — 2026-12-26 — An address names the extension stored under it before anything a plain name can
 *     mean (resolveName), and a permission is stored only while both accounts stand (accountsNow).
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, ConsentRecord, ExtensionRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { localAccountName } from '../../utils/gaii.js';
import { accountsNow } from '../account/late-write.js';
import { findExtension, isNamespacedName } from '../component-address/address.js';
import { contentWithheld } from '../../storage/withheld.js';
import { consentGranted, revokeConsent } from '../consent/write.js';
import { getPendingConsentAudit, storedAndPendingConsentAudit } from '../consent-audit/audit-buffer.js';
import { COLLECTION_METHOD_KEY } from '../consent-audit/mydata-receipt.js';
import { deleteMemoryRecord } from '../memory-bin/bin.js';
import { serviceRecords } from '../service-records.js';
import { areaId, areasOf, personDataOf, type PersonArea } from './person-data-declaration.js';
import { PERSON_PERMISSION_PURPOSE, PERSON_SPACE_PREFIX, parseSpaceKey, spacePart, spaceRoot } from '../extension-record/person-space-key.js';

export interface PersonPermissionDeps { storage: Storage; config: AimeatConfig }

/** The install a permission is bound to, and the part of the space that is this installer's. */
export interface ExtensionInstall { installer: string; installedAt: string; part: string }

/** Why the person is asked: the call that was refused. `buyer` is the extension that bought the action. */
export interface PersonAsk {
    extension: string; installer: string; installedAt: string;
    action: string; via: 'call' | 'purchase'; buyer?: string; at: string;
}

export type PersonResult<T> = { ok: true; value: T } | { ok: false; status: number; code: string; message: string };

const recipientOf = (extName: string): string => `extension:${extName}`;
const ASK_REPEAT_MS = 60 * 60 * 1000;
const RECENT_READS = 20;
const SHOWN_KEYS = 200;

const asks = (storage: Storage) => serviceRecords<PersonAsk>(storage, 'person-asks.', {
    parse: v => (v && typeof v === 'object' && typeof (v as PersonAsk).extension === 'string' ? v as PersonAsk : null),
});

/** Where the person allows what an extension asks. The address names the extension and nothing else. */
export function extensionAllowUrl(baseUrl: string, extName: string): string {
    return `${baseUrl.replace(/\/+$/, '')}/v1/extension-allow?${new URLSearchParams({ extension: extName }).toString()}`;
}

/** The install behind a record. The part follows the installing account, not only its name (./person-space-key.ts). */
export async function installOf(storage: Pick<Storage, 'getOwner'>, ext: Pick<ExtensionRecord, 'installedBy' | 'installedAt'>): Promise<ExtensionInstall> {
    const account = await storage.getOwner(ext.installedBy);
    return { installer: ext.installedBy, installedAt: ext.installedAt, part: spacePart(ext.installedBy, account?.createdAt ?? 'no account') };
}

interface PermissionMeta { extension: string; installer: string; installed_at: string; part: string; areas: PersonArea[] }

const metaOf = (c: ConsentRecord): PermissionMeta | null => {
    const m = c.metadata as Partial<PermissionMeta> | undefined;
    return m && typeof m.extension === 'string' && Array.isArray(m.areas) ? m as PermissionMeta : null;
};

const isFor = (c: ConsentRecord, install: Pick<ExtensionInstall, 'installer' | 'installedAt'>): boolean => {
    const m = metaOf(c);
    return !!m && m.installer === install.installer && Date.parse(m.installed_at) === Date.parse(install.installedAt);
};

/** The person's permission for this install, or null. Read from storage each time, so a withdrawal counts at once. */
export async function permissionFor(
    storage: Pick<Storage, 'listConsents'>, ghii: string, extName: string, install: Pick<ExtensionInstall, 'installer' | 'installedAt'>,
): Promise<{ consent: ConsentRecord; areas: PersonArea[] } | null> {
    // Newest first, on both backends, so two simultaneous permissions read as the later one.
    const held = (await storage.listConsents(ghii, { status: 'active', recipient: recipientOf(extName) }))
        .filter(c => c.purpose === PERSON_PERMISSION_PURPOSE && isFor(c, install))
        .sort((a, b) => Date.parse(b.grantedAt) - Date.parse(a.grantedAt))[0];
    return held ? { consent: held, areas: metaOf(held)!.areas } : null;
}

/** Keep why the person is asked. One record per extension, written again when the reason changes or an hour passed. */
export async function recordPersonAsk(storage: Storage, ghii: string, ask: PersonAsk): Promise<void> {
    const before = await asks(storage).get(ghii, ask.extension);
    const same = before && before.action === ask.action && before.via === ask.via && before.buyer === ask.buyer
        && before.installer === ask.installer && Date.parse(before.installedAt) === Date.parse(ask.installedAt);
    if (same && Date.parse(ask.at) - Date.parse(before.at) < ASK_REPEAT_MS) return;
    await asks(storage).put(ghii, ask.extension, ask);
}

/** The digest of what the page shows, sent back with the answer: a declaration that changed meanwhile is asked again. */
function askedDigest(install: ExtensionInstall, areas: readonly PersonArea[]): string {
    return createHash('sha256').update(JSON.stringify([install.installer, Date.parse(install.installedAt), areas.map(a => [areaId(a), a.purpose])])).digest('hex').slice(0, 24);
}

/** One part of a space as the person sees it: how much is there, and whose extension wrote it. */
export interface PersonSpaceView {
    part: string; current: boolean; installer: string | null; keys: number; bytes: number; updated_at: string;
}

export interface PersonExtensionView {
    extension: string;
    /** The account that installed it: now, or when the person allowed it if it is gone. */
    installer: string | null;
    installed: boolean;
    /** none: nothing allowed · partial: something declared is not allowed · allowed: all of it. */
    state: 'none' | 'partial' | 'allowed';
    areas: Array<{ id: string; kind: PersonArea['kind']; pattern: string | null; purpose: string; allowed: boolean; allowed_purpose?: string }>;
    allowed_at: string | null;
    withdrawn_at: string | null;
    reads: { count: number; last_at: string | null };
    spaces: PersonSpaceView[];
    /** The refused call that asks, while something it needs is not allowed. */
    waiting: { action: string; via: 'call' | 'purchase'; buyer: string | null; at: string } | null;
    allow_url: string;
}

/** Everything the account has to do with extensions' data use, read once for all of them. */
async function collect(deps: PersonPermissionDeps, ghii: string, only?: string) {
    const { storage } = deps;
    const [consents, metas, asked] = await Promise.all([
        storage.listConsents(ghii, only ? { recipient: recipientOf(only) } : {}),
        storage.listMemoryMeta(ghii, { prefix: only ? spaceRoot(only, '').slice(0, -1) : PERSON_SPACE_PREFIX }),
        only ? asks(storage).get(ghii, only).then(a => (a ? [a] : [])) : asks(storage).list(ghii).then(l => l.map(a => a.value)),
    ]);
    const mine = consents.filter(c => c.purpose === PERSON_PERMISSION_PURPOSE && metaOf(c));
    const spaces = new Map<string, Map<string, PersonSpaceView>>();
    for (const m of metas) {
        const at = parseSpaceKey(m.key);
        if (!at) continue;
        const parts = spaces.get(at.extension) ?? new Map<string, PersonSpaceView>();
        const v = parts.get(at.part) ?? { part: at.part, current: false, installer: null, keys: 0, bytes: 0, updated_at: m.updatedAt };
        parts.set(at.part, { ...v, keys: v.keys + 1, bytes: v.bytes + (m.byteSize || 0), updated_at: m.updatedAt > v.updated_at ? m.updatedAt : v.updated_at });
        spaces.set(at.extension, parts);
    }
    const use = new Map((await storage.consentAuditUse(ghii, mine.map(c => c.id))).map(u => [u.consentId, { reads: u.reads, lastAt: u.lastAt }]));
    // The rows of the last second are still in the buffer (services/consent-audit/audit-buffer.ts).
    for (const e of getPendingConsentAudit(ghii)) {
        if (e.action !== 'read' || !e.allowed || !mine.some(c => c.id === e.consentId)) continue;
        const u = use.get(e.consentId) ?? { reads: 0, lastAt: e.timestamp };
        use.set(e.consentId, { reads: u.reads + 1, lastAt: e.timestamp > u.lastAt ? e.timestamp : u.lastAt });
    }
    return { mine, spaces, use, asked };
}

async function viewOf(
    deps: PersonPermissionDeps, name: string, ext: ExtensionRecord | null, all: Awaited<ReturnType<typeof collect>>,
): Promise<PersonExtensionView & { asked: string | null }> {
    const consents = all.mine.filter(c => c.recipient === recipientOf(name)).sort((a, b) => Date.parse(b.grantedAt) - Date.parse(a.grantedAt));
    const install = ext ? await installOf(deps.storage, ext) : null;
    // Without an installed extension the permission that stands is the newest one, and what it allows is
    // read from the record itself: the person sees it, and withdraws it, until they have.
    const held = consents.find(c => c.status === 'active' && (!install || isFor(c, install)));
    const allowed = held ? metaOf(held)!.areas : [];
    const declared = ext ? areasOf(personDataOf(ext.config)) : allowed;
    const areas = declared.map(a => {
        const before = allowed.find(x => areaId(x) === areaId(a));
        return {
            id: areaId(a), kind: a.kind, pattern: a.pattern ?? null, purpose: a.purpose, allowed: !!before,
            ...(before && before.purpose !== a.purpose ? { allowed_purpose: before.purpose } : {}),
        };
    });
    const on = areas.filter(a => a.allowed).length;
    const parts = new Map(consents.map(c => [metaOf(c)!.part, metaOf(c)!.installer]));
    const ask = all.asked.find(a => a.extension === name && install && a.installer === install.installer
        && Date.parse(a.installedAt) === Date.parse(install.installedAt));
    let count = 0;
    let last: string | null = null;
    for (const c of consents) {
        const u = all.use.get(c.id);
        if (!u) continue;
        count += u.reads;
        if (!last || u.lastAt > last) last = u.lastAt;
    }
    return {
        extension: name,
        installer: ext?.installedBy ?? (consents[0] ? metaOf(consents[0])!.installer : null),
        installed: !!ext,
        state: on === 0 ? 'none' : on === areas.length ? 'allowed' : 'partial',
        areas,
        allowed_at: held?.grantedAt ?? null,
        withdrawn_at: held ? null : consents.find(c => c.status === 'revoked')?.revokedAt ?? null,
        reads: { count, last_at: last },
        spaces: [...(all.spaces.get(name)?.values() ?? [])].map(s => ({
            ...s, current: s.part === install?.part, installer: s.part === install?.part ? install.installer : parts.get(s.part) ?? null,
        })).sort((a, b) => Number(b.current) - Number(a.current)),
        waiting: ask && on < areas.length ? { action: ask.action, via: ask.via, buyer: ask.buyer ?? null, at: ask.at } : null,
        allow_url: extensionAllowUrl(deps.config.baseUrl, name),
        asked: install && declared.length ? askedDigest(install, declared) : null,
    };
}

/**
 * The installed extension as this person may see it. A closed account's extension, or one decided against,
 * is read as one no longer installed: what the person holds of it stays theirs. Its installer sees it.
 */
const shownTo = (ghii: string, ext: ExtensionRecord | null): ExtensionRecord | null =>
    (ext && ext.installedBy !== localAccountName(ghii) && contentWithheld(ext.installedBy, 'extension', ext.name) ? null : ext);

/** Every extension that asked, was allowed, or has records in this account, by name. */
export async function personExtensionsOf(deps: PersonPermissionDeps, ghii: string): Promise<PersonExtensionView[]> {
    const all = await collect(deps, ghii);
    const names = [...new Set([...all.mine.map(c => metaOf(c)!.extension), ...all.spaces.keys(), ...all.asked.map(a => a.extension)])].sort();
    return Promise.all(names.map(async name => {
        const { asked: _digest, ...view } = await viewOf(deps, name, shownTo(ghii, await deps.storage.getExtension(name)), all);
        void _digest;
        return view;
    }));
}

export interface PersonExtensionDetail extends PersonExtensionView {
    description: string | null;
    version: string | null;
    /** Sent back with the answer (allowPersonAreas), so nobody allows a text they did not see. */
    asked: string | null;
    recent_reads: Array<{ key: string; action: string; at: string; allowed: boolean }>;
    keys: Array<{ part: string; key: string; memory_key: string; bytes: number; updated_at: string }>;
}

/**
 * The one extension an address names here. A stored name comes first, installed or only held by this
 * account, because the refusal, the list and the page all give the stored name: a plain name read as a
 * call reads it can mean the person's own extension or the first holder's (services/component-address/address.ts),
 * and the answer would land on that one. Then `<owner>/<name>` for the plain record that account holds.
 * With `orMeant`, for showing only, a plain name that nothing here has is read as a call reads it, and
 * the answer names what it found.
 */
async function resolveName(
    deps: PersonPermissionDeps, ghii: string, address: string, orMeant = false,
): Promise<{ name: string; ext: ExtensionRecord | null }> {
    const stored = await deps.storage.getExtension(address);
    if (stored) return { name: address, ext: stored };
    const held = await collect(deps, ghii, address);
    if (held.mine.length || held.spaces.size || held.asked.length) return { name: address, ext: null };
    if (!orMeant && !isNamespacedName(address)) return { name: address, ext: null };
    const meant = await findExtension(deps.storage, address, localAccountName(ghii));
    return { name: meant?.name ?? address, ext: meant };
}

/** One extension as the allow page and the Data Wallet show it. Not found: nothing is installed and the account holds nothing of it. */
export async function personExtensionView(deps: PersonPermissionDeps, ghii: string, address: string): Promise<PersonResult<PersonExtensionDetail>> {
    const meant = await resolveName(deps, ghii, address, true);
    const ext = shownTo(ghii, meant.ext);
    const name = meant.name;
    const all = await collect(deps, ghii, name);
    if (!ext && !all.mine.length && !all.spaces.size) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `No extension "${address}" is installed here, and your account holds nothing of one with that name.` };
    }
    const view = await viewOf(deps, name, ext, all);
    const trail = (await Promise.all(all.mine.slice(0, 5).map(c => storedAndPendingConsentAudit(deps.storage, [ghii], { consentId: c.id, action: 'read', limit: RECENT_READS })))).flat()
        .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1)).slice(0, RECENT_READS);
    const metas = await deps.storage.listMemoryMeta(ghii, { prefix: spaceRoot(name, '').slice(0, -1) });
    return {
        ok: true, value: {
            ...view, description: ext?.description ?? null, version: ext?.version ?? null,
            recent_reads: trail.map(e => ({ key: e.memoryKey, action: actionOfAccessor(e.accessorGaii), at: e.timestamp, allowed: e.allowed })),
            keys: metas.flatMap(m => {
                const at = parseSpaceKey(m.key);
                return at?.extension === name ? [{ part: at.part, key: at.key, memory_key: m.key, bytes: m.byteSize || 0, updated_at: m.updatedAt }] : [];
            }).slice(0, SHOWN_KEYS),
        },
    };
}

/** Who a trail row names: the extension and the action that read, `ext:<name>:<action>`. */
export const personAccessor = (extName: string, actionId: string): string => `ext:${extName}:${actionId}`;
const actionOfAccessor = (accessor: string): string => accessor.split(':').slice(2).join(':');

const notInPerson = { ok: false as const, status: 403, code: 'OWNER_ONLY', message: 'The person allows or withdraws this themselves, signed in to this node. An app, an agent or an access key does not.' };

/**
 * Set the areas this person allows, to exactly `chosen` (area ids). `asked` is the digest of the page the
 * person read. The active permission of this install is changed in place; after a withdrawal a new record
 * is made, so the trail keeps both.
 */
export async function allowPersonAreas(
    deps: PersonPermissionDeps, caller: Pick<CallerContext, 'inPerson' | 'ownerGhii'>, address: string, input: { areas: readonly string[]; asked: string },
): Promise<PersonResult<PersonExtensionDetail>> {
    if (!caller.inPerson) return notInPerson;
    const ghii = caller.ownerGhii;
    const { name, ext } = await resolveName(deps, ghii, address);
    const accounts = await accountsNow(deps.storage, ghii, ext ? [ext.installedBy] : []);
    const declared = areasOf(personDataOf(ext?.config));
    if (!ext || !declared.length) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `No extension "${address}" that asks for a person's data is installed here.` };
    }
    const install = await installOf(deps.storage, ext);
    if (input.asked !== askedDigest(install, declared)) {
        return { ok: false, status: 409, code: 'ASK_CHANGED', message: 'What this extension asks for changed after the page was opened. Read the page again and answer then. Nothing was changed.' };
    }
    const chosen = declared.filter(a => input.areas.includes(areaId(a)));
    if (!chosen.length || chosen.length !== new Set(input.areas).size) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'areas names one or more of the areas this extension declares. To take the permission back, withdraw it.' };
    }
    const metadata: Record<string, unknown> = {
        extension: name, installer: install.installer, installed_at: install.installedAt, part: install.part,
        areas: chosen.map(a => ({ kind: a.kind, ...(a.pattern !== undefined ? { pattern: a.pattern } : {}), purpose: a.purpose })),
        [COLLECTION_METHOD_KEY]: 'extension allow page',
    };
    const held = await permissionFor(deps.storage, ghii, name, install);
    const consent = await accounts.write<ConsentRecord | null>(() => (held
        ? deps.storage.updateConsent(held.consent.id, { metadata })
        : deps.storage.createConsent({
            id: randomUUID(), ownerGaii: ghii, dataPattern: `extension-data:${name}`, recipient: recipientOf(name),
            purpose: PERSON_PERMISSION_PURPOSE, scope: 'local', expires: null, status: 'active',
            grantedAt: new Date().toISOString(), revokedAt: null, metadata,
        })));
    if (consent) await consentGranted(deps, ghii, consent);
    // Allowing a part is an answer too. A call that needs an area left out asks again when it is refused.
    await asks(deps.storage).delete(ghii, name);
    return personExtensionView(deps, ghii, name);
}

/** Withdraw every active permission of this extension's name. The next ctx.person call is refused. The space stays. */
export async function withdrawPersonPermission(
    deps: PersonPermissionDeps, caller: Pick<CallerContext, 'inPerson' | 'ownerGhii'>, address: string,
): Promise<PersonResult<{ extension: string; withdrawn: number }>> {
    if (!caller.inPerson) return notInPerson;
    const ghii = caller.ownerGhii;
    const { name } = await resolveName(deps, ghii, address);
    const active = (await deps.storage.listConsents(ghii, { status: 'active', recipient: recipientOf(name) })).filter(c => c.purpose === PERSON_PERMISSION_PURPOSE);
    for (const c of active) {
        const r = await revokeConsent(deps, { ownerGaii: ghii, scopes: [], roles: ['owner'] }, c.id);
        if (!r.ok) return r;
    }
    if (!active.length) return { ok: false, status: 404, code: 'NOT_FOUND', message: `You have not allowed "${name}" anything, so there is nothing to withdraw.` };
    return { ok: true, value: { extension: name, withdrawn: active.length } };
}

/**
 * Delete one part of an extension's space: every record under it, and nothing else. They go to the bin
 * as any deleted memory record does, so the person can take them back for the node's grace time.
 */
export async function deletePersonSpace(
    deps: PersonPermissionDeps, caller: Pick<CallerContext, 'inPerson' | 'ownerGhii'>, address: string, part: string,
): Promise<PersonResult<{ extension: string; part: string; deleted: number; restorable_until: string | null }>> {
    if (!caller.inPerson) return notInPerson;
    const ghii = caller.ownerGhii;
    if (!/^[0-9a-f]{12}$/.test(part)) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'part names one part of the space, as the list gives it.' };
    const { name } = await resolveName(deps, ghii, address);
    const metas = await deps.storage.listMemoryMeta(ghii, { prefix: spaceRoot(name, part) });
    let deleted = 0;
    let until: string | null = null;
    for (const m of metas) {
        const out = await deleteMemoryRecord(deps, { caller: ghii, ownerName: localAccountName(ghii), key: m.key, onlyIn: ghii, roles: ['owner'] });
        // A record the extension removed in between is gone already.
        if (!out.ok && out.code === 'NOT_FOUND') continue;
        if (!out.ok) return { ok: false, status: out.status ?? 409, code: out.code, message: out.message };
        deleted++;
        until = out.restorableUntil;
    }
    if (!deleted) return { ok: false, status: 404, code: 'NOT_FOUND', message: `"${name}" has no records of its own in your memory under that part.` };
    return { ok: true, value: { extension: name, part, deleted, restorable_until: until } };
}
