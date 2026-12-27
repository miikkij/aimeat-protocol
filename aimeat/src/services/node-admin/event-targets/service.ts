/**
 * @file src/services/node-admin/event-targets/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's list of event targets: the outside systems the node sends its events
 *   to, beside the three settings (security.siem_syslog, siem_otlp_url, siem_webhook_url). One
 *   implementation of list, set, delete and test, called by the REST route (routes/admin/event-targets.ts)
 *   and the MCP tools (mcp/event-targets.ts) alike.
 *
 *   A TARGET is a name, a transport (syslog, otlp or webhook), an address, the shape of each event
 *   (ecs by default: the Elastic Common Schema, which Microservices Central sends too, so one rule
 *   reads both), the kinds it takes, and for otlp and webhook a secret. The list holds at most
 *   MAX_TARGETS.
 *
 *   WHAT IS REFUSED, before anything is written: an address that is not the transport's form, a
 *   link-local host (where a cloud keeps its metadata), a webhook over plain http to anything but
 *   this machine, a secret for an OTLP target over plain http to anything but this machine (the
 *   header would cross the network in the clear), an OTLP target moved to another receiver (scheme,
 *   host or port) without its secret given again, a secret on a node without a data key, a name
 *   another target has, and an eleventh target.
 *
 *   A TARGET THAT IS SWITCHED OFF gets nothing: no new event, and what its queue held is dropped
 *   (siem-export.ts setListedTargets), as for a target that is deleted.
 *
 *   EVERY CHANGE is an operator act (services/operator-record/access-audit.ts): a usage row, a log line and
 *   an `operator` event to the targets, without the secret, with the address as scheme, host and port.
 *   A target that is removed, switched off, moved to another receiver or loses one of the kinds
 *   refusal, operator or incident is also told to the usage watch, as a narrowed export is
 *   (services/usage-watch/config-signal.ts), and its former receiver gets the `operator` event too.
 * @structure MAX_TARGETS · EventTargetResult · EventTargetView · listEventTargets · setEventTarget · deleteEventTarget ·
 *   testEventTarget
 * @version-history
 *   v1.1.0 — 2026-12-23 — Security review portion 45: a stored OTLP secret goes to no other receiver than
 *     the one it was entered for (F-ae54c9137a); a change of address is in the operator's trail, told to
 *     the usage watch and to the former receiver (F-156124664e).
 *   v1.0.3 — 2026-12-20 — The `ca` check finds the PEM markers with indexOf and checks the length
 *     first: the regular expression took quadratic time on a value with many BEGIN markers
 *     (CodeQL js/polynomial-redos).
 *   v1.0.2 — 2026-12-19 — The header says what switching a target off does to its queue.
 *   v1.0.1 — 2026-12-19 — setEventTarget builds the target inside the versioned write: it read the list
 *     before the write, so of two changes to one target at once the first was lost, and two adds of
 *     one name at once both held (change-prover run of this change, findings 1 and 2).
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { isLinkLocalHost } from '../../../utils/url-validator.js';
import { getEncryptionKey } from '../../encryption.js';
import { recordOperatorNodeAct } from '../../operator-record/access-audit.js';
import { watchSignal } from '../../usage-watch/watch.js';
import { eventTargetsStatus, sendActToFormerTarget, sendTestEvent, settingsTarget, SETTINGS_TARGET_IDS, type EventTargetStatusRow } from '../../siem/siem-export.js';
import { SIEM_FORMATS, type SiemFormat } from '../../siem/siem-formats.js';
import { enabledKinds, isSiemKind, SIEM_KINDS, type SiemKind } from '../../siem/siem-wire.js';
import { endpointOf, parseSyslogAddress, type TargetType } from '../../siem/sender.js';
import { openTargetSecret, readTargets, sealTargetSecret, sendTargetOf, writeTargets, UNCHANGED, type StoredTarget } from './store.js';

export const MAX_TARGETS = 10;
const TARGET_TYPES: readonly TargetType[] = ['syslog', 'otlp', 'webhook'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/;
const HEADER = /^[A-Za-z0-9-]{1,64}$/;
/** Headers the node sets itself, or that change how the request is read. */
const HEADERS_NOT_ALLOWED = new Set(['content-type', 'content-length', 'host', 'transfer-encoding', 'connection']);

const PEM_BEGIN = '-----BEGIN CERTIFICATE-----';
const PEM_END = '-----END CERTIFICATE-----';
/** A BEGIN marker, at least one character, then an END marker. Two indexOf calls: linear on any input. */
function isPemCertificate(s: string): boolean {
    const begin = s.indexOf(PEM_BEGIN);
    return begin >= 0 && s.lastIndexOf(PEM_END) > begin + PEM_BEGIN.length;
}
/** The kinds whose loss narrows what a security monitoring sees. */
const CORE_KINDS: readonly SiemKind[] = ['refusal', 'operator', 'incident'];

export type EventTargetResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string };
type Ctx = { storage: Storage; config: AimeatConfig };
/** Who acts: the operator's account, and the exact principal (the operator in person, or their agent). */
export interface Actor { operatorGhii: string; principal: string }

export interface EventTargetView extends Omit<EventTargetStatusRow, 'kinds'> {
    /** The kinds as the target names them; empty: every kind but the ones sent only when named. */
    kinds: SiemKind[];
    /** The kinds it takes now, the default set spelled out. */
    takes: SiemKind[];
    has_secret: boolean;
    /** False when the target has a secret this node's data key no longer opens: enter it again. */
    secret_readable: boolean;
    header: string | null;
    has_ca: boolean;
    created_at: string | null; created_by: string | null; updated_at: string | null; updated_by: string | null;
}

const bad = (message: string): { ok: false; status: number; code: string; message: string } => ({ ok: false, status: 400, code: 'INVALID_INPUT', message });
const isLocalHost = (h: string): boolean => h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';

/** The address in the form its transport takes, or a sentence saying what is wrong with it. */
function checkAddress(type: TargetType, raw: string): { ok: true; address: string; plainHttp: boolean } | { ok: false; message: string } {
    const address = raw.trim();
    if (type === 'syslog') {
        if (!parseSyslogAddress(address)) return { ok: false, message: 'A syslog target\'s address is udp://host:port, tcp://host:port or tls://host:port. An address of the link-local range (169.254.0.0/16, fe80::/10) is refused.' };
        return { ok: true, address, plainHttp: false };
    }
    let url: URL;
    try { url = new URL(address); } catch { return { ok: false, message: `An ${type} target's address is a URL, such as https://collector.example:4318/v1/logs.` }; }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, message: 'The address starts with https:// (or http:// for a receiver on this machine or on your own network).' };
    if (url.username || url.password) return { ok: false, message: 'The address holds no user name or password. Give the secret in `secret`.' };
    if (isLinkLocalHost(url.hostname)) return { ok: false, message: 'An address of the link-local range (169.254.0.0/16, fe80::/10) is refused.' };
    const plainHttp = url.protocol === 'http:' && !isLocalHost(url.hostname);
    if (type === 'webhook' && plainHttp) return { ok: false, message: 'A webhook is an https:// address. Plain http is taken only for a receiver on this machine (localhost).' };
    return { ok: true, address, plainHttp };
}

/** Tell the receiver of `old` what was done, when it took operator acts and the change ends that. In the background. */
function tellFormerReceiver(ctx: Ctx, by: Actor, old: StoredTarget, now: StoredTarget | null, action: string, meta: Record<string, string>): void {
    if (!old.enabled || !enabledKinds(old.kinds).has('operator')) return;
    if (now?.enabled && now.address === old.address && enabledKinds(now.kinds).has('operator')) return;
    void sendActToFormerTarget(sendTargetOf(ctx.config, old), { operator: by.operatorGhii, actor: by.principal, act: `event_target.${action}`, ...meta });
}

function viewOf(config: AimeatConfig, rows: readonly EventTargetStatusRow[], t: StoredTarget): EventTargetView {
    const row = rows.find(r => r.id === t.id);
    return {
        id: t.id, name: t.name, source: 'list', type: t.type, address: t.address, format: t.format, enabled: t.enabled,
        kinds: t.kinds, takes: [...enabledKinds(t.kinds)],
        has_secret: !!t.secret, secret_readable: !t.secret || openTargetSecret(config, t) !== null,
        header: t.type === 'otlp' && t.secret ? t.header ?? 'Authorization' : null, has_ca: !!t.ca,
        created_at: t.createdAt, created_by: t.createdBy, updated_at: t.updatedAt, updated_by: t.updatedBy,
        status: row?.status ?? { queued: 0, sent: 0, dropped: 0, fails: 0, last_ok_at: null, last_error: null, last_error_at: null, next_try_at: null },
    };
}

/**
 * Every target the node sends to: the settings' (changed on the Config page, `source: "settings"`)
 * and the listed ones, each with what this process has sent, queued and dropped since it started.
 */
export async function listEventTargets(ctx: Ctx): Promise<{
    targets: EventTargetView[]; max: number; kinds: readonly SiemKind[]; default_kinds: SiemKind[]; formats: readonly SiemFormat[];
    secrets_storable: boolean; counts_are: 'this-process';
}> {
    const rows = eventTargetsStatus();
    const stored = await readTargets(ctx);
    const fromSettings: EventTargetView[] = rows.filter(r => r.source === 'settings').map(r => ({
        ...r, takes: r.kinds, has_secret: r.id === SETTINGS_TARGET_IDS.webhook && !!ctx.config.siemWebhookSecret?.trim(), secret_readable: true,
        header: null, has_ca: false, created_at: null, created_by: null, updated_at: null, updated_by: null,
    }));
    return {
        targets: [...fromSettings, ...stored.map(t => viewOf(ctx.config, rows, t))],
        max: MAX_TARGETS, kinds: SIEM_KINDS, default_kinds: [...enabledKinds('')], formats: SIEM_FORMATS,
        secrets_storable: getEncryptionKey(ctx.config) !== null, counts_are: 'this-process',
    };
}

type Refusal = { ok: false; status: number; code: string; message: string };
type Built = { ok: true; target: StoredTarget; old: StoredTarget | null } | Refusal;

/**
 * The target `input` asks for, built on the list as it is NOW: every field the input leaves out
 * comes from the stored target, and the name and the limit are checked against this list. Pure, so
 * the versioned write can run it again on a list another writer changed meanwhile.
 */
function buildTarget(config: AimeatConfig, cur: readonly StoredTarget[], id: string | null, input: Record<string, unknown>, by: Actor, now: string): Built {
    const old = id ? cur.find(t => t.id === id) ?? null : null;
    if (id && !old) return { ok: false, status: 404, code: 'NOT_FOUND', message: `No event target has the id ${id}.` };
    if (!id && cur.length >= MAX_TARGETS) return { ok: false, status: 409, code: 'LIMIT_REACHED', message: `The list holds at most ${MAX_TARGETS} event targets. Delete one first.` };

    const type = (input.type ?? old?.type) as TargetType;
    if (!TARGET_TYPES.includes(type)) return bad('`type` is syslog, otlp or webhook.');
    if (old && type !== old.type) return bad('A target keeps its type. Delete it and add one of the other type.');
    const name = typeof input.name === 'string' ? input.name.trim() : old?.name ?? '';
    if (!NAME.test(name)) return bad('`name` is 1 to 60 letters, digits, spaces, dots, hyphens or underscores, and starts with a letter or a digit.');
    if (name.startsWith('security.')) return bad('A name that starts with security. is a setting\'s name. Choose another.');
    if (cur.some(t => t.id !== id && t.name.toLowerCase() === name.toLowerCase())) return { ok: false, status: 409, code: 'CONFLICT', message: `Another event target is named ${name}.` };

    const rawAddress = typeof input.address === 'string' ? input.address : old?.address ?? '';
    const addr = checkAddress(type, rawAddress);
    if (!addr.ok) return bad(addr.message);

    const format = (input.format ?? old?.format ?? 'ecs') as SiemFormat;
    if (!SIEM_FORMATS.includes(format)) return bad(`\`format\` is one of ${SIEM_FORMATS.join(', ')}.`);
    const rawKinds = input.kinds ?? old?.kinds ?? [];
    if (!Array.isArray(rawKinds) || !rawKinds.every(isSiemKind)) return bad(`\`kinds\` is a list of ${SIEM_KINDS.join(', ')}. An empty list takes every kind but trail, gateway and ops.`);
    const kinds = SIEM_KINDS.filter(k => (rawKinds as SiemKind[]).includes(k));
    const enabled = typeof input.enabled === 'boolean' ? input.enabled : old?.enabled ?? true;

    let header = old?.header;
    if (input.header !== undefined) {
        const h = String(input.header).trim();
        if (h && (!HEADER.test(h) || HEADERS_NOT_ALLOWED.has(h.toLowerCase()))) return bad('`header` is a request header\'s name, such as Authorization or x-api-key.');
        header = h || undefined;
    }
    if (type !== 'otlp') header = undefined;

    let ca = old?.ca;
    if (input.ca !== undefined) {
        const c = String(input.ca).trim();
        if (c && (c.length > 20_000 || !isPemCertificate(c))) return bad('`ca` is a certificate in PEM form (-----BEGIN CERTIFICATE-----), at most 20 000 characters.');
        ca = c || undefined;
    }
    if (ca && !(type === 'syslog' && addr.address.toLowerCase().startsWith('tls://'))) return bad('`ca` belongs to a syslog target over TLS (tls://host:port).');

    // The secret: absent keeps the stored one, an empty string removes it, a value replaces it.
    let secret = old?.secret;
    if (input.secret !== undefined) {
        const s = String(input.secret);
        if (s.length > 4096) return bad('`secret` is at most 4096 characters.');
        if (!s) secret = undefined;
        else {
            const sealed = sealTargetSecret(config, s);
            // The same refusal a node file store's key gets (services/file-store/node-file-store-actions.ts).
            if (!sealed) return { ok: false, status: 503, code: 'NO_ENCRYPTION_KEY', message: 'This node has no data key (AIMEAT_ENCRYPTION_KEY), so it stores no secret. Set the key, or add the target without a secret.' };
            secret = sealed;
        }
    }
    if (type === 'syslog') secret = undefined;
    // The stored secret belongs to the receiver it was entered for. An OTLP target sends it as it is, so
    // another receiver gets it only when the caller gives it again. A webhook's secret signs and is not sent.
    if (type === 'otlp' && old?.secret && input.secret === undefined && endpointOf(addr.address) !== endpointOf(old.address)) {
        return bad('The new address is another receiver, and the stored secret is not sent to it. Give `secret` again with the address, or an empty `secret` to send without one.');
    }
    if (secret && addr.plainHttp) return bad('A secret is not sent over plain http to another machine. Use an https:// address, or add the target without a secret.');

    return {
        ok: true, old,
        target: {
            id: old?.id ?? `tgt-${randomBytes(6).toString('hex')}`, name, type, address: addr.address, format, kinds, enabled,
            ...(header ? { header } : {}), ...(ca ? { ca } : {}), ...(secret ? { secret } : {}),
            createdAt: old?.createdAt ?? now, createdBy: old?.createdBy ?? by.principal, updatedAt: now, updatedBy: by.principal,
        },
    };
}

/**
 * Add a target (no `id`) or change one (`id`). A field left out keeps its value on a change. `secret`
 * as an empty string removes the secret; left out, the stored one stays. The target is built inside
 * the versioned write, on the list as that write reads it: two changes of one target at once both
 * hold, and of two adds of one name one is refused.
 */
export async function setEventTarget(ctx: Ctx, by: Actor, input: Record<string, unknown>): Promise<EventTargetResult<{ outcome: 'added' | 'changed'; target: EventTargetView }>> {
    const id = typeof input.id === 'string' && input.id ? input.id : null;
    if (id?.startsWith('settings:')) return bad('A target of the settings is changed on the Config page (security.siem_syslog, security.siem_otlp_url, security.siem_webhook_url).');

    const now = new Date().toISOString();
    let built: Built | null = null;
    const targets = await writeTargets(ctx, cur => {
        const b = buildTarget(ctx.config, cur, id, input, by, now);
        built = b;
        if (!b.ok) return UNCHANGED;
        return b.old ? cur.map(t => (t.id === b.target.id ? b.target : t)) : [...cur, b.target];
    });
    const out = built as Built | null;
    if (!out) return { ok: false, status: 500, code: 'INTERNAL_ERROR', message: 'The list of event targets was not read.' };
    if (!out.ok) return out;
    const { target: stored, old } = out;

    const endpoint = endpointOf(stored.address);
    const moved = !!old && endpointOf(old.address) !== endpoint;
    const meta = {
        target: stored.name, type: stored.type, address: endpoint,
        ...(old && moved ? { previous_address: endpointOf(old.address) } : {}),
        ...(old && !moved && old.address !== stored.address ? { address_path: 'changed' } : {}),
        format: stored.format, kinds: stored.kinds.join(',') || 'default', enabled: String(stored.enabled), secret: stored.secret ? 'configured' : 'none',
    };
    recordOperatorNodeAct({ operatorGhii: by.operatorGhii, actorGaii: by.principal, area: 'event_target', action: old ? 'set' : 'add', meta });
    if (old) tellFormerReceiver(ctx, by, old, stored, 'set', meta);
    // Switched off, moved to another receiver, or one of the kinds a security monitoring reads taken away:
    // the receiver that read the events gets fewer than it did.
    if (old) {
        const before = enabledKinds(old.kinds); const after = enabledKinds(stored.kinds);
        const narrowed = (old.enabled && (!stored.enabled || moved)) || CORE_KINDS.some(k => before.has(k) && !after.has(k));
        if (narrowed) watchSignal({ name: 'watch_config', actor: by.principal, target: `event-target:${stored.name}`, code: 'export_off', entry: 'event-targets' });
    }
    return { ok: true, data: { outcome: old ? 'changed' : 'added', target: viewOf(ctx.config, eventTargetsStatus(), targets.find(t => t.id === stored.id) ?? stored) } };
}

/** Take a target off the list. What its queue held is dropped. */
export async function deleteEventTarget(ctx: Ctx, by: Actor, id: unknown): Promise<EventTargetResult<{ deleted: string; name: string }>> {
    if (typeof id !== 'string' || !id) return bad('`id` names the target: the id the list gives it.');
    if (id.startsWith('settings:')) return bad('A target of the settings is removed by emptying its setting on the Config page.');
    let gone: StoredTarget | null = null;
    await writeTargets(ctx, cur => {
        const hit = cur.find(t => t.id === id);
        if (!hit) return UNCHANGED;
        gone = hit;
        return cur.filter(t => t.id !== id);
    });
    const removed = gone as StoredTarget | null;
    if (!removed) return { ok: false, status: 404, code: 'NOT_FOUND', message: `No event target has the id ${id}.` };
    const meta = { target: removed.name, type: removed.type, address: endpointOf(removed.address) };
    recordOperatorNodeAct({ operatorGhii: by.operatorGhii, actorGaii: by.principal, area: 'event_target', action: 'delete', meta });
    tellFormerReceiver(ctx, by, removed, null, 'delete', meta);
    if (removed.enabled) watchSignal({ name: 'watch_config', actor: by.principal, target: `event-target:${removed.name}`, code: 'export_off', entry: 'event-targets' });
    return { ok: true, data: { deleted: removed.id, name: removed.name } };
}

/**
 * Send one test event to a target now and answer whether its receiver took it. `confirmed` is false
 * for syslog over UDP, which gives no answer. A target that is switched off is tested all the same.
 */
export async function testEventTarget(ctx: Ctx, by: Actor, id: unknown): Promise<EventTargetResult<{ id: string; name: string; ok: boolean; confirmed: boolean; error?: string; sent: string }>> {
    if (typeof id !== 'string' || !id) return bad('`id` names the target: the id the list gives it.');
    const fromSettings = id === SETTINGS_TARGET_IDS.syslog ? settingsTarget('syslog') : id === SETTINGS_TARGET_IDS.otlp ? settingsTarget('otlp') : id === SETTINGS_TARGET_IDS.webhook ? settingsTarget('webhook') : null;
    const stored = fromSettings ? null : (await readTargets(ctx)).find(t => t.id === id) ?? null;
    const target = fromSettings ?? (stored ? sendTargetOf(ctx.config, stored) : null);
    if (!target) return { ok: false, status: 404, code: 'NOT_FOUND', message: `No event target has the id ${id}.` };
    const r = await sendTestEvent(target, by.principal);
    recordOperatorNodeAct({ operatorGhii: by.operatorGhii, actorGaii: by.principal, area: 'event_target', action: 'test', meta: { target: target.name, ok: String(r.ok) } });
    return {
        ok: true,
        data: {
            id: target.id, name: target.name, ok: r.ok, confirmed: r.confirmed, ...(r.error ? { error: r.error } : {}),
            sent: r.ok ? (r.confirmed ? 'One test event, kind operator, act event_target.test. The receiver took it.' : 'One test event left over UDP, which confirms nothing. Look for it at the receiver: kind operator, act event_target.test.') : 'Nothing arrived.',
        },
    };
}
